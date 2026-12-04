/**
 * GF_DERIVED endorsement register-grant path: append on warm owner O when
 * endorsed root R' has no MMRS yet.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Grant } from "../src/grant/types.js";
import { derivedEndorsementGrantFlags } from "../src/grant/grant-flags.js";
import { uuidToBytes } from "../src/grant/uuid-bytes.js";
import {
  registerGrant,
  type RegisterGrantEnv,
} from "../src/scrapi/register-grant.js";
import { anchoredReader } from "./helpers/log-authority-stub.js";
import { COSE_ALG_ES256 } from "../src/cose/cose-key.js";
import {
  decodeCborDeterministic,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
} from "@forestrie/encoding";
import { grantFieldsInnerHash } from "@forestrie/receipt-verify";
import { decodeCborAsObject } from "./helpers/cbor-decode-object.js";
import { encodeCustodianProfileForestrieGrant } from "./helpers/custodian-transparent-grant.js";

const PARENT = "550e8400-e29b-41d4-a716-446655440000";
const CHILD = "111e4567-e89b-12d3-a456-426614174001";

const testState = vi.hoisted(() => ({
  bootstrapKey: new Uint8Array(64),
}));

vi.mock("../src/scrapi/log-initialized-mmrs.js", () => ({
  isLogInitializedMmrs: vi.fn(async (logId: string) => logId === PARENT),
}));

vi.mock("../src/forest/genesis-cache.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/forest/genesis-cache.js")>();
  return {
    ...actual,
    getParsedGenesis: vi.fn(async (segment: string) => {
      const { logIdToWireBytes } = await import("../src/grant/log-id-wire.js");
      try {
        const wire = logIdToWireBytes(segment);
        return {
          wire,
          schemaVersion: 2 as const,
          chainBinding: null,
          bootstrapAlg: COSE_ALG_ES256,
          bootstrapKey: testState.bootstrapKey,
        };
      } catch {
        return { kind: "bad_segment" as const };
      }
    }),
  };
});

vi.mock("../src/scrapi/grant-sequencing.js", () => ({
  enqueueGrantForSequencing: vi.fn(async () => ({
    statusUrlPath: `/logs/${PARENT}/${PARENT}/entries/abcd0000abcd0000abcd0000abcd0000abcd0000abcd0000abcd0000abcd0000`,
    innerHex:
      "abcd0000abcd0000abcd0000abcd0000abcd0000abcd0000abcd0000abcd0000",
    ownerLogIdUuid: PARENT,
    duplicate: false,
  })),
}));

const TEST_KID = new Uint8Array(16).fill(0x42);

let subjectPriv: CryptoKey;

function envWith(bootstrapLogId = PARENT): RegisterGrantEnv {
  return {
    queueEnv: {
      sequencingQueue: {} as DurableObjectNamespace,
      shardCountStr: "4",
    },
    bootstrapEnv: {
      bootstrapLogId,
      r2Grants: {} as R2Bucket,
      r2Mmrs: {} as R2Bucket,
      massifHeight: 14,
    },
    logAuthority: anchoredReader(),
  };
}

async function forestrieAuth(grant: Grant, priv: CryptoKey): Promise<string> {
  const bytes = await encodeCustodianProfileForestrieGrant(
    grant,
    priv,
    TEST_KID,
  );
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return `Forestrie-Grant ${btoa(s)}`;
}

function endorsementGrant(): Grant {
  return {
    logId: uuidToBytes(CHILD),
    ownerLogId: uuidToBytes(PARENT),
    grant: derivedEndorsementGrantFlags(),
    maxHeight: 0,
    minGrowth: 0,
    grantData: new Uint8Array(0),
  };
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  subjectPriv = pair.privateKey;
  const rawExport = (await crypto.subtle.exportKey(
    "raw",
    pair.publicKey,
  )) as ArrayBuffer;
  const raw = new Uint8Array(rawExport);
  testState.bootstrapKey = raw.length === 65 ? raw.slice(1, 65) : raw;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("registerGrant derived endorsement", () => {
  it("accepts GF_DERIVED leaf on warm owner when endorsed R' has no MMRS", async () => {
    const res = await registerGrant(
      new Request(`http://test/register/${PARENT}/grants`, {
        method: "POST",
        headers: {
          Authorization: await forestrieAuth(endorsementGrant(), subjectPriv),
        },
      }),
      envWith(),
    );
    expect(res.status).toBe(303);
  });

  it("rejects when endorser log is not MMRS-warm", async () => {
    const { isLogInitializedMmrs } = await import(
      "../src/scrapi/log-initialized-mmrs.js"
    );
    vi.mocked(isLogInitializedMmrs).mockResolvedValue(false);

    const res = await registerGrant(
      new Request(`http://test/register/${PARENT}/grants`, {
        method: "POST",
        headers: {
          Authorization: await forestrieAuth(endorsementGrant(), subjectPriv),
        },
      }),
      envWith(),
    );
    expect(res.status).toBe(403);
  });

  it("rejects when registered on wrong bootstrap path", async () => {
    const wrongParent = "660e8400-e29b-41d4-a716-446655440001";
    const res = await registerGrant(
      new Request(`http://test/register/${wrongParent}/grants`, {
        method: "POST",
        headers: {
          Authorization: await forestrieAuth(endorsementGrant(), subjectPriv),
        },
      }),
      envWith(wrongParent),
    );
    expect(res.status).toBe(403);
  });

  it("enqueues the signed payload for a log id with non-zero leading bytes", async () => {
    const { enqueueGrantForSequencing } = await import(
      "../src/scrapi/grant-sequencing.js"
    );
    vi.mocked(enqueueGrantForSequencing).mockClear();
    // Re-sign the grant with key 1 as a non-canonical 32-byte log id.
    const arr = decodeCborDeterministic(
      await encodeCustodianProfileForestrieGrant(
        endorsementGrant(),
        subjectPriv,
        TEST_KID,
      ),
    ) as [Uint8Array, Map<number, unknown>, Uint8Array, Uint8Array];
    const fields = decodeCborDeterministic(
      arr[1].get(-65538) as Uint8Array,
    ) as Map<number, unknown>;
    fields.set(
      1,
      new Uint8Array([...new Uint8Array(16).fill(0x77), ...uuidToBytes(CHILD)]),
    );
    const container = encodeCborDeterministic(fields);
    const payload = await grantFieldsInnerHash(container);
    arr[1].set(-65538, container);
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      subjectPriv,
      encodeSigStructure(arr[0], new Uint8Array(0), payload),
    );
    const bytes = encodeCoseSign1Raw(
      arr[0],
      arr[1],
      payload,
      new Uint8Array(signature),
    );
    const res = await registerGrant(
      new Request(`http://test/register/${PARENT}/grants`, {
        method: "POST",
        headers: {
          Authorization: `Forestrie-Grant ${btoa(String.fromCharCode(...bytes))}`,
        },
      }),
      envWith(),
    );
    expect(res.status).toBe(303);
    expect(vi.mocked(enqueueGrantForSequencing).mock.calls[0]![1]).toEqual(
      payload,
    );
  });

  it("answers a grant with two receipts at 394 with 400 and receipt_count", async () => {
    const arr = decodeCborDeterministic(
      await encodeCustodianProfileForestrieGrant(
        endorsementGrant(),
        subjectPriv,
        TEST_KID,
        new Uint8Array(8).fill(1),
      ),
    ) as [Uint8Array, Map<number, unknown>, Uint8Array, Uint8Array];
    arr[1].set(394, [new Uint8Array(8).fill(1), new Uint8Array(8).fill(2)]);
    const bytes = encodeCborDeterministic(arr);
    const res = await registerGrant(
      new Request(`http://test/register/${PARENT}/grants`, {
        method: "POST",
        headers: {
          Authorization: `Forestrie-Grant ${btoa(String.fromCharCode(...bytes))}`,
        },
      }),
      envWith(),
    );
    expect(res.status).toBe(400);
    const body = decodeCborAsObject(new Uint8Array(await res.arrayBuffer()));
    expect((body as { reason?: string }).reason).toBe("receipt_count");
  });
});
