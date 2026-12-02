import { signCoseSign1Statement } from "@forestrie/encoding";
import {
  COSE_LABEL_TREE_SIZE_2,
  COSE_LABEL_VDS,
  VDS_MMR_CONSISTENCY,
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { decodeCborAsObject } from "./helpers/cbor-decode-object.js";
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { encodeEntryId } from "../src/scrapi/entry-id";
import worker from "../src/index";
import type { Env } from "../src/index";
import { uuidToBytes } from "../src/grant";
import type { Grant } from "../src/grant";
import { custodianStatementKidFromXyGrantData } from "../src/grant/custodian-statement-kid.js";
import { forestrieGrantAuthorizationHeader } from "./helpers/custodian-transparent-grant";
import {
  seedGenesisChainIdentity,
  validGenesisV2Es256CborMap,
} from "./helpers/genesis-v2-body.js";
import { mintTestOnboardToken } from "./helpers/onboard-token.js";
import {
  encodePeakReceiptCoseSign1,
  putMmrsFixture,
} from "./helpers/mmrs-r2-fixture.js";

const testEnv = env as unknown as Env;

/** Set in beforeAll: genesis for this id is stored in R2_GRANTS. */
let flowBootstrapLogId = "";

let flowGrantPriv: CryptoKey;
/** ES256 public key as x‖y (64 bytes); matches {@link flowGrantPriv}. */
let flowGrantData64: Uint8Array;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  flowGrantPriv = pair.privateKey;
  const exported = await crypto.subtle.exportKey("raw", pair.publicKey);
  const raw = new Uint8Array(exported as ArrayBuffer);
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error("expected uncompressed P-256 raw public key");
  }
  flowGrantData64 = raw.subarray(1, 65);

  flowBootstrapLogId = crypto.randomUUID();
  const { token } = await mintTestOnboardToken(testEnv, "scrapi-flow");

  await seedGenesisChainIdentity(
    testEnv,
    validGenesisV2Es256CborMap({ bootstrapKey: flowGrantData64 }),
  );
  const genesisBody = encodeCborDeterministic(
    validGenesisV2Es256CborMap({
      bootstrapKey: flowGrantData64,
    }),
  ) as Uint8Array;
  const res = await worker.fetch(
    new Request(`http://localhost/api/forest/${flowBootstrapLogId}/genesis`, {
      method: "POST",
      headers: {
        "Content-Type": "application/cbor",
        Authorization: `Bearer ${token}`,
      },
      body: genesisBody,
    }),
    testEnv,
    {} as ExecutionContext,
  );
  expect(res.status).toBe(201);
});

describe("SCRAPI flow", () => {
  // This test requires the SEQUENCED_CONTENT DO to be seeded with lookup data.
  // Skipping until we have proper DO test fixtures for cross-worker RPC.
  it.skip("query-registration-status redirects to permanent receipt URL", async () => {
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";
    const contentHash = "ab".repeat(32);

    const massifHeight = 14;
    const idtimestampHex = "0102030405060708";
    const mmrIndex = "42";

    // TODO: Seed the SEQUENCED_CONTENT DO with lookup data.
    // The old KV-based RANGER_MMR_INDEX is replaced by the SequencedContent DO.

    const expectedEntryId = encodeEntryId({
      idtimestamp: BigInt(`0x${idtimestampHex}`),
      mmrIndex,
    });

    const request = new Request(
      `http://localhost/logs/${flowBootstrapLogId}/${logId}/entries/${contentHash}`,
    );
    const response = await worker.fetch(
      request,
      testEnv,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      `http://localhost/logs/${flowBootstrapLogId}/${logId}/${massifHeight}/entries/${expectedEntryId}/receipt`,
    );
  });

  it("POST /register/entries without Forestrie-Grant returns 401", async () => {
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";

    const request = new Request(
      `http://localhost/register/${flowBootstrapLogId}/entries`,
      {
        method: "POST",
        headers: {
          "content-type": 'application/cose; cose-type="cose-sign1"',
        },
        body: new Uint8Array([0x80]),
      },
    );

    const response = await worker.fetch(
      request,
      testEnv,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(401);
    const bodyBytes = new Uint8Array(await response.arrayBuffer());
    const decoded = decodeCborAsObject(bodyBytes) as any;
    expect(decoded).toMatchObject({
      title: "Unauthorized",
      status: 401,
    });
    expect(decoded.reason).toBe("grant_required");
  });

  it("POST /register/entries with invalid grant value returns 400", async () => {
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";

    const request = new Request(
      `http://localhost/register/${flowBootstrapLogId}/entries`,
      {
        method: "POST",
        headers: {
          "content-type": 'application/cose; cose-type="cose-sign1"',
          Authorization: "Forestrie-Grant not-valid-base64!!!",
        },
        body: new Uint8Array([0x80]),
      },
    );

    const response = await worker.fetch(
      request,
      testEnv,
      {} as ExecutionContext,
    );

    expect([400, 401]).toContain(response.status);
    const bodyBytes = new Uint8Array(await response.arrayBuffer());
    const decoded = decodeCborAsObject(bodyBytes) as any;
    expect(decoded).toMatchObject({ status: response.status });
  });

  it("POST with valid grant and matching signer proceeds to enqueue (303 or 503)", async () => {
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";
    const statementKid = flowGrantData64.subarray(0, 32);
    const kid16 = custodianStatementKidFromXyGrantData(flowGrantData64);
    const idtimestampBytes = new Uint8Array(8).fill(42);

    const flags = new Uint8Array(8);
    flags[3] = 0x03; // GF_CREATE | GF_EXTEND
    flags[7] = 0x02; // GF_DATA_LOG
    const grant: Grant = {
      logId: uuidToBytes(logId),
      ownerLogId: uuidToBytes("660e8400-e29b-41d4-a716-446655440001"),
      grant: flags,
      maxHeight: 0,
      minGrowth: 0,
      grantData: flowGrantData64,
    };
    // Plan 0014: Forestrie-Grant uses Custodian COSE profile (digest payload + -65538).
    const authHeader = await forestrieGrantAuthorizationHeader(
      grant,
      flowGrantPriv,
      kid16,
      idtimestampBytes,
    );

    const payload = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]); // "Hello"
    const coseSign1 = await signCoseSign1Statement(
      payload,
      statementKid,
      flowGrantPriv,
    );

    const request = new Request(
      `http://localhost/register/${flowBootstrapLogId}/entries`,
      {
        method: "POST",
        headers: {
          "content-type": 'application/cose; cose-type="cose-sign1"',
          Authorization: authHeader,
        },
        body: coseSign1,
      },
    );

    const response = await worker.fetch(
      request,
      testEnv,
      {} as ExecutionContext,
    );

    expect([303, 503]).toContain(response.status);
    if (response.status === 303) {
      expect(response.headers.get("Location")).toContain(
        `/logs/${flowBootstrapLogId}/${logId}/entries/`,
      );
    } else {
      const problem = decodeCborAsObject(
        new Uint8Array(await response.arrayBuffer()),
      ) as { detail?: string };
      expect(String(problem.detail ?? "")).toContain("SEQUENCING_QUEUE");
    }
    // 503 when wrangler.test omits SEQUENCING_QUEUE; 303 when queue is bound (e.g. wrangler dev)
  });

  it("accepts a statement with {1: alg, 3: cty, 4: kid} all in the protected header (FOR-341 F1)", async () => {
    // Compatibility proof for the encoding 0.2.0 protected-header extension:
    // register verifies the ES256 signature over the *received* protected
    // bstr and reads only kid (label 4) from it, so the extra protected
    // labels alg (1) and cty (3) must pass structure validation, signer
    // binding, and signature verification unchanged. A failure in any of
    // those returns 400/403; reaching enqueue yields 303 (queue bound) or
    // the post-verification 503 (SEQUENCING_QUEUE unbound in wrangler.test).
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";
    const statementKid = flowGrantData64.subarray(0, 32);
    const kid16 = custodianStatementKidFromXyGrantData(flowGrantData64);
    const idtimestampBytes = new Uint8Array(8).fill(43);

    const flags = new Uint8Array(8);
    flags[3] = 0x03; // GF_CREATE | GF_EXTEND
    flags[7] = 0x02; // GF_DATA_LOG
    const grant: Grant = {
      logId: uuidToBytes(logId),
      ownerLogId: uuidToBytes("660e8400-e29b-41d4-a716-446655440001"),
      grant: flags,
      maxHeight: 0,
      minGrowth: 0,
      grantData: flowGrantData64,
    };
    const authHeader = await forestrieGrantAuthorizationHeader(
      grant,
      flowGrantPriv,
      kid16,
      idtimestampBytes,
    );

    const payload = new TextEncoder().encode('{"hello":"protected-cty"}');
    const coseSign1 = await signCoseSign1Statement(
      payload,
      statementKid,
      flowGrantPriv,
      { alg: -7, cty: "application/json" },
    );

    // Prove the statement under test really carries {1,3,4} protected.
    const tuple = decodeCborDeterministic(coseSign1) as unknown[];
    const protectedMap = decodeCborDeterministic(
      tuple[0] as Uint8Array,
    ) as unknown;
    expect(headerGet(protectedMap, 1)).toBe(-7);
    expect(headerGet(protectedMap, 3)).toBe("application/json");
    expect(headerGet(protectedMap, 4)).toBeInstanceOf(Uint8Array);

    const request = new Request(
      `http://localhost/register/${flowBootstrapLogId}/entries`,
      {
        method: "POST",
        headers: {
          "content-type": 'application/cose; cose-type="cose-sign1"',
          Authorization: authHeader,
        },
        body: coseSign1,
      },
    );

    const response = await worker.fetch(
      request,
      testEnv,
      {} as ExecutionContext,
    );

    // Any structure/kid/signature intolerance of the extra protected labels
    // would surface as 4xx before either of these.
    expect([303, 503]).toContain(response.status);
    if (response.status === 303) {
      expect(response.headers.get("Location")).toContain(
        `/logs/${flowBootstrapLogId}/${logId}/entries/`,
      );
    } else {
      const problem = decodeCborAsObject(
        new Uint8Array(await response.arrayBuffer()),
      ) as { detail?: string };
      // Post-verification 503: enqueue unavailable, not a statement rejection.
      expect(String(problem.detail ?? "")).toContain("SEQUENCING_QUEUE");
    }
  });

  it("accepts a statement with CWT claims (label 15: iss/sub) in the protected header (FOR-371)", async () => {
    // SCITT signed statements add protected label 15 (CWT claims, RFC 9597).
    // Registration verifies the signature over the received protected bstr
    // and reads only kid (label 4), so the claims map must pass structure
    // validation, signer binding, and signature verification unchanged —
    // the same compatibility contract the FOR-341 F1 test proves for
    // labels 1 and 3.
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";
    const statementKid = flowGrantData64.subarray(0, 32);
    const kid16 = custodianStatementKidFromXyGrantData(flowGrantData64);
    const idtimestampBytes = new Uint8Array(8).fill(43);

    const flags = new Uint8Array(8);
    flags[3] = 0x03; // GF_CREATE | GF_EXTEND
    flags[7] = 0x02; // GF_DATA_LOG
    const grant: Grant = {
      logId: uuidToBytes(logId),
      ownerLogId: uuidToBytes("660e8400-e29b-41d4-a716-446655440001"),
      grant: flags,
      maxHeight: 0,
      minGrowth: 0,
      grantData: flowGrantData64,
    };
    const authHeader = await forestrieGrantAuthorizationHeader(
      grant,
      flowGrantPriv,
      kid16,
      idtimestampBytes,
    );

    const payload = new TextEncoder().encode('{"hello":"cwt-claims"}');
    // Mirror the CLI defaults: iss = hex kid, sub = payload hash form.
    const iss = Array.from(statementKid, (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const coseSign1 = await signCoseSign1Statement(
      payload,
      statementKid,
      flowGrantPriv,
      {
        alg: -7,
        cty: "application/json",
        cwtClaims: { iss, sub: "sha-256:test-subject" },
      },
    );

    // Prove the statement under test really carries the claims protected.
    const tuple = decodeCborDeterministic(coseSign1) as unknown[];
    const protectedMap = decodeCborDeterministic(
      tuple[0] as Uint8Array,
    ) as unknown;
    const claims = headerGet(protectedMap, 15);
    expect(headerGet(claims, 1)).toBe(iss);
    expect(headerGet(claims, 2)).toBe("sha-256:test-subject");

    const request = new Request(
      `http://localhost/register/${flowBootstrapLogId}/entries`,
      {
        method: "POST",
        headers: {
          "content-type": 'application/cose; cose-type="cose-sign1"',
          Authorization: authHeader,
        },
        body: coseSign1,
      },
    );

    const response = await worker.fetch(
      request,
      testEnv,
      {} as ExecutionContext,
    );

    // Any intolerance of the claims map surfaces as 4xx before either of
    // these (303 = enqueued; 503 = SEQUENCING_QUEUE unbound in wrangler.test).
    expect([303, 503]).toContain(response.status);
    if (response.status === 303) {
      expect(response.headers.get("Location")).toContain(
        `/logs/${flowBootstrapLogId}/${logId}/entries/`,
      );
    } else {
      const problem = decodeCborAsObject(
        new Uint8Array(await response.arrayBuffer()),
      ) as { detail?: string };
      expect(String(problem.detail ?? "")).toContain("SEQUENCING_QUEUE");
    }
  });

  it("resolve-receipt returns a COSE_Sign1 receipt with an attached proof", async () => {
    const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";
    const massifHeight = 3;

    // Entry id encodes (idtimestamp, mmrIndex). We only use mmrIndex for receipt lookup.
    const idtimestamp = 0x0102030405060708n;
    const mmrIndex = 0n;
    const entryId = encodeEntryId({ idtimestamp, mmrIndex });

    // --- Build minimal v2 massif + checkpoint fixtures in R2_MMRS ---

    // COSE / MMRIVER constants
    const SEAL_PEAK_RECEIPTS_LABEL = -65931;

    // Minimal pre-signed peak receipt (detached payload).
    const emptyBstr = new Uint8Array();
    const emptySig = new Uint8Array();
    const peakReceipt: any[] = [
      emptyBstr,
      new Map<number, unknown>(),
      null,
      emptySig,
    ];
    const peakReceiptBytes = encodeCborDeterministic(peakReceipt);

    // Checkpoint format v3 (ADR-0046): detached (null) payload; sealed size
    // is tree-size-2 of the consistency proof under the verifiable-proofs
    // unprotected header (label 396, key -2). ADR-0066 D1 as amended
    // (FOR-568): resolve-receipt reads the SIGNED tree-size-2 from the
    // protected header, so the checkpoint's protected map must carry the
    // canonical sealer shape `{1: alg, 395: 3, -65933: tree-size-2}` (this
    // fixture's checkpoint is never signature-checked, so the labels alone
    // are sufficient).
    const mmrSize = 3n;
    const consistencyProof = encodeCborDeterministic([0n, mmrSize, [], []]);
    const verifiableProofs = new Map<number, unknown>([[-2, consistencyProof]]);

    // Checkpoint COSE_Sign1: unprotected carries the proof and peak receipts.
    const checkpointUnprotected = new Map<number, unknown>([
      [396, verifiableProofs],
      [SEAL_PEAK_RECEIPTS_LABEL, [peakReceiptBytes]],
    ]);
    const checkpointProtected = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [COSE_LABEL_VDS, VDS_MMR_CONSISTENCY],
        [COSE_LABEL_TREE_SIZE_2, mmrSize],
      ]),
    );
    const checkpoint: any[] = [
      checkpointProtected,
      checkpointUnprotected,
      null,
      emptySig,
    ];
    const checkpointBytes = encodeCborDeterministic(checkpoint);

    // Massif blob layout (v2):
    // fixed header (256) + index header (32) + v2 index data + peak stack (2048) + log data
    const VALUE_BYTES = 32;
    const RESERVED_HEADER_SLOTS = 7;
    const INDEX_HEADER_BYTES = 32;
    const MAX_MMR_HEIGHT = 64;

    const BLOOM_BITS_PER_ELEMENT_V1 = 10;
    const BLOOM_FILTERS = 4;
    const BLOOM_HEADER_BYTES_V1 = 32;

    const URKLE_FRONTIER_STATE_V1_BYTES = 544;
    const URKLE_LEAF_RECORD_BYTES = 128;
    const URKLE_NODE_RECORD_BYTES = 64;

    const leafCount = 1 << (massifHeight - 1);
    const mBits = BLOOM_BITS_PER_ELEMENT_V1 * leafCount;
    const bitsetBytes = Math.ceil(mBits / 8);
    const bloomRegionBytes =
      BLOOM_HEADER_BYTES_V1 + BLOOM_FILTERS * bitsetBytes;
    const bloomBitsetsBytes = bloomRegionBytes - BLOOM_HEADER_BYTES_V1;

    const leafTableBytes = leafCount * URKLE_LEAF_RECORD_BYTES;
    const nodeStoreBytes = (2 * leafCount - 1) * URKLE_NODE_RECORD_BYTES;
    const indexDataBytes =
      bloomBitsetsBytes +
      URKLE_FRONTIER_STATE_V1_BYTES +
      leafTableBytes +
      nodeStoreBytes;

    const fixedHeaderEnd = VALUE_BYTES + VALUE_BYTES * RESERVED_HEADER_SLOTS; // 256
    const trieHeaderEnd = fixedHeaderEnd + INDEX_HEADER_BYTES; // 288
    const peakStackStart = trieHeaderEnd + indexDataBytes;
    const logStart = peakStackStart + MAX_MMR_HEIGHT * VALUE_BYTES;

    const logEntries = 3; // indices 0..2
    const massifBytes = new Uint8Array(logStart + logEntries * VALUE_BYTES);
    const view = new DataView(massifBytes.buffer);

    // Massif start header fields
    view.setBigUint64(8, 0n, false); // lastID
    view.setUint16(21, 2, false); // version
    view.setUint32(23, 1, false); // commitmentEpoch
    massifBytes[27] = massifHeight; // massifHeight
    view.setUint32(28, 0, false); // massifIndex

    // Log data (node hashes)
    const node0 = new Uint8Array(VALUE_BYTES).fill(0xaa);
    const node1 = new Uint8Array(VALUE_BYTES).fill(0xbb);
    const node2 = new Uint8Array(VALUE_BYTES).fill(0xcc);
    massifBytes.set(node0, logStart + 0 * VALUE_BYTES);
    massifBytes.set(node1, logStart + 1 * VALUE_BYTES);
    massifBytes.set(node2, logStart + 2 * VALUE_BYTES);

    const objectIndex = "0000000000000000";
    const checkpointKey = `v2/merklelog/checkpoints/${massifHeight}/${logId}/${objectIndex}.sth`;
    const massifKey = `v2/merklelog/massifs/${massifHeight}/${logId}/${objectIndex}.log`;

    await proveEnvHasMMRSBucket(testEnv);
    await testEnv.R2_MMRS.put(checkpointKey, checkpointBytes);
    await testEnv.R2_MMRS.put(massifKey, massifBytes);

    // --- Request receipt ---
    const receiptUrl = `http://localhost/logs/${flowBootstrapLogId}/${logId}/${massifHeight}/entries/${entryId}/receipt`;
    const response = await worker.fetch(
      new Request(receiptUrl),
      testEnv,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/scitt.receipt+cose",
    );

    const responseBytes = new Uint8Array(await response.arrayBuffer());

    // FOR-559: the pre-draft media type alias was removed after one release
    // (plan-2609-07 decision L4); every Accept — including the pre-draft
    // value and application/cose, the draft's own Accept (§2.1.4) — gets the
    // draft-registered type (§6.3).
    const legacyAcceptResponse = await worker.fetch(
      new Request(receiptUrl, {
        headers: { Accept: "application/scitt-receipt+cbor" },
      }),
      testEnv,
      {} as ExecutionContext,
    );
    expect(legacyAcceptResponse.status).toBe(200);
    expect(legacyAcceptResponse.headers.get("content-type")).toBe(
      "application/scitt.receipt+cose",
    );
    const legacyAcceptBytes = new Uint8Array(
      await legacyAcceptResponse.arrayBuffer(),
    );
    expect(legacyAcceptBytes).toEqual(responseBytes);

    const coseAcceptResponse = await worker.fetch(
      new Request(receiptUrl, { headers: { Accept: "application/cose" } }),
      testEnv,
      {} as ExecutionContext,
    );
    expect(coseAcceptResponse.status).toBe(200);
    expect(coseAcceptResponse.headers.get("content-type")).toBe(
      "application/scitt.receipt+cose",
    );
    const coseAcceptBytes = new Uint8Array(
      await coseAcceptResponse.arrayBuffer(),
    );
    expect(coseAcceptBytes).toEqual(responseBytes);

    const decoded = decodeCborDeterministic(responseBytes) as any;
    expect(Array.isArray(decoded)).toBe(true);
    expect(decoded).toHaveLength(4);

    const unprotected = decoded[1];
    const proofs = headerGet(unprotected, 396);
    const inclusionProofs = headerGet(proofs, -1);

    expect(Array.isArray(inclusionProofs)).toBe(true);
    expect(inclusionProofs).toHaveLength(1);

    const p0 = inclusionProofs[0];
    // Canonical codec decodes small ints as number (cbor-x returned bigint here).
    expect(headerGet(p0, 1)).toBe(0);

    const path = headerGet(p0, 2);
    expect(Array.isArray(path)).toBe(true);
    expect(path).toHaveLength(1);
    expect(path[0]).toEqual(node1);
  });

  it("resolve-receipt takes the sealed size from the SIGNED header, not the declared proof (ADR-0066 D1 as amended, FOR-568)", async () => {
    // Only `tree-size-2` in the PROTECTED header is signed. The consistency
    // proof under the unprotected header declares a `tree-size-2` too, and a
    // relaying party can set that one without the key. Both fixtures below
    // declare 3; they differ only in what the protected header says.
    const massifHeight = 3;
    const entryId = encodeEntryId({
      idtimestamp: 0x0102030405060708n,
      mmrIndex: 1n,
    });
    const logHashes = [0xaa, 0xbb, 0xcc].map((b) => new Uint8Array(32).fill(b));
    const placeholderPeak = encodePeakReceiptCoseSign1(
      new Uint8Array(),
      new Map(),
      new Uint8Array(),
    );
    await proveEnvHasMMRSBucket(testEnv);

    // Control: signed == declared == 3, so MMR index 1 is covered.
    const agreeingLog = crypto.randomUUID();
    await putMmrsFixture(testEnv.R2_MMRS, {
      logId: agreeingLog,
      massifHeight,
      mmrSize: 3n,
      logHashes,
      peakReceipts: [placeholderPeak],
    });
    const agreeing = await worker.fetch(
      new Request(
        `http://localhost/logs/${flowBootstrapLogId}/${agreeingLog}/${massifHeight}/entries/${entryId}/receipt`,
      ),
      testEnv,
      {} as ExecutionContext,
    );
    expect(agreeing.status).toBe(200);

    // Same declared proof, signed tree-size-2 of 1: the sealed size is 1, so
    // the entry at MMR index 1 is past the end of the sealed log. Reading
    // the declared 3 instead would serve a receipt for it.
    const splitLog = crypto.randomUUID();
    await putMmrsFixture(testEnv.R2_MMRS, {
      logId: splitLog,
      massifHeight,
      mmrSize: 1n,
      declaredTreeSize2: 3n,
      logHashes,
      peakReceipts: [placeholderPeak],
    });
    const split = await worker.fetch(
      new Request(
        `http://localhost/logs/${flowBootstrapLogId}/${splitLog}/${massifHeight}/entries/${entryId}/receipt`,
      ),
      testEnv,
      {} as ExecutionContext,
    );
    expect(split.status).toBe(404);
    const problem = decodeCborAsObject(
      new Uint8Array(await split.arrayBuffer()),
    ) as { title?: string };
    expect(String(problem.title ?? "")).toContain(
      "checkpoint does not cover entry",
    );
  });

  // Review finding O3: `sealedSizeFromCheckpoint` used to wrap the D9
  // protected-header conformance read in a bare `catch` and return `null` —
  // the same value returned for a checkpoint that simply has no consistency
  // proof yet, so a sealer emitting a header canopy rejects produced a
  // silent, misattributed 404. It now lets that throw propagate into this
  // handler's own outer `catch`, which already logs via `console.error`
  // before answering — so the failure is now attributable, while the
  // client-facing response is unchanged (still a generic 404; this endpoint
  // deliberately does not expose internal decode detail to callers).
  it("resolve-receipt logs the specific reason (not silent) for a checkpoint with a non-canonical protected header (ADR-0066 D9, FOR-568 O3)", async () => {
    const massifHeight = 3;
    const entryId = encodeEntryId({
      idtimestamp: 0x0102030405060708n,
      mmrIndex: 0n,
    });
    const logId = crypto.randomUUID();
    await proveEnvHasMMRSBucket(testEnv);

    const placeholderPeak = encodePeakReceiptCoseSign1(
      new Uint8Array(),
      new Map(),
      new Uint8Array(),
    );
    // The sealer's canonical header is `{1: -7, 395: 3, -65933: 8}`
    // (`a3012619018b033a0001018c08`). This vector carries the identical
    // three pairs in REVERSE key order — out of canonical order, which
    // RFC 8949 §4.2 / ADR-0066 D9 reject. Shared with the
    // "reject/keys-reversed" row of the KAT-39 vector,
    // packages/shared/encoding/src/testdata/checkpoint-receipt-kat39.json.
    const malformedProtected = Uint8Array.from(
      Buffer.from("a33a0001018c0819018b030126", "hex"),
    );
    const consistencyProof = encodeCborDeterministic([0n, 8n, [], []]);
    const checkpointUnprotected = new Map<number, unknown>([
      [396, new Map<number, unknown>([[-2, consistencyProof]])],
      [-65931, [placeholderPeak]],
    ]);
    const checkpointBytes = encodeCborDeterministic([
      malformedProtected,
      checkpointUnprotected,
      null,
      new Uint8Array(),
    ]) as Uint8Array;

    const objectIndex = "0000000000000000";
    await testEnv.R2_MMRS.put(
      `v2/merklelog/checkpoints/${massifHeight}/${logId}/${objectIndex}.sth`,
      checkpointBytes,
    );
    // No massif object: resolveReceipt reads and decodes the checkpoint
    // before it looks at the massif, so the malformed header is reached
    // (and throws) first.

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await worker.fetch(
      new Request(
        `http://localhost/logs/${flowBootstrapLogId}/${logId}/${massifHeight}/entries/${entryId}/receipt`,
      ),
      testEnv,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(404);
    expect(errorSpy).toHaveBeenCalled();
    const logged = errorSpy.mock.calls
      .map((call) => call.map((arg) => String(arg)).join(" "))
      .join("\n");
    expect(logged).toMatch(/out of canonical order/);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function headerGet(objOrMap: any, key: number): any {
  if (objOrMap instanceof Map) return objOrMap.get(key);
  if (typeof objOrMap !== "object" || objOrMap === null) return undefined;
  return (objOrMap as any)[key] ?? (objOrMap as any)[String(key)];
}

async function proveEnvHasMMRSBucket(e: Env): Promise<void> {
  if (!("R2_MMRS" in e)) {
    throw new Error(
      "test env missing R2_MMRS binding (run wrangler types / update worker-configuration.d.ts)",
    );
  }
}
