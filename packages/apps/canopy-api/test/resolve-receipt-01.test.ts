/**
 * The receipt route mints a -01 receipt of inclusion (protocol ADR-0072 D9,
 * D10) the way go-merklelog's NewReceipt does: the checkpoint's pre-signed
 * peak receipt for the peak the entry's leaf reaches, its proof replaced by
 * `[index, path, ts-leaf-data]`. The ts-leaf-data comes from the idtimestamp
 * in the massif's leaf table, never from the entry id the client sent, and
 * an entry id naming an interior node is refused.
 *
 * The log is a real two-leaf -01 log (helpers/mmrs-r2-fixture.ts) whose
 * peak is signed by a test sealer, so each receipt served is checked by
 * receipt-verify the way a relying party checks it.
 */

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { encodeCborDeterministic } from "@forestrie/encoding";
import {
  checkInclusionReceipt,
  decodeInclusionReceipt,
  encodeTsLeafData,
  verifyReceiptSignature,
} from "@forestrie/receipt-verify";
import worker from "../src/index";
import type { Env } from "../src/index";
import type { Grant } from "../src/grant/grant.js";
import { grantCommitmentHashFromGrant } from "../src/grant/grant-commitment.js";
import { decodeTransparentStatement } from "../src/grant/transparent-statement.js";
import { uuidToBytes } from "../src/grant/uuid-bytes.js";
import { grantAuthorize } from "../src/scrapi/auth-grant.js";
import { encodeEntryId } from "../src/scrapi/entry-id";
import { buildReceiptForEntry } from "../src/scrapi/resolve-receipt.js";
import { encodeCustodianProfileForestrieGrant } from "./helpers/custodian-transparent-grant.js";
import {
  RECEIPT_PROTECTED_HEADER,
  inclusionReceipt,
  signLowS,
} from "./helpers/grant-receipt-01.js";
import { encodeInclusionReceipt } from "@forestrie/receipt-verify";
import { exportXy, generateP256 } from "./helpers/endorsed-statement.js";
import {
  seedGenesisChainIdentity,
  validGenesisV2Es256CborMap,
} from "./helpers/genesis-v2-body.js";
import {
  leafValue01,
  placeholderPeakReceipt,
  putMmrsFixture,
  twoLeafLog01,
} from "./helpers/mmrs-r2-fixture.js";
import { mintTestOnboardToken } from "./helpers/onboard-token.js";

const testEnv = env as unknown as Env & { R2_MMRS: R2Bucket };
const MASSIF_HEIGHT = 3;
const T0 = 0x0101010101010101n;
const T1 = 0x0202020202020202n;
const DELEGATION_CERT = new Uint8Array([0xa0]);

let bootstrapLogId = "";
let sealer: CryptoKeyPair;
let owner: CryptoKeyPair;
/** The grant whose entry is leaf 1 of every log here. */
let grant: Grant;
let d0: Uint8Array;
let d1: Uint8Array;

beforeAll(async () => {
  sealer = await generateP256();
  owner = await generateP256();
  const ownerXy = await exportXy(owner.publicKey);
  bootstrapLogId = crypto.randomUUID();
  const { token } = await mintTestOnboardToken(testEnv, "receipt-01");
  const genesis = validGenesisV2Es256CborMap({ bootstrapKey: ownerXy });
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

  const ownerLog = uuidToBytes("660e8400-e29b-41d4-a716-446655440001");
  grant = {
    logId: uuidToBytes(crypto.randomUUID()),
    ownerLogId: ownerLog,
    grant: new Uint8Array(8),
    maxHeight: 0,
    minGrowth: 0,
    grantData: ownerXy,
  };
  d0 = new Uint8Array(32).fill(0x0d);
  d1 = await grantCommitmentHashFromGrant(grant);
});

/** A fresh sealed log holding d0 then the grant, with a delegation cert. */
async function sealedLog(
  opts: { leafIdtimestamps?: bigint[] } = {},
): Promise<string> {
  const logId = crypto.randomUUID();
  const log = await twoLeafLog01(sealer.privateKey, [
    { idtimestamp: T0, entryDigest: d0 },
    { idtimestamp: T1, entryDigest: d1 },
  ]);
  await putMmrsFixture(testEnv.R2_MMRS, {
    logId,
    massifHeight: MASSIF_HEIGHT,
    mmrSize: log.mmrSize,
    logHashes: log.logHashes,
    leafIdtimestamps:
      "leafIdtimestamps" in opts ? opts.leafIdtimestamps : log.leafIdtimestamps,
    peakReceipts: log.peakReceipts,
    delegationCert: DELEGATION_CERT,
  });
  return logId;
}

async function getReceipt(
  logId: string,
  entry: { idtimestamp: bigint; mmrIndex: bigint },
): Promise<Response> {
  return worker.fetch(
    new Request(
      `http://localhost/logs/${bootstrapLogId}/${logId}/${MASSIF_HEIGHT}/entries/${encodeEntryId(entry)}/receipt`,
    ),
    testEnv,
    {} as ExecutionContext,
  );
}

async function verifies(receipt: Uint8Array, entryDigest: Uint8Array) {
  const checked = await checkInclusionReceipt(receipt, entryDigest);
  return {
    signature: await verifyReceiptSignature(
      checked.receipt,
      checked.inclusion.peak,
      [sealer.publicKey],
    ),
    idtimestamp: checked.inclusion.idtimestamp,
  };
}

describe("resolve-receipt: -01 receipts of inclusion (ADR-0072 D9, D10)", () => {
  it("mints an array-form receipt from the checkpoint's peak receipt", async () => {
    const logId = await sealedLog();
    const res = await getReceipt(logId, { idtimestamp: T1, mmrIndex: 1n });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/scitt.receipt+cose",
    );
    const receipt = new Uint8Array(await res.arrayBuffer());

    const decoded = decodeInclusionReceipt(receipt);
    expect(decoded.payload).toBeNull();
    expect(decoded.proofs).toEqual([
      {
        mmrIndex: 1n,
        path: [expect.any(Uint8Array)],
        tsLeafData: encodeTsLeafData(T1),
      },
    ]);
    expect(decoded.extras.get(1000)).toEqual(DELEGATION_CERT);
    expect(await verifies(receipt, d1)).toEqual({
      signature: true,
      idtimestamp: T1,
    });
  });

  it("mints leaf 0's receipt under the same peak", async () => {
    const logId = await sealedLog();
    const res = await getReceipt(logId, { idtimestamp: T0, mmrIndex: 0n });
    expect(res.status).toBe(200);
    expect(await verifies(new Uint8Array(await res.arrayBuffer()), d0)).toEqual(
      { signature: true, idtimestamp: T0 },
    );
  });

  it("reads ts-leaf-data from the leaf table, not the entry id", async () => {
    const logId = await sealedLog();
    const res = await getReceipt(logId, {
      idtimestamp: 0x0badbadbadbadbadn,
      mmrIndex: 1n,
    });
    expect(res.status).toBe(200);
    const receipt = new Uint8Array(await res.arrayBuffer());
    expect(decodeInclusionReceipt(receipt).proofs[0]!.tsLeafData).toEqual(
      encodeTsLeafData(T1),
    );
    expect(await verifies(receipt, d1)).toEqual({
      signature: true,
      idtimestamp: T1,
    });
  });

  it("reads the leaf table record at the in-massif ordinal in a later massif", async () => {
    // Massif height 3 holds 4 leaves and 7 nodes, so massif 1 starts at
    // MMR index 7: its leaves 7 and 8 are leaf indices 4 and 5, whose
    // records sit at leaf-table ordinals 0 and 1 of massif 1's blob.
    const logId = crypto.randomUUID();
    const leaf7 = await leafValue01(7n, T0, d0);
    const leaf8 = await leafValue01(8n, T1, d1);
    const { peak } = await inclusionReceipt({
      signer: sealer.privateKey,
      entryDigest: d1,
      idtimestamp: T1,
      mmrIndex: 8n,
      path: [leaf7],
    });
    const peakReceipt = encodeInclusionReceipt({
      protectedHeader: RECEIPT_PROTECTED_HEADER,
      extras: new Map(),
      proofs: [{ mmrIndex: 9n, path: [], tsLeafData: null }],
      signature: await signLowS(
        sealer.privateKey,
        RECEIPT_PROTECTED_HEADER,
        peak,
      ),
    });
    await putMmrsFixture(testEnv.R2_MMRS, {
      logId,
      massifHeight: MASSIF_HEIGHT,
      massifIndex: 1n,
      mmrSize: 10n,
      logHashes: [leaf7, leaf8, peak],
      leafIdtimestamps: [T0, T1],
      // Peaks of a 10-node MMR: node 6, then node 9.
      peakReceipts: [placeholderPeakReceipt(), peakReceipt],
      delegationCert: DELEGATION_CERT,
    });
    const res = await getReceipt(logId, { idtimestamp: T1, mmrIndex: 8n });
    expect(res.status).toBe(200);
    const receipt = new Uint8Array(await res.arrayBuffer());
    expect(decodeInclusionReceipt(receipt).proofs[0]!.tsLeafData).toEqual(
      encodeTsLeafData(T1),
    );
    expect(await verifies(receipt, d1)).toEqual({
      signature: true,
      idtimestamp: T1,
    });
  });

  it("refuses an entry id naming an interior node", async () => {
    const logId = await sealedLog();
    const res = await getReceipt(logId, { idtimestamp: T1, mmrIndex: 2n });
    expect(res.status).toBe(400);
  });

  it("answers 404 when the leaf table holds no record for the leaf", async () => {
    const logId = await sealedLog({ leafIdtimestamps: [] });
    const res = await getReceipt(logId, { idtimestamp: T1, mmrIndex: 1n });
    expect(res.status).toBe(404);
  });

  it("builds a grant receipt from R2 that authorizes the grant", async () => {
    const logId = await sealedLog();
    const built = await buildReceiptForEntry(
      logId,
      MASSIF_HEIGHT,
      1n,
      testEnv.R2_MMRS,
    );
    expect("receipt" in built).toBe(true);
    const receipt = (built as { receipt: Uint8Array }).receipt;
    const completed = await decodeTransparentStatement(
      await encodeCustodianProfileForestrieGrant(
        grant,
        owner.privateKey,
        new Uint8Array(16).fill(0x16),
        receipt,
      ),
    );
    expect(
      await grantAuthorize(completed, {
        enforceInclusion: true,
        resolveReceiptAuthority: async () => [sealer.publicKey],
      }),
    ).toBeNull();
  });
});
