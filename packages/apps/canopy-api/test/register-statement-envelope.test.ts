/**
 * Statement admission reads the statement as protocol ADR-0072 D2's strict
 * envelope and nothing else: tag 18 or none, the protected header as valid
 * CBOR in the signer's own encoding (plan ruling V33), the unprotected
 * header never decoded, and an entry whose own alg is -65800 refused (D4).
 * Grant authorisation, the kid binding and the signature check all run on
 * the COSE_Sign1 inside the tag, on the ES256 and the KS256 paths alike.
 *
 * Drives the real worker in pool-test mode, as
 * register-statement-admission.test.ts does: with no sequencing queue, a
 * statement that passes every check ends at the post-verification 503
 * naming SEQUENCING_QUEUE. The protocol's `statements` vectors carry a kid
 * no grant binds, so their refusals run as they are, and the accepted
 * shapes are rebuilt here under a key the grant does bind; an unprotected
 * header is not signed, so the vectors' own headers are spliced in.
 */

import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  COSE_ALG_ES256,
  encodeCborDeterministic,
  encodeSigStructure,
} from "@forestrie/encoding";
import { readStatementEnvelope } from "@forestrie/receipt-verify";
import worker from "../src/index";
import type { Env } from "../src/index";
import type { Grant } from "../src/grant";
import { uuidToBytes } from "../src/grant";
import { decodeCborAsObject } from "./helpers/cbor-decode-object.js";
import { forestrieGrantAuthorizationHeader } from "./helpers/custodian-transparent-grant";
import { exportXy, generateP256 } from "./helpers/endorsed-statement.js";
import {
  seedGenesisChainIdentity,
  validGenesisV2Es256CborMap,
} from "./helpers/genesis-v2-body.js";
import { mintTestOnboardToken } from "./helpers/onboard-token.js";
import profile01 from "../../../merklelog/test/testdata/mmr-profile-01.json";
import erc7710 from "./fixtures/erc7710-statements.json";

const UNIVOCITY = "https://univocity.test";
const OWNER_LOG_ID = "660e8400-e29b-41d4-a716-446655440001";

const testEnv = env as unknown as Env;
/**
 * univocity configured, anchored answers not cached, and no chain RPC: a
 * KS256 statement is checked by recovery, never by an ERC-1271 call.
 */
const workerEnv = {
  ...testEnv,
  UNIVOCITY_SERVICE_URL: UNIVOCITY,
  UNIVOCITY_AUTHORITY_CACHE_SECONDS: "0",
  SUPPORTED_CHAINS_RPC: "",
} as Env;

let bootstrapLogId = "";
let signer: CryptoKeyPair;
let signerXy: Uint8Array;

function hex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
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

/** A shortest-form byte string head and its content. */
function bstr(content: Uint8Array): Uint8Array {
  const n = content.length;
  if (n < 24) return concat(new Uint8Array([0x40 | n]), content);
  if (n < 256) return concat(new Uint8Array([0x58, n]), content);
  return concat(new Uint8Array([0x59, n >> 8, n & 0xff]), content);
}

/**
 * An ES256 statement built byte by byte, so its protected header can be in
 * any encoding the signer chose and its unprotected header any item.
 */
async function es256Statement(opts: {
  protectedHeader?: Uint8Array;
  unprotectedItem?: Uint8Array;
  tagged?: boolean;
  payload?: Uint8Array;
}): Promise<Uint8Array> {
  const protectedHeader =
    opts.protectedHeader ??
    encodeCborDeterministic(
      new Map<number, unknown>([
        [1, COSE_ALG_ES256],
        [4, signerXy.slice(0, 32)],
      ]),
    );
  const payload = opts.payload ?? new TextEncoder().encode("log entry");
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signer.privateKey,
      encodeSigStructure(protectedHeader, new Uint8Array(0), payload),
    ),
  );
  return concat(
    new Uint8Array(opts.tagged ? [0xd2, 0x84] : [0x84]),
    bstr(protectedHeader),
    opts.unprotectedItem ?? new Uint8Array([0xa0]),
    bstr(payload),
    bstr(signature),
  );
}

function vectorStatement(name: string): Uint8Array {
  const row = profile01.statements.find((s) => s.name === name);
  if (!row) throw new Error(`no statements vector ${name}`);
  return hex(row.statement_hex);
}

/** The vector's unprotected header item, as submitted. */
function vectorUnprotected(name: string): Uint8Array {
  return readStatementEnvelope(vectorStatement(name)).unprotectedItem;
}

beforeAll(async () => {
  signer = await generateP256();
  signerXy = await exportXy(signer.publicKey);
  bootstrapLogId = crypto.randomUUID();
  const { token } = await mintTestOnboardToken(testEnv, "statement-envelope");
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

afterEach(() => {
  vi.restoreAllMocks();
});

/** univocity answers every log's authority read as anchored. */
function stubAnchored(): void {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (!url.startsWith(UNIVOCITY)) return realFetch(input, init);
    return new Response(
      encodeCborDeterministic({
        state: "anchored",
        alg: -7,
        key: new Uint8Array(64).fill(3),
        final: false,
      }) as unknown as BodyInit,
      { status: 200, headers: { "content-type": "application/cbor" } },
    );
  });
}

function dataLogGrant(grantData: Uint8Array): Grant {
  const flags = new Uint8Array(8);
  flags[3] = 0x03; // GF_CREATE | GF_EXTEND
  flags[7] = 0x02; // GF_DATA_LOG
  return {
    logId: uuidToBytes(crypto.randomUUID()),
    ownerLogId: uuidToBytes(OWNER_LOG_ID),
    grant: flags,
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

type Posted = { status: number; body: Record<string, unknown> | null };

async function post(
  body: Uint8Array,
  opts: { grantData?: Uint8Array; contentType?: string } = {},
): Promise<Posted> {
  stubAnchored();
  const authHeader = await forestrieGrantAuthorizationHeader(
    dataLogGrant(opts.grantData ?? signerXy),
    signer.privateKey,
    new Uint8Array(16).fill(0x16),
  );
  const response = await worker.fetch(
    new Request(`http://localhost/register/${bootstrapLogId}/entries`, {
      method: "POST",
      headers: {
        "content-type":
          opts.contentType ?? 'application/cose; cose-type="cose-sign1"',
        Authorization: authHeader,
      },
      body,
    }),
    workerEnv,
    {} as ExecutionContext,
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    body:
      bytes.length > 0
        ? (decodeCborAsObject(bytes) as Record<string, unknown>)
        : null,
  };
}

/** Every check passed; only the absent sequencing queue stopped it. */
function expectAdmitted(r: Posted): void {
  expect({ status: r.status, detail: String(r.body?.detail ?? "") }).toEqual({
    status: 503,
    detail: expect.stringContaining("SEQUENCING_QUEUE"),
  });
}

describe("register-signed-statement: the strict envelope (ADR-0072 D2, D4)", () => {
  const refusals = profile01.statements.filter(
    (s) => s.expect.result === "reject",
  );

  it.each(refusals.map((s) => [s.name, s]))(
    "refuses %s with its reason",
    async (_, row) => {
      const r = await post(hex(row.statement_hex));
      const reason = (row.expect as { reason: string }).reason;
      // The envelope's reasons are 400; the endorsement stage that follows
      // it (the protected -65801, ADR-0077) is 403.
      expect({ status: r.status, reason: r.body?.reason }).toEqual({
        status: reason === "endorsement_invalid" ? 403 : 400,
        reason,
      });
    },
  );

  it("admits an untagged statement", async () => {
    expectAdmitted(await post(await es256Statement({})));
  });

  it("admits a tag-18 statement, checking the COSE_Sign1 inside the tag", async () => {
    expectAdmitted(await post(await es256Statement({ tagged: true })));
  });

  it("admits an unprotected header the signature does not cover, without decoding it", async () => {
    for (const name of [
      "accept/unprotected-label",
      "accept/unprotected-label-deeply-nested",
      "accept/unprotected-webauthn-envelope",
      "accept/unprotected-kcwt",
      "accept/unprotected-label-65801",
    ]) {
      expectAdmitted(
        await post(
          await es256Statement({ unprotectedItem: vectorUnprotected(name) }),
        ),
      );
    }
  });

  it("admits a protected header in the signer's own key order and head lengths", async () => {
    // {4: kid, 1: -7}: not bytewise order, and alg written 0x38 0x06.
    const kid = signerXy.slice(0, 32);
    const protectedHeader = concat(
      new Uint8Array([0xa2, 0x04, 0x58, 0x20]),
      kid,
      new Uint8Array([0x01, 0x38, 0x06]),
    );
    expectAdmitted(await post(await es256Statement({ protectedHeader })));
  });

  it("refuses an empty payload's forged signature but not its envelope", async () => {
    const statement = await es256Statement({ payload: new Uint8Array(0) });
    statement[statement.length - 1] ^= 0x01;
    const r = await post(statement);
    expect(r.status).toBe(400);
    expect(String(r.body?.detail ?? "")).toContain("signature");
  });

  it("admits the application/cbor wrapper by its inner statement", async () => {
    const statement = await es256Statement({ tagged: true });
    const wrapper = encodeCborDeterministic(
      new Map<string, unknown>([["signedStatement", statement]]),
    ) as Uint8Array;
    expectAdmitted(await post(wrapper, { contentType: "application/cbor" }));
  });

  it("refuses an application/cbor wrapper without a signedStatement byte string", async () => {
    const wrapper = encodeCborDeterministic(
      new Map<string, unknown>([["statement", new Uint8Array(4)]]),
    ) as Uint8Array;
    const r = await post(wrapper, { contentType: "application/cbor" });
    expect(r.status).toBe(400);
  });
});

describe("register-signed-statement: protocol#28 delegation/D_AB-tag18 (KS256)", () => {
  const row = erc7710.statements.find(
    (s) => s.name === "delegation/D_AB-tag18",
  )!;
  const tagged = hex(row.cose_sign1_hex);
  // The agent A statement key's address is both the kid and the grant's
  // 20-byte KS256 grantData.
  const address = hex(
    erc7710.keys.find(
      (k) =>
        k.label === "protocol vectors delegated spend: agent A statement key",
    )!.address_hex,
  );

  it("registers the tagged statement", async () => {
    expect(tagged[0]).toBe(0xd2);
    expectAdmitted(await post(tagged, { grantData: address }));
  });

  it("registers its untagged form too", async () => {
    expectAdmitted(await post(tagged.slice(1), { grantData: address }));
  });

  it("does not decode an unprotected header on the KS256 path", async () => {
    const env = readStatementEnvelope(tagged);
    const spliced = concat(
      new Uint8Array([0xd2, 0x84]),
      env.protectedItem,
      vectorUnprotected("accept/unprotected-label-deeply-nested"),
      env.payloadItem,
      env.signatureItem,
    );
    expectAdmitted(await post(spliced, { grantData: address }));
  });

  it("refuses it under another address", async () => {
    const r = await post(tagged, { grantData: new Uint8Array(20).fill(7) });
    expect(r.status).toBe(403);
  });
});
