/**
 * The entry-digest is the statement's identity at registration (protocol
 * ADR-0072 D2; plan decision V22): it is the content hash enqueued and the
 * status id in `Location`, so one statement is one entry whatever its
 * wrapping. Tagged or untagged, under any unprotected header, posted as
 * application/cose or inside the application/cbor wrapper, a statement
 * gets one `Location`; the queue answers every resubmission as a duplicate,
 * and canopy returns that same `Location`.
 *
 * Calls registerSignedStatement with a sequencing queue, so grant
 * authorisation is enforced: the grant carries a real -01 receipt, signed
 * by a test sealer the receipt authority resolves to. The queue is a fake
 * that holds one row per (log, content hash) as the Durable Object does
 * (forestrie-ingress's sequencingqueue-one-entry test covers the DO).
 */

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  COSE_ALG_ES256,
  encodeCborDeterministic,
  encodeSigStructure,
} from "@forestrie/encoding";
import {
  readStatementEnvelope,
  statementEntryDigest,
} from "@forestrie/receipt-verify";
import worker from "../src/index";
import type { Env } from "../src/index";
import type { Grant } from "../src/grant";
import { uuidToBytes } from "../src/grant";
import { grantCommitmentHashFromGrant } from "../src/grant/grant-commitment.js";
import { registerSignedStatement } from "../src/scrapi/register-signed-statement.js";
import { forestrieGrantAuthorizationHeader } from "./helpers/custodian-transparent-grant";
import { exportXy, generateP256 } from "./helpers/endorsed-statement.js";
import {
  seedGenesisChainIdentity,
  validGenesisV2Es256CborMap,
} from "./helpers/genesis-v2-body.js";
import { inclusionReceipt } from "./helpers/grant-receipt-01.js";
import { anchoredReader } from "./helpers/log-authority-stub.js";
import { mintTestOnboardToken } from "./helpers/onboard-token.js";

const testEnv = env as unknown as Env;
const OWNER_LOG_ID = "660e8400-e29b-41d4-a716-446655440001";

let bootstrapLogId = "";
let signer: CryptoKeyPair;
let signerXy: Uint8Array;
let sealer: CryptoKeyPair;

beforeAll(async () => {
  signer = await generateP256();
  signerXy = await exportXy(signer.publicKey);
  sealer = await generateP256();
  bootstrapLogId = crypto.randomUUID();
  const { token } = await mintTestOnboardToken(testEnv, "entry-digest");
  const genesis = validGenesisV2Es256CborMap({ bootstrapKey: signerXy });
  await seedGenesisChainIdentity(testEnv, genesis);
  const res = await worker.fetch(
    new Request(`http://localhost/api/forest/${bootstrapLogId}/genesis`, {
      method: "POST",
      headers: {
        "Content-Type": "application/cbor",
        Authorization: `Bearer ${token}`,
      },
      body: encodeCborDeterministic(genesis) as Uint8Array,
    }),
    testEnv,
    {} as ExecutionContext,
  );
  expect(res.status).toBe(201);
});

/** A queue holding one row per (log, content hash), as the DO does. */
function fakeQueue() {
  const rows: { logId: string; contentHash: string; duplicate: boolean }[] = [];
  const held = new Map<string, number>();
  const hex = (b: ArrayBuffer) =>
    Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join(
      "",
    );
  const stub = {
    async enqueue(logId: ArrayBuffer, contentHash: ArrayBuffer) {
      const key = `${hex(logId)}/${hex(contentHash)}`;
      const seq = held.get(key);
      rows.push({
        logId: hex(logId),
        contentHash: hex(contentHash),
        duplicate: seq !== undefined,
      });
      if (seq !== undefined) return { seq, duplicate: true };
      held.set(key, held.size + 1);
      return { seq: held.size, duplicate: false };
    },
  };
  const ns = {
    idFromName: () => ({}) as DurableObjectId,
    get: () => stub,
  } as unknown as DurableObjectNamespace;
  return { ns, rows, enqueued: () => held.size };
}

function dataLogGrant(dataLogId: string): Grant {
  const flags = new Uint8Array(8);
  flags[3] = 0x03; // GF_CREATE | GF_EXTEND
  flags[7] = 0x02; // GF_DATA_LOG
  return {
    logId: uuidToBytes(dataLogId),
    ownerLogId: uuidToBytes(OWNER_LOG_ID),
    grant: flags,
    maxHeight: 0,
    minGrowth: 0,
    grantData: signerXy,
  };
}

async function completedGrantHeader(grant: Grant): Promise<string> {
  const { receipt } = await inclusionReceipt({
    signer: sealer.privateKey,
    entryDigest: await grantCommitmentHashFromGrant(grant),
    idtimestamp: 0x0102030405060708n,
  });
  return forestrieGrantAuthorizationHeader(
    grant,
    signer.privateKey,
    new Uint8Array(16).fill(0x16),
    receipt,
  );
}

async function statement(tagged: boolean): Promise<Uint8Array> {
  const protectedHeader = encodeCborDeterministic(
    new Map<number, unknown>([
      [1, COSE_ALG_ES256],
      [4, signerXy.slice(0, 32)],
    ]),
  );
  const payload = new TextEncoder().encode("one statement");
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signer.privateKey,
      encodeSigStructure(protectedHeader, new Uint8Array(0), payload),
    ),
  );
  const body = encodeCborDeterministic([
    protectedHeader,
    new Map(),
    payload,
    signature,
  ]);
  return tagged ? concat(new Uint8Array([0xd2]), body) : body;
}

/** The same statement under another unprotected header. */
function withUnprotected(stmt: Uint8Array, item: Uint8Array): Uint8Array {
  const e = readStatementEnvelope(stmt);
  return concat(
    new Uint8Array([0x84]),
    e.protectedItem,
    item,
    e.payloadItem,
    e.signatureItem,
  );
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

async function register(
  queue: DurableObjectNamespace,
  dataLogId: string,
  body: Uint8Array,
  contentType = 'application/cose; cose-type="cose-sign1"',
): Promise<Response> {
  return registerSignedStatement(
    new Request(`http://localhost/register/${bootstrapLogId}/entries`, {
      method: "POST",
      headers: {
        "content-type": contentType,
        Authorization: await completedGrantHeader(dataLogGrant(dataLogId)),
      },
      body,
    }),
    queue,
    "1",
    undefined,
    async () => [sealer.publicKey],
    "test",
    bootstrapLogId,
    testEnv.R2_GRANTS,
    { SUPPORTED_CHAINS_RPC: "" },
    anchoredReader(),
  );
}

describe("register-signed-statement: one statement, one entry (D2, V22)", () => {
  it("enqueues the entry-digest and names it in Location", async () => {
    const { ns, rows } = fakeQueue();
    const dataLogId = crypto.randomUUID();
    const stmt = await statement(false);
    const res = await register(ns, dataLogId, stmt);

    const digestHex = Array.from(await statementEntryDigest(stmt), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe(
      `http://localhost/logs/${bootstrapLogId}/${dataLogId}/entries/${digestHex}`,
    );
    expect(rows).toEqual([
      {
        logId: dataLogId.replace(/-/g, ""),
        contentHash: digestHex,
        duplicate: false,
      },
    ]);
  });

  it("answers a resubmission in every other wrapping with the first Location, enqueuing nothing", async () => {
    const { ns, rows, enqueued } = fakeQueue();
    const dataLogId = crypto.randomUUID();
    const untagged = await statement(false);
    const first = await register(ns, dataLogId, untagged);
    expect(first.status).toBe(303);
    const location = first.headers.get("Location");

    const resubmissions: [string, Uint8Array, string?][] = [
      ["byte-identical", untagged],
      ["tagged", concat(new Uint8Array([0xd2]), untagged)],
      [
        "another unprotected header",
        withUnprotected(
          untagged,
          encodeCborDeterministic(new Map([[33, new Uint8Array(4)]])),
        ),
      ],
      [
        "the application/cbor wrapper",
        encodeCborDeterministic(
          new Map<string, unknown>([["signedStatement", untagged]]),
        ),
        "application/cbor",
      ],
    ];
    for (const [name, body, contentType] of resubmissions) {
      const res = await register(ns, dataLogId, body, contentType);
      expect({
        name,
        status: res.status,
        location: res.headers.get("Location"),
      }).toEqual({ name, status: 303, location });
    }
    expect(enqueued()).toBe(1);
    expect(rows.map((r) => r.duplicate)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
  });
});
