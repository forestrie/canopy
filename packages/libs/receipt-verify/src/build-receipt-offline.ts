/**
 * Self-created SCITT receipts from local artifacts.
 *
 * Mirrors canopy-api resolve-receipt receipt assembly, but over local massif
 * (`.log`) and checkpoint (`.sth`) bytes instead of R2 objects. The peak
 * receipt's signature covers only the peak, so the inclusion proof is free
 * to rebuild client-side: read massif nodes, build the leaf→peak path, and
 * give the checkpoint's pre-signed peak receipt the leaf's proof
 * `[index, path, ts-leaf-data]` at header 396 (protocol ADR-0072 D1, D9,
 * D10). The result is verify-equivalent with an API-issued receipt (FOR-334
 * AC: both pass verifyGrantReceiptOffline identically).
 *
 * `computeAccumulatorPeak` supports the chain-anchored variant: build the path
 * at an externally attested tree size (e.g. Univocity `logState` on Base
 * Sepolia) and compare the computed peak with the published accumulator.
 */

import {
  COSE_LABEL_PEAK_RECEIPTS,
  decodeCborDeterministic,
  readProtectedTreeSize2,
} from "@forestrie/encoding";
import {
  includedRootChecked,
  inclusionProof,
  massifIndexFromMMRIndex,
  openMassifNodeStore,
  peakIndexForLeafProof,
  type MassifNodeStore,
} from "@forestrie/merklelog";
import {
  requireCoseSign1,
  toHeaderMap,
  unwrapCoseSign1Tag,
  type CoseSign1,
} from "./cose-sign1.js";
import {
  decodeInclusionReceipt,
  encodeInclusionReceipt,
  encodeTsLeafData,
} from "./inclusion-receipt.js";
import { decodeConsistencyProofsFromUnprotected } from "./decode-checkpoint-consistency-proof.js";
import { SubtleHasher } from "./subtle-hasher.js";

/** Not in scope for the shared cose-labels module (FOR-568 §4.1). */
const DELEGATION_CERT_LABEL = 1000;

/**
 * Re-exported for compatibility. The MMR proof math and massif node store now
 * live in `@forestrie/merklelog` (plan-2607-15 §4, phase 2); receipt-verify
 * keeps only the COSE-shaped layer below.
 */
export { openMassifNodeStore };
export type { MassifNodeStore };

export type ParsedCheckpoint = {
  coseSign1: CoseSign1;
  unprotected: Map<number, unknown>;
  /** Pre-signed peak receipts (label -65931), or null when absent. */
  peakReceipts: unknown[] | null;
  /**
   * Sealed tree size: the SIGNED `tree-size-2` from the checkpoint's
   * PROTECTED header (ADR-0066 D1 as amended, label -65933), not the
   * unprotected consistency proof's declared value. `null` ONLY when the
   * checkpoint is genuinely unsealed — no embedded consistency proof, or a
   * well-formed protected header with no signed tree-size-2 label — and
   * callers must treat that the same as a checkpoint with no proof at all.
   * A structurally malformed consistency proof, or a protected header that
   * is not deterministically encoded (ADR-0066 D9), is a DIFFERENT
   * condition — {@link parseCheckpoint} throws for those rather than
   * folding them into this `null` (review finding O3).
   */
  mmrSize: bigint | null;
  delegationCert: Uint8Array | null;
};

/** Parse a format-v3 checkpoint (`.sth`) COSE Sign1. */
export function parseCheckpoint(checkpointBytes: Uint8Array): ParsedCheckpoint {
  const decoded = decodeCborDeterministic(checkpointBytes);
  const coseSign1 = requireCoseSign1(unwrapCoseSign1Tag(decoded));
  const unprotected = toHeaderMap(coseSign1[1]);

  const peakReceiptsRaw = unprotected.get(COSE_LABEL_PEAK_RECEIPTS);
  const peakReceipts = Array.isArray(peakReceiptsRaw) ? peakReceiptsRaw : null;

  const delegationCertRaw = unprotected.get(DELEGATION_CERT_LABEL);
  const delegationCert =
    delegationCertRaw instanceof Uint8Array && delegationCertRaw.length > 0
      ? delegationCertRaw
      : null;

  return {
    coseSign1,
    unprotected,
    peakReceipts,
    mmrSize: sealedSizeFromCheckpoint(coseSign1, unprotected),
    delegationCert,
  };
}

export type BuildReceiptOfflineInput = {
  massifBytes: Uint8Array;
  checkpointBytes: Uint8Array;
  mmrIndex: bigint;
  /**
   * The entry's idtimestamp, the first half of its entry id: the receipt
   * carries it as the leaf's ts-leaf-data (ADR-0072 D1).
   */
  idtimestamp: bigint;
};

/**
 * Assemble a receipt for the entry at `mmrIndex` from a local massif blob and
 * its checkpoint. Pure over bytes; no network, no signing key — the signature
 * is the checkpoint's pre-signed peak receipt. Throws with a specific reason
 * on any failure.
 */
export function buildReceiptOffline(
  input: BuildReceiptOfflineInput,
): Uint8Array {
  const { mmrIndex } = input;
  if (mmrIndex < 0n) {
    throw new Error("mmrIndex must be non-negative");
  }

  const checkpoint = parseCheckpoint(input.checkpointBytes);
  if (!checkpoint.peakReceipts) {
    throw new Error(
      "checkpoint carries no pre-signed peak receipts (label -65931)",
    );
  }
  if (checkpoint.mmrSize === null || checkpoint.mmrSize <= 0n) {
    throw new Error(
      "checkpoint carries no consistency proof (cannot determine sealed size)",
    );
  }
  const mmrSize = checkpoint.mmrSize;
  const mmrLastIndex = mmrSize - 1n;
  if (mmrIndex > mmrLastIndex) {
    throw new Error(
      `checkpoint does not cover entry: mmrIndex ${mmrIndex.toString(10)} ` +
        `>= sealed size ${mmrSize.toString(10)}`,
    );
  }

  const store = openMassifNodeStore(input.massifBytes);
  const expectedMassifIndex = massifIndexFromMMRIndex(
    store.massifHeight,
    mmrIndex,
  );
  if (expectedMassifIndex !== store.massifIndex) {
    throw new Error(
      `entry at mmrIndex ${mmrIndex.toString(10)} lives in massif ` +
        `${expectedMassifIndex.toString(10)}, but this blob is massif ` +
        `${store.massifIndex.toString(10)}`,
    );
  }

  const proof = inclusionProof(store.get, mmrLastIndex, mmrIndex);
  return assembleReceiptFromProof(
    checkpoint,
    mmrIndex,
    proof,
    encodeTsLeafData(input.idtimestamp),
  );
}

/**
 * Assemble a receipt from a checkpoint's pre-signed peak receipt and a
 * caller-supplied inclusion `proof` for `mmrIndex`: pick the peak receipt the
 * proof roots to, give it the one proof `[mmrIndex, proof, tsLeafData]` at
 * header 396 in place of any it carries, and copy the label-1000
 * delegation cert. The signature covers only the peak, so the 396 header is
 * free to carry the path — this is why a path from ANY source (massif tiles
 * here; a tile-free consistency-proof extension in `freshenReceipt`) yields
 * a `verify --genesis`-equivalent native receipt.
 *
 * @param tsLeafData - the leaf's ts-leaf-data (D1); `null` only for an
 *   interior node
 */
export function assembleReceiptFromProof(
  checkpoint: ParsedCheckpoint,
  mmrIndex: bigint,
  proof: Uint8Array[],
  tsLeafData: Uint8Array | null,
): Uint8Array {
  if (checkpoint.mmrSize === null || checkpoint.mmrSize <= 0n) {
    throw new Error("checkpoint carries no sealed size");
  }
  if (!checkpoint.peakReceipts) {
    throw new Error(
      "checkpoint carries no pre-signed peak receipts (label -65931)",
    );
  }
  const peakIdx = peakIndexForLeafProof(checkpoint.mmrSize, proof.length);
  const receiptBytes = checkpoint.peakReceipts[peakIdx];
  if (!(receiptBytes instanceof Uint8Array)) {
    throw new Error(
      `checkpoint peak receipt slot ${peakIdx} is missing or not bstr`,
    );
  }

  const peakReceipt = decodeInclusionReceipt(receiptBytes);
  const extras = new Map(peakReceipt.extras);
  if (checkpoint.delegationCert) {
    extras.set(DELEGATION_CERT_LABEL, checkpoint.delegationCert);
  }
  // Peak receipts are signed over a detached peak; the receipt stays
  // detached, so verify derives the peak from the inclusion proof (D10.2).
  return encodeInclusionReceipt({
    protectedHeader: peakReceipt.protectedHeader,
    extras,
    proofs: [{ mmrIndex, path: proof, tsLeafData }],
    signature: peakReceipt.signature,
  });
}

export type ComputedAccumulatorPeak = {
  /** Root computed from the massif's leaf value and rebuilt path. */
  peak: Uint8Array;
  /** Position of that peak in the accumulator, left to right. */
  peakIndex: number;
  proof: Uint8Array[];
  leafValue: Uint8Array;
};

/**
 * Chain-anchored variant: rebuild the inclusion path for `mmrIndex` at an
 * externally attested tree size and compute the accumulator peak it commits
 * to. Compare `peak` with `accumulator[peakIndex]` published by the Univocity
 * contract (`logState`). Requires the local massif to hold nodes up to
 * `mmrSize`.
 */
export async function computeAccumulatorPeak(opts: {
  massifBytes: Uint8Array;
  mmrIndex: bigint;
  mmrSize: bigint;
}): Promise<ComputedAccumulatorPeak> {
  const { mmrIndex, mmrSize } = opts;
  if (mmrSize <= 0n || mmrIndex >= mmrSize) {
    throw new Error(
      `mmrIndex ${mmrIndex.toString(10)} is not covered by tree size ` +
        `${mmrSize.toString(10)} (entry not anchored yet?)`,
    );
  }
  const store = openMassifNodeStore(opts.massifBytes);
  const leafValue = store.get(mmrIndex);
  const path = inclusionProof(store.get, mmrSize - 1n, mmrIndex);
  const peak = await includedRootChecked(
    new SubtleHasher(),
    mmrIndex,
    leafValue,
    path,
  );
  return {
    peak,
    peakIndex: peakIndexForLeafProof(mmrSize, path.length),
    proof: path,
    leafValue,
  };
}

// --- helpers ---

/**
 * Sealed mmr size from a format-v3 checkpoint: the SIGNED `tree-size-2`
 * (ADR-0066 D1 as amended, label -65933) from the PROTECTED header — not the
 * unprotected consistency proof's declared value, which a checkpoint without
 * a signing key could freely restate (ADR-0066's "keyless first checkpoint"
 * case). At least one consistency proof must still be present (an unsigned
 * checkpoint with no proof is not sealed at all) — one or more, since a
 * checkpoint may relay a chain of sealed steps under one signature
 * (ADR-0066 D2). Their declared sizes are not otherwise used here;
 * {@link checkpointConsistencyProof} in `checkpoint-chain.ts` is the
 * validating decode that requires the signed size and the last relayed
 * proof's to agree.
 *
 * Lenient only for an ABSENT proof or an absent signed tree-size-2: both
 * yield `null`, so a caller of {@link parseCheckpoint} sees the same "not
 * verifiable" outcome for either. A proof or protected header that IS
 * present but malformed is a different condition and is not swallowed here
 * — {@link decodeConsistencyProofsFromUnprotected} throws for a structurally
 * malformed proof (including an empty consistency-proofs array), and
 * {@link readProtectedTreeSize2} throws for a protected header that is not
 * deterministically encoded (ADR-0066 D9); both propagate rather than
 * folding into `null` (review finding O3: a D9 conformance failure is a
 * sealer-side defect worth attributing, not the ordinary "no proof yet"
 * case).
 */
function sealedSizeFromCheckpoint(
  coseSign1: CoseSign1,
  unprotected: Map<number, unknown>,
): bigint | null {
  const declared = decodeConsistencyProofsFromUnprotected(unprotected);
  if (declared === null) return null;
  return readProtectedTreeSize2(coseSign1[0]);
}
