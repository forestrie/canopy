/**
 * GF_DERIVED endorsement register-grant path: append on warm owner O when
 * endorsed root R' has no MMRS yet.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Grant } from "../src/grant/types.js";
import { derivedEndorsementGrantFlags } from "../src/grant/grant-flags.js";
import {
  uuidToBytes,
  decodeCborDeterministic,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
  COSE_ALG_KS256,
  COSE_ALG_ES256,
} from "@forestrie/encoding";
import {
  registerGrant,
  type RegisterGrantEnv,
} from "../src/scrapi/register-grant.js";
import { anchoredReader } from "./helpers/log-authority-stub.js";
import { decodeCborAsObject } from "./helpers/cbor-decode-object.js";
import { encodeCustodianProfileForestrieGrant } from "./helpers/custodian-transparent-grant.js";
import { grantCommitmentHashFromGrant } from "../src/grant/grant-commitment.js";
import {
  ks256StatementTestAddress,
  randomKs256PrivateKeyHex,
  signKs256ForProtectedBytes,
  signKs256StatementForTest,
} from "./ks256-statement-sign.js";

const PARENT = "550e8400-e29b-41d4-a716-446655440000";
const CHILD = "111e4567-e89b-12d3-a456-426614174001";

const testState = vi.hoisted(() => ({
  bootstrapAlg: -7,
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
          bootstrapAlg: testState.bootstrapAlg,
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
let es256BootstrapKey: Uint8Array<ArrayBuffer>;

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
  es256BootstrapKey = raw.length === 65 ? raw.slice(1, 65) : raw;
  testState.bootstrapKey = es256BootstrapKey;
});

// A KS256 row swaps in the KS256 address; the next row gets the ES256 key.
afterEach(() => {
  testState.bootstrapAlg = COSE_ALG_ES256;
  testState.bootstrapKey = es256BootstrapKey;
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

  // The inner hash of log-authority-and-grants.md §4, packed from the
  // fields as written, so a crafted log id is signed exactly as sent.
  async function packedInnerHash(f: Map<number, unknown>): Promise<Uint8Array> {
    const be8 = (n: unknown) => {
      const out = new Uint8Array(8);
      new DataView(out.buffer).setBigUint64(0, BigInt(n as number), false);
      return out;
    };
    const flags32 = new Uint8Array(32);
    flags32.set(f.get(3) as Uint8Array, 24);
    const preimage = new Uint8Array([
      ...(f.get(1) as Uint8Array),
      ...flags32,
      ...be8(f.get(4)),
      ...be8(f.get(5)),
      ...(f.get(2) as Uint8Array),
      ...(f.get(6) as Uint8Array),
    ]);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", preimage));
  }

  it.each([
    ["key 1, 16 bytes of 0x77", 1, CHILD, new Uint8Array(16).fill(0x77)],
    [
      "key 1, d2 84 then zeros",
      1,
      CHILD,
      new Uint8Array([0xd2, 0x84, ...new Uint8Array(14)]),
    ],
    ["key 2, 16 bytes of 0x77", 2, PARENT, new Uint8Array(16).fill(0x77)],
    [
      "key 1, only byte 15 set",
      1,
      CHILD,
      new Uint8Array(16).fill(0, 0, 15).fill(1, 15),
    ],
    [
      "key 2, only byte 15 set",
      2,
      PARENT,
      new Uint8Array(16).fill(0, 0, 15).fill(1, 15),
    ],
  ] as const)(
    "refuses a log id with non-zero leading bytes (%s) with grant_payload_mismatch",
    async (_name, key, uuid, high) => {
      // Re-sign the grant with the log id as a non-canonical 32-byte value.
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
      fields.set(key, new Uint8Array([...high, ...uuidToBytes(uuid)]));
      const container = encodeCborDeterministic(fields);
      const payload = await packedInnerHash(fields);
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
      expect(res.status).toBe(400);
      const body = decodeCborAsObject(new Uint8Array(await res.arrayBuffer()));
      expect((body as { reason?: string }).reason).toBe(
        "grant_payload_mismatch",
      );
    },
  );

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
  // A grant is a log entry, so admission ignores its unprotected header
  // uniformly (protocol ADR-0072 D3, D4; V45). The bootstrap-signed
  // envelope check must not read it either.
  type Parts = [Uint8Array, Map<number, unknown>, Uint8Array, Uint8Array];

  async function es256Parts(): Promise<Parts> {
    return decodeCborDeterministic(
      await encodeCustodianProfileForestrieGrant(
        endorsementGrant(),
        subjectPriv,
        TEST_KID,
      ),
    ) as Parts;
  }

  // The entry's own bytes with the unprotected map in RFC 8949 4.2.1
  // order, or the reverse of it (decoding deterministically refuses that).
  function entryBytes(arr: Parts, order: "canonical" | "reversed"): Uint8Array {
    const hex = (b: Uint8Array) =>
      Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    const pairs = [...arr[1]]
      .map(
        ([k, v]) =>
          [encodeCborDeterministic(k), encodeCborDeterministic(v)] as const,
      )
      .sort((x, y) => (hex(x[0]) < hex(y[0]) ? -1 : 1));
    if (order === "reversed") pairs.reverse();
    const parts = [
      new Uint8Array([0xd2, 0x84]),
      encodeCborDeterministic(arr[0]),
      new Uint8Array([0xa0 | pairs.length]),
      ...pairs.flat(),
      encodeCborDeterministic(arr[2]),
      encodeCborDeterministic(arr[3]),
    ];
    return Uint8Array.from(parts.flatMap((p) => [...p]));
  }

  async function post(bytes: Uint8Array): Promise<Response> {
    return registerGrant(
      new Request(`http://test/register/${PARENT}/grants`, {
        method: "POST",
        headers: {
          Authorization: `Forestrie-Grant ${btoa(String.fromCharCode(...bytes))}`,
        },
      }),
      envWith(),
    );
  }

  const strayLabels: [string, number, unknown][] = [
    [
      "-65800 (the WebAuthn envelope)",
      -65800,
      [new Uint8Array(37), new Uint8Array(2)],
    ],
    ["kcwt (13)", 13, new Uint8Array(8).fill(7)],
    ["-65801 (the retired endorsement)", -65801, new Uint8Array(8).fill(7)],
  ];

  it.each(strayLabels)(
    "admits an ES256 derived grant with %s in its unprotected header",
    async (_name, label, value) => {
      const arr = await es256Parts();
      arr[1].set(label, value);
      expect((await post(entryBytes(arr, "canonical"))).status).toBe(303);
    },
  );

  it("admits an ES256 derived grant whose unprotected keys are not in canonical order", async () => {
    const arr = await es256Parts();
    arr[1].set(13, new Uint8Array(8).fill(7));
    expect((await post(entryBytes(arr, "reversed"))).status).toBe(303);
  });

  it("admits a validly signed ES256 derived grant whose alg -7 is written in a longer head", async () => {
    const arr = await es256Parts();
    const payload = arr[2];
    const short = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [3, "application/forestrie.custodian-statement+cbor"],
        [4, TEST_KID],
      ]),
    );
    // a3 01 26 ...: the alg's head 26 rewritten as 38 06, the same -7.
    expect(Array.from(short.subarray(1, 3))).toEqual([0x01, 0x26]);
    arr[0] = new Uint8Array([
      short[0]!,
      0x01,
      0x38,
      0x06,
      ...short.subarray(3),
    ]);
    arr[3] = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        subjectPriv,
        encodeSigStructure(arr[0], new Uint8Array(0), payload),
      ),
    );
    expect((await post(entryBytes(arr, "canonical"))).status).toBe(303);
  });

  it.each([
    ["an unprotected -65800", "canonical"],
    ["unprotected keys not in canonical order", "reversed"],
  ] as const)(
    "admits a KS256-bootstrapped derived grant with %s",
    async (_name, order) => {
      testState.bootstrapAlg = COSE_ALG_KS256;
      testState.bootstrapKey = new Uint8Array(ks256StatementTestAddress());
      const signed = decodeCborDeterministic(
        signKs256StatementForTest(
          await grantCommitmentHashFromGrant(endorsementGrant()),
        ),
      ) as Parts;
      const arr = await es256Parts();
      arr[0] = signed[0];
      arr[2] = signed[2];
      arr[3] = signed[3];
      arr[1].set(-65800, [new Uint8Array(37), new Uint8Array(2)]);
      expect((await post(entryBytes(arr, order))).status).toBe(303);
    },
  );

  it("refuses a derived grant whose signature does not verify", async () => {
    const arr = await es256Parts();
    arr[3] = arr[3].slice();
    arr[3][0] ^= 0xff;
    expect((await post(entryBytes(arr, "canonical"))).status).toBe(403);
  });

  // The protected alg is part of the authority check: an ES256 bootstrap
  // admits only -7 (or none), a KS256 bootstrap only -65799 (or none;
  // review finding 6.4), and -65800 is refused for any bootstrap (ADR-0072
  // D4). Each entry is validly signed, so only the alg refuses it.
  async function withProtectedAlg(
    bootstrap: "ES256" | "KS256",
    alg: number,
  ): Promise<Uint8Array> {
    const arr = await es256Parts();
    const payload = arr[2];
    if (bootstrap === "ES256") {
      arr[0] = encodeCborDeterministic(
        new Map<number, unknown>([
          [1, alg],
          [3, "application/forestrie.custodian-statement+cbor"],
          [4, TEST_KID],
        ]),
      );
      arr[3] = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          subjectPriv,
          encodeSigStructure(arr[0], new Uint8Array(0), payload),
        ),
      );
    } else {
      testState.bootstrapAlg = COSE_ALG_KS256;
      testState.bootstrapKey = new Uint8Array(ks256StatementTestAddress());
      arr[0] = encodeCborDeterministic(
        new Map<number, unknown>([
          [1, alg],
          [4, testState.bootstrapKey],
        ]),
      );
      arr[3] = signKs256ForProtectedBytes(arr[0], payload);
    }
    return entryBytes(arr, "canonical");
  }

  it.each([
    ["ES256", -7],
    ["KS256", -65799],
  ] as const)(
    "admits a validly signed %s-bootstrapped derived grant whose protected alg is %i",
    async (bootstrap, alg) => {
      expect((await post(await withProtectedAlg(bootstrap, alg))).status).toBe(
        303,
      );
    },
  );

  it.each([
    ["ES256", -35],
    ["ES256", -65799],
    ["KS256", -7],
    ["KS256", -35],
  ] as const)(
    "refuses a validly signed %s-bootstrapped derived grant whose protected alg is %i",
    async (bootstrap, alg) => {
      expect((await post(await withProtectedAlg(bootstrap, alg))).status).toBe(
        403,
      );
    },
  );

  // Admission reads the envelope before any signature, so -65800 is a 400
  // with the envelope's reason, never a 403 from the signer check.
  it.each(["ES256", "KS256"] as const)(
    "refuses a validly signed %s-bootstrapped derived grant whose protected alg is -65800",
    async (bootstrap) => {
      const res = await post(await withProtectedAlg(bootstrap, -65800));
      expect(res.status).toBe(400);
      const body = decodeCborAsObject(new Uint8Array(await res.arrayBuffer()));
      expect((body as { reason?: string }).reason).toBe(
        "webauthn_entry_unsupported",
      );
    },
  );

  it("refuses a KS256-bootstrapped derived grant signed by another key", async () => {
    testState.bootstrapAlg = COSE_ALG_KS256;
    testState.bootstrapKey = new Uint8Array(ks256StatementTestAddress());
    const signed = decodeCborDeterministic(
      signKs256StatementForTest(
        await grantCommitmentHashFromGrant(endorsementGrant()),
        randomKs256PrivateKeyHex(),
      ),
    ) as Parts;
    const arr = await es256Parts();
    arr[0] = signed[0];
    arr[2] = signed[2];
    arr[3] = signed[3];
    expect((await post(entryBytes(arr, "canonical"))).status).toBe(403);
  });

  // ADR-0077: a grant is a log entry, so a protected -65801 refuses it as
  // it refuses a statement. The grant is validly signed.
  it("refuses a derived grant with a protected -65801 as endorsement_invalid", async () => {
    const arr = await es256Parts();
    arr[0] = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [3, "application/forestrie.custodian-statement+cbor"],
        [4, TEST_KID],
        [-65801, new Uint8Array(8).fill(7)],
      ]),
    );
    arr[3] = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        subjectPriv,
        encodeSigStructure(arr[0], new Uint8Array(0), arr[2]),
      ),
    );
    const res = await post(entryBytes(arr, "canonical"));
    expect(res.status).toBe(403);
    const body = decodeCborAsObject(new Uint8Array(await res.arrayBuffer()));
    expect((body as { reason?: string }).reason).toBe("endorsement_invalid");
  });
});
