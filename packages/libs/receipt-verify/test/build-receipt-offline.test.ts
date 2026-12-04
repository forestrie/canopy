import { describe, expect, it } from "vitest";
import {
  COSE_LABEL_TREE_SIZE_2,
  COSE_LABEL_VDS,
  VDS_MMR_CONSISTENCY,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import {
  buildReceiptOffline,
  computeAccumulatorPeak,
  parseCheckpoint,
} from "../src/build-receipt-offline.js";
import {
  decodeInclusionReceipt,
  encodeTsLeafData,
} from "../src/inclusion-receipt.js";
import { verifyGrantReceiptOffline } from "../src/verify-grant-receipt-offline.js";
import { grantCommitmentHashFromGrant } from "../src/grant-commitment.js";
import type { Grant } from "@forestrie/encoding";
import {
  buildGenesisCbor,
  generateP256KeyPair,
  grantWithData,
} from "./helpers/grant-receipt-fixture.js";
import {
  leafAt,
  signedInclusionReceipt,
} from "./helpers/inclusion-receipt-fixture.js";
import {
  buildV2CheckpointBytes,
  buildV2MassifBytes,
  positionCommittedInteriorHash,
  signDetachedPeakReceipt,
} from "./helpers/massif-checkpoint-fixture.js";

const LOG_ID = "660e8400-e29b-41d4-a716-446655440001";
const MASSIF_HEIGHT = 3;

type GrantLeaf = {
  grant: Grant;
  mmrIndex: bigint;
  idtimestamp: bigint;
  leafHash: Uint8Array;
};

async function grantLeaf(
  grantData: Uint8Array,
  mmrIndex: bigint,
  idtimestamp: bigint,
): Promise<GrantLeaf> {
  const grant = grantWithData(LOG_ID, grantData);
  const entryDigest = await grantCommitmentHashFromGrant(grant);
  const leafHash = await leafAt(mmrIndex, idtimestamp, entryDigest);
  return { grant, mmrIndex, idtimestamp, leafHash };
}

/** The receipt's one proof, as decoded. */
function proofOf(receiptCbor: Uint8Array) {
  const r = decodeInclusionReceipt(receiptCbor);
  expect(r.proofs).toHaveLength(1);
  expect(r.payload).toBeNull();
  return r.proofs[0]!;
}

/**
 * Fixture MMR (3 leaves, size 4):
 *   nodes: 0=leaf0, 1=leaf1, 2=H(3||n0||n1), 3=leaf2
 *   peaks at size 3: [n2]; peaks at size 4: [n2, n3]
 */
async function buildFixture() {
  const rootKeyPair = await generateP256KeyPair();
  const rootRaw = new Uint8Array(
    (await crypto.subtle.exportKey(
      "raw",
      rootKeyPair.publicKey,
    )) as ArrayBuffer,
  );
  const bootstrapKey = rootRaw.slice(1);
  const genesisCbor = buildGenesisCbor(bootstrapKey, LOG_ID);

  const leaf0 = await grantLeaf(
    new Uint8Array(64).fill(0xaa),
    0n,
    0x0101010101010101n,
  );
  const leaf1 = await grantLeaf(bootstrapKey, 1n, 0x0202020202020202n);
  const leaf2 = await grantLeaf(
    new Uint8Array(64).fill(0xbb),
    3n,
    0x0303030303030303n,
  );

  const n0 = leaf0.leafHash;
  const n1 = leaf1.leafHash;
  const n2 = await positionCommittedInteriorHash(3n, n0, n1);
  const n3 = leaf2.leafHash;

  const massifBytes = buildV2MassifBytes({
    massifHeight: MASSIF_HEIGHT,
    massifIndex: 0,
    logHashes: [n0, n1, n2, n3],
  });

  return {
    rootKeyPair,
    genesisCbor,
    leaf0,
    leaf1,
    leaf2,
    n0,
    n1,
    n2,
    n3,
    massifBytes,
  };
}

describe("buildReceiptOffline", () => {
  it("self-creates a receipt that passes offline verification (single peak)", async () => {
    const fx = await buildFixture();
    const checkpointBytes = buildV2CheckpointBytes({
      mmrSize: 3n,
      peakReceipts: [await signDetachedPeakReceipt(fx.rootKeyPair, fx.n2)],
    });

    const receiptCbor = buildReceiptOffline({
      massifBytes: fx.massifBytes,
      checkpointBytes,
      mmrIndex: 1n,
      idtimestamp: fx.leaf1.idtimestamp,
    });

    expect(proofOf(receiptCbor)).toEqual({
      mmrIndex: 1n,
      path: [fx.n0],
      tsLeafData: encodeTsLeafData(fx.leaf1.idtimestamp),
    });

    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor,
      grant: fx.leaf1.grant,
    });
    expect(result).toMatchObject({ ok: true, stage: "binding" });
  });

  it("selects the correct pre-signed peak receipt in a multi-peak accumulator", async () => {
    const fx = await buildFixture();
    const checkpointBytes = buildV2CheckpointBytes({
      mmrSize: 4n,
      peakReceipts: [
        await signDetachedPeakReceipt(fx.rootKeyPair, fx.n2),
        await signDetachedPeakReceipt(fx.rootKeyPair, fx.n3),
      ],
    });

    // leaf2 (mmrIndex 3) is its own peak: empty path, slot 1.
    const receipt3 = buildReceiptOffline({
      massifBytes: fx.massifBytes,
      checkpointBytes,
      mmrIndex: 3n,
      idtimestamp: fx.leaf2.idtimestamp,
    });
    expect(proofOf(receipt3).path).toEqual([]);
    const result3 = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: receipt3,
      grant: fx.leaf2.grant,
    });
    expect(result3).toMatchObject({ ok: true, stage: "binding" });

    // leaf0 commits to the first peak: path [n1], slot 0.
    const receipt0 = buildReceiptOffline({
      massifBytes: fx.massifBytes,
      checkpointBytes,
      mmrIndex: 0n,
      idtimestamp: fx.leaf0.idtimestamp,
    });
    expect(proofOf(receipt0).path).toEqual([fx.n1]);
    const result0 = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: receipt0,
      grant: fx.leaf0.grant,
    });
    expect(result0).toMatchObject({ ok: true, stage: "binding" });
  });

  it("verify-equivalence: derived and API-shaped receipts for the same leaf verify identically", async () => {
    // FOR-334 AC (plan-2607-15 §2): a self-derived receipt and an
    // API-issued receipt for the same leaf both pass
    // verifyGrantReceiptOffline with identical results. Deliberately NOT a
    // byte comparison — encoder variation is known-benign (FOR-370).
    const fx = await buildFixture();
    const checkpointBytes = buildV2CheckpointBytes({
      mmrSize: 3n,
      peakReceipts: [await signDetachedPeakReceipt(fx.rootKeyPair, fx.n2)],
    });

    const derived = buildReceiptOffline({
      massifBytes: fx.massifBytes,
      checkpointBytes,
      mmrIndex: 1n,
      idtimestamp: fx.leaf1.idtimestamp,
    });
    // API shape: the pre-signed peak receipt with the proof already spliced
    // at header 396, as canopy-api resolve-receipt emits it.
    const apiShaped = await signedInclusionReceipt({
      signer: fx.rootKeyPair.privateKey,
      peak: fx.n2,
      mmrIndex: 1n,
      path: [fx.n0],
      idtimestamp: fx.leaf1.idtimestamp,
    });

    const verifyInput = (receiptCbor: Uint8Array) => ({
      genesisCbor: fx.genesisCbor,
      receiptCbor,
      grant: fx.leaf1.grant,
    });
    const derivedResult = await verifyGrantReceiptOffline(verifyInput(derived));
    const apiResult = await verifyGrantReceiptOffline(verifyInput(apiShaped));
    expect(derivedResult).toMatchObject({ ok: true, stage: "binding" });
    expect(apiResult).toEqual(derivedResult);

    // Structural equivalence of the computed field (header 396 content).
    expect(proofOf(derived)).toEqual(proofOf(apiShaped));
  });

  it("rejects a receipt built from tampered massif content", async () => {
    const fx = await buildFixture();
    const checkpointBytes = buildV2CheckpointBytes({
      mmrSize: 3n,
      peakReceipts: [await signDetachedPeakReceipt(fx.rootKeyPair, fx.n2)],
    });

    const tampered = fx.massifBytes.slice();
    // Flip a bit in the sibling node (n0) log data — last 4 fields are nodes.
    tampered[tampered.length - 4 * 32] ^= 0x01;

    const receiptCbor = buildReceiptOffline({
      massifBytes: tampered,
      checkpointBytes,
      mmrIndex: 1n,
      idtimestamp: fx.leaf1.idtimestamp,
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor,
      grant: fx.leaf1.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
  });

  it("throws when the checkpoint does not cover the entry", async () => {
    const fx = await buildFixture();
    const checkpointBytes = buildV2CheckpointBytes({
      mmrSize: 3n,
      peakReceipts: [await signDetachedPeakReceipt(fx.rootKeyPair, fx.n2)],
    });
    expect(() =>
      buildReceiptOffline({
        massifBytes: fx.massifBytes,
        checkpointBytes,
        mmrIndex: 3n,
        idtimestamp: fx.leaf2.idtimestamp,
      }),
    ).toThrow(/does not cover entry/);
  });

  it("throws when the checkpoint has no peak receipts", async () => {
    const fx = await buildFixture();
    const consistencyProof = encodeCborDeterministic([0n, 3n, [], []]);
    // A well-formed protected header (D9-conformant, carrying the signed
    // tree-size-2) — this fixture isolates the missing-peak-receipts case,
    // so the header itself must not be the thing that trips first.
    const wellFormedProtected = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [COSE_LABEL_VDS, VDS_MMR_CONSISTENCY],
        [COSE_LABEL_TREE_SIZE_2, 3n],
      ]),
    );
    const noReceipts = encodeCborDeterministic([
      wellFormedProtected,
      new Map<number, unknown>([
        [396, new Map<number, unknown>([[-2, consistencyProof]])],
      ]),
      null,
      new Uint8Array(),
    ]);
    expect(() =>
      buildReceiptOffline({
        massifBytes: fx.massifBytes,
        checkpointBytes: new Uint8Array(noReceipts),
        mmrIndex: 1n,
        idtimestamp: fx.leaf1.idtimestamp,
      }),
    ).toThrow(/peak receipts/);
  });

  it("throws when the peak receipt slot is absent", async () => {
    const fx = await buildFixture();
    const checkpointBytes = buildV2CheckpointBytes({
      mmrSize: 3n,
      peakReceipts: [],
    });
    expect(() =>
      buildReceiptOffline({
        massifBytes: fx.massifBytes,
        checkpointBytes,
        mmrIndex: 1n,
        idtimestamp: fx.leaf1.idtimestamp,
      }),
    ).toThrow(/peak receipt slot/);
  });
});

describe("computeAccumulatorPeak (chain-anchored)", () => {
  it("matches the accumulator the contract would store at size 4", async () => {
    const fx = await buildFixture();
    const accumulator = [fx.n2, fx.n3];

    const p0 = await computeAccumulatorPeak({
      massifBytes: fx.massifBytes,
      mmrIndex: 0n,
      mmrSize: 4n,
    });
    expect(p0.peakIndex).toBe(0);
    expect(p0.peak).toEqual(accumulator[0]);

    const p3 = await computeAccumulatorPeak({
      massifBytes: fx.massifBytes,
      mmrIndex: 3n,
      mmrSize: 4n,
    });
    expect(p3.peakIndex).toBe(1);
    expect(p3.peak).toEqual(accumulator[1]);
  });

  it("supports an on-chain size lagging the local massif head", async () => {
    const fx = await buildFixture();
    const p1 = await computeAccumulatorPeak({
      massifBytes: fx.massifBytes,
      mmrIndex: 1n,
      mmrSize: 3n,
    });
    expect(p1.peakIndex).toBe(0);
    expect(p1.peak).toEqual(fx.n2);
  });

  it("detects tampered local content against the accumulator", async () => {
    const fx = await buildFixture();
    const tampered = fx.massifBytes.slice();
    tampered[tampered.length - 4 * 32] ^= 0x01;
    const p1 = await computeAccumulatorPeak({
      massifBytes: tampered,
      mmrIndex: 1n,
      mmrSize: 3n,
    });
    expect(p1.peak).not.toEqual(fx.n2);
  });

  it("throws when the entry is not yet anchored", async () => {
    const fx = await buildFixture();
    await expect(
      computeAccumulatorPeak({
        massifBytes: fx.massifBytes,
        mmrIndex: 3n,
        mmrSize: 3n,
      }),
    ).rejects.toThrow(/not covered by tree size/);
  });

  it("throws when local content does not reach the attested size", async () => {
    const fx = await buildFixture();
    await expect(
      computeAccumulatorPeak({
        massifBytes: fx.massifBytes,
        mmrIndex: 0n,
        // complete (8 leaves), and beyond the fixture's massif
        mmrSize: 15n,
      }),
    ).rejects.toThrow(/does not cover the requested tree size/);
  });
});

// Review finding O3: a D9 protected-header conformance failure used to be
// caught and folded into the same `null` `parseCheckpoint().mmrSize` gives an
// otherwise-unremarkable checkpoint with no consistency proof at all — a
// sealer-side defect made indistinguishable from the routine "not sealed
// yet" case. These two cases must stay distinguishable: absent stays `null`,
// malformed now throws.
describe("parseCheckpoint — absent vs. malformed sealed size (review finding O3)", () => {
  function wellFormedProtected(treeSize2: bigint): Uint8Array {
    return encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [COSE_LABEL_VDS, VDS_MMR_CONSISTENCY],
        [COSE_LABEL_TREE_SIZE_2, treeSize2],
      ]),
    ) as Uint8Array;
  }

  function checkpointBytes(
    protectedHeader: Uint8Array,
    unprotected: Map<number, unknown>,
  ): Uint8Array {
    return encodeCborDeterministic([
      protectedHeader,
      unprotected,
      null,
      new Uint8Array(),
    ]) as Uint8Array;
  }

  it("mmrSize is null when the checkpoint carries no consistency proof (absent)", () => {
    const bytes = checkpointBytes(
      wellFormedProtected(8n),
      new Map<number, unknown>(),
    );
    expect(parseCheckpoint(bytes).mmrSize).toBeNull();
  });

  it("mmrSize is null when the protected header is well-formed but carries no signed tree-size-2 (absent)", () => {
    const noTreeSize2 = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [COSE_LABEL_VDS, VDS_MMR_CONSISTENCY],
      ]),
    ) as Uint8Array;
    const consistencyProof = encodeCborDeterministic([0n, 8n, [], []]);
    const bytes = checkpointBytes(
      noTreeSize2,
      new Map<number, unknown>([
        [396, new Map<number, unknown>([[-2, consistencyProof]])],
      ]),
    );
    expect(parseCheckpoint(bytes).mmrSize).toBeNull();
  });

  it("throws — does not silently return null — when the protected header is not deterministically encoded (ADR-0066 D9)", () => {
    // The sealer's canonical header is `{1: -7, 395: 3, -65933: 8}`
    // (`a3012619018b033a0001018c08`). This vector carries the identical
    // three pairs in REVERSE key order — `{-65933: 8, 395: 3, 1: -7}`
    // (`a33a0001018c0819018b030126`) — which RFC 8949 §4.2 / ADR-0066 D9
    // reject as out of canonical order. Shared with the "reject/keys-reversed"
    // row of the KAT-39 vector,
    // packages/shared/encoding/src/testdata/checkpoint-receipt-kat39.json.
    const malformedProtected = Uint8Array.from(
      Buffer.from("a33a0001018c0819018b030126", "hex"),
    );
    const consistencyProof = encodeCborDeterministic([0n, 8n, [], []]);
    const bytes = checkpointBytes(
      malformedProtected,
      new Map<number, unknown>([
        [396, new Map<number, unknown>([[-2, consistencyProof]])],
      ]),
    );
    expect(() => parseCheckpoint(bytes)).toThrow(/out of canonical order/);
  });

  it("throws — does not silently return null — when the consistency proof itself is structurally malformed", () => {
    // A proof bstr that decodes but is not the required
    // [tree-size-1, tree-size-2, paths, right-peaks] shape.
    const malformedProof = encodeCborDeterministic([0n, 8n]);
    const bytes = checkpointBytes(
      wellFormedProtected(8n),
      new Map<number, unknown>([
        [396, new Map<number, unknown>([[-2, malformedProof]])],
      ]),
    );
    expect(() => parseCheckpoint(bytes)).toThrow(
      /tree-size-1, tree-size-2, paths, right-peaks/,
    );
  });
});
