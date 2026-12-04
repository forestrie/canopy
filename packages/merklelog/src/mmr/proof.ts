/**
 * MMR proof building (pure, store-agnostic).
 *
 * Ports the proof-side arithmetic from go-merklelog `mmr/proof.go` and
 * `mmr/peaks.go`. These were previously inline-duplicated in
 * canopy-api `resolve-receipt.ts` and receipt-verify `build-receipt-offline.ts`;
 * this is the single hoisted home (plan-2607-15 §4, phase 2).
 *
 * All arithmetic is BigInt and free of node builtins so the package stays
 * browser-safe (ADR-0048). Function names mirror the go-merklelog originals.
 */
import { IncompleteTreeSize } from "./errors.js";

/** Reads the 32-byte node at MMR index `i` from some backing store. */
export type NodeGetter = (i: bigint) => Uint8Array;

/** Number of bits needed to represent `num` (0 for 0). */
export function bitLength(num: bigint): number {
  if (num <= 0n) return 0;
  return num.toString(2).length;
}

/** True when `num > 0` and its binary form is all ones. */
function allOnes(num: bigint): boolean {
  return num > 0n && (num & (num + 1n)) === 0n;
}

/**
 * Jump left to the leftmost node at the same height.
 * (go-merklelog `mmr/indexheight.go` JumpLeftPerfect)
 */
function jumpLeftPerfect(pos: bigint): bigint {
  const bl = bitLength(pos);
  if (bl === 0) return pos;
  const msb = 1n << BigInt(bl - 1);
  return pos - (msb - 1n);
}

/**
 * Height of a 1-based position.
 * (go-merklelog `mmr/indexheight.go` PosHeight)
 */
function posHeight(pos: bigint): number {
  // Positions are 1-based; `pos <= 0` is out of domain and would spin forever
  // (`jumpLeftPerfect(0) === 0`, `allOnes(0) === false`). Reject in bounded
  // time so a malformed size fed to any caller (peakMMRIndexes, indexHeight,
  // inclusionProof, …) fails loudly instead of hanging the verifier (FOR-414).
  if (pos <= 0n) {
    throw new Error(`posHeight: position must be >= 1, got ${pos}`);
  }
  let current = pos;
  while (!allOnes(current)) {
    current = jumpLeftPerfect(current);
  }
  return bitLength(current) - 1;
}

/**
 * Zero-based height index of the node at MMR index `i` (leaves are 0).
 * (go-merklelog `mmr/indexheight.go` IndexHeight)
 */
export function indexHeight(i: bigint): number {
  return posHeight(i + 1n);
}

/**
 * Witness path (siblings, ascending) for the node at MMR index `i` in the tree
 * ending at `mmrLastIndex`. Terminates at the covering peak.
 * (go-merklelog `mmr/proof.go` InclusionProof)
 *
 * @throws {IncompleteTreeSize} when `mmrLastIndex + 1` is not a complete MMR
 *   size: a path is computed only against a size a checkpoint can sign
 *   (protocol ADR-0072 D10.6)
 * @throws if `i > mmrLastIndex`.
 */
export function inclusionProof(
  get: NodeGetter,
  mmrLastIndex: bigint,
  i: bigint,
): Uint8Array[] {
  requireCompleteSize(mmrLastIndex + 1n);
  if (i > mmrLastIndex) {
    throw new Error("index out of range");
  }
  let g = BigInt(indexHeight(i));
  const proof: Uint8Array[] = [];
  // iSibling out of range guarantees loop termination.
  for (;;) {
    const siblingOffset = 2n << g;
    let iSibling: bigint;
    if (BigInt(indexHeight(i + 1n)) > g) {
      // right sibling
      iSibling = i - siblingOffset + 1n;
      i += 1n;
    } else {
      // left sibling
      iSibling = i + siblingOffset - 1n;
      i += siblingOffset;
    }
    if (iSibling > mmrLastIndex) {
      return proof;
    }
    proof.push(get(iSibling));
    g += 1n;
  }
}

/**
 * The sibling *indices* of an inclusion proof for the node at MMR index `i` in
 * the tree ending at `mmrLastIndex` — the index-only counterpart of
 * {@link inclusionProof} (go-merklelog `mmr/proof.go` InclusionProofPath). The
 * values at these indices, in order, are the proof. Store-free: pure position
 * arithmetic, so a caller can assemble a proof's node values from any source
 * (a receipt path, consistency-proof paths, tiles).
 *
 * @throws {IncompleteTreeSize} when `mmrLastIndex + 1` is not a complete MMR
 *   size (protocol ADR-0072 D10.6)
 */
export function inclusionProofPath(mmrLastIndex: bigint, i: bigint): bigint[] {
  requireCompleteSize(mmrLastIndex + 1n);
  let g = BigInt(indexHeight(i));
  const proof: bigint[] = [];
  for (;;) {
    const siblingOffset = 2n << g;
    let iSibling: bigint;
    if (BigInt(indexHeight(i + 1n)) > g) {
      iSibling = i - siblingOffset + 1n;
      i += 1n;
    } else {
      iSibling = i + siblingOffset - 1n;
      i += siblingOffset;
    }
    if (iSibling > mmrLastIndex) {
      return proof;
    }
    proof.push(iSibling);
    g += 1n;
  }
}

/**
 * An inclusion proof that has been extended from MMR size A to size B: the size-B
 * proof is an *extension* of the size-A proof, sharing its first `heightA`
 * elements. (go-merklelog `mmr/proofrefresh.go` ConsistencyProofLocal.)
 */
export type ConsistencyProofLocal = {
  /** The node (leaf) MMR index being proven. */
  logIndex: bigint;
  /** Full inclusion path at size B; `path[0..heightA]` is the size-A proof. */
  path: Uint8Array[];
  sizeA: bigint;
  /** Peak (root) index covering `logIndex` at size A. */
  peakIndexA: bigint;
  /** Length of the shared prefix — the size-A proof; the rest extends it. */
  heightA: number;
  sizeB: bigint;
  /** Peak (root) index covering `logIndex` at size B. */
  peakIndexB: bigint;
};

/**
 * Extend the inclusion proof for node `i` from MMR size A to size B, reading
 * sibling values from `get`. The result's `path` proves `i` at size B and shares
 * its first `heightA` elements with the size-A proof — so a stale receipt's
 * path (leaf → its old peak) is exactly `path[0..heightA]`, and the remainder is
 * the tile-free extension. Direct port of go-merklelog `InclusionProofLocalExtend`.
 *
 * @throws if `mmrSizeB <= mmrSizeA`.
 */
export function inclusionProofLocalExtend(
  get: NodeGetter,
  mmrSizeA: bigint,
  mmrSizeB: bigint,
  i: bigint,
): ConsistencyProofLocal {
  if (mmrSizeB <= mmrSizeA) {
    throw new Error(
      `mmrSizeB (${mmrSizeB}) must be greater than mmrSizeA (${mmrSizeA})`,
    );
  }
  const logIndex = i;
  const path: Uint8Array[] = [];
  let height = 0n;
  let prevComplete = false;
  let peakIndexA = 0n;
  let heightA = 0;
  while (i < mmrSizeB) {
    const siblingOffset = (2n << height) - 1n; // go-merklelog SiblingOffset
    let iSibling: bigint;
    let delta: bigint;
    if (BigInt(indexHeight(i + 1n)) > BigInt(indexHeight(i))) {
      iSibling = i - siblingOffset;
      delta = 1n;
    } else {
      iSibling = i + siblingOffset;
      delta = 2n << height;
    }
    // The first sibling that lies outside MMR(A) marks the end of the size-A
    // proof: `i` is the size-A covering peak and the prefix so far is its proof.
    if (iSibling >= mmrSizeA && !prevComplete) {
      peakIndexA = i;
      heightA = path.length;
      prevComplete = true;
    }
    if (iSibling >= mmrSizeB) break;
    path.push(get(iSibling));
    i += delta;
    height += 1n;
  }
  return {
    logIndex,
    path,
    sizeA: mmrSizeA,
    peakIndexA,
    heightA,
    sizeB: mmrSizeB,
    peakIndexB: i,
  };
}

/**
 * Peaks bitmap for an MMR size: the numeric value equals the leaf count of the
 * largest valid MMR with size <= `mmrSize`; each set bit marks a perfect
 * subtree (peak). (go-merklelog `mmr/peaks.go` PeaksBitmap)
 */
export function peaksBitmap(mmrSize: bigint): bigint {
  if (mmrSize === 0n) return 0n;
  let pos = mmrSize;
  let peakSize = (1n << BigInt(bitLength(mmrSize))) - 1n;
  let peakMap = 0n;
  while (peakSize > 0n) {
    peakMap <<= 1n;
    if (pos >= peakSize) {
      pos -= peakSize;
      peakMap |= 1n;
    }
    peakSize >>= 1n;
  }
  return peakMap;
}

/**
 * Node count of the complete MMR with `leaves` leaves (reference
 * `mmr_size_for_leaf_count`, Solidity `mmrSizeForLeafCount`).
 *
 * Every leaf adds itself plus one interior node per binary carry, and each
 * peak is a carry that has not happened, so the count is
 * `2 * leaves - popcount(leaves)`.
 *
 * Because {@link peaksBitmap} rounds an incomplete size down to the largest
 * complete MMR below it, `mmrSizeForLeafCount(peaksBitmap(size)) === size`
 * holds exactly for complete sizes; that identity is the completeness test
 * used by `consistentRootsForSizes`.
 */
export function mmrSizeForLeafCount(leaves: bigint): bigint {
  return 2n * leaves - BigInt(popcount(leaves));
}

/** Throw {@link IncompleteTreeSize} unless `size` is a complete MMR size. */
function requireCompleteSize(size: bigint): void {
  if (size <= 0n || mmrSizeForLeafCount(peaksBitmap(size)) !== size) {
    throw new IncompleteTreeSize(size);
  }
}

/** Population count of a non-negative BigInt. */
export function popcount(x: bigint): number {
  let count = 0;
  let v = x;
  while (v > 0n) {
    if ((v & 1n) === 1n) count += 1;
    v >>= 1n;
  }
  return count;
}

/**
 * Accumulator slot (left-to-right) committed by an inclusion proof of length
 * `proofLen` in a tree of size `mmrSize`. (server resolve-receipt.ts:735,
 * equivalent to go `mmr.PeakIndex(LeafCount(mmrSize), proofLen)`)
 */
export function peakIndexForLeafProof(
  mmrSize: bigint,
  proofLen: number,
): number {
  const leafCount = peaksBitmap(mmrSize);
  const peaksMask = (1n << BigInt(proofLen + 1)) - 1n;
  return popcount(leafCount) - popcount(leafCount & peaksMask);
}

/** Largest peak size <= size of the tree ending at index `i`. (go `mmr/peaks.go` TopPeak) */
function topPeak(i: bigint): bigint {
  const bl = bitLength(i + 2n);
  return (1n << BigInt(bl - 1)) - 2n;
}

/**
 * MMR indices of the peaks of the tree ending at `mmrIndex` (inclusive),
 * ascending. Empty when `mmrIndex + 1` is not a valid MMR size (siblings
 * without a parent). (go-merklelog `mmr/peaks.go` Peaks)
 */
export function peakMMRIndexes(mmrIndex: bigint): bigint[] {
  let mmrSize = mmrIndex + 1n;
  if (posHeight(mmrSize + 1n) > posHeight(mmrSize)) {
    return [];
  }
  let peak = 0n;
  const out: bigint[] = [];
  while (mmrSize !== 0n) {
    const peakSize = topPeak(mmrSize - 1n) + 1n;
    peak = peak + peakSize;
    out.push(peak - 1n);
    mmrSize -= peakSize;
  }
  return out;
}

/**
 * Smallest complete MMR size that contains the node at MMR index `mmrIndex`.
 * (go-merklelog `mmr/firstmmrsize.go` FirstMMRSize)
 */
export function firstMMRSize(mmrIndex: bigint): bigint {
  let i = mmrIndex;
  let h0 = indexHeight(i);
  let h1 = indexHeight(i + 1n);
  while (h0 < h1) {
    i += 1n;
    h0 = h1;
    h1 = indexHeight(i + 1n);
  }
  return i + 1n;
}

/**
 * Massif index (0-based) that holds the node at MMR index `i` for a log of the
 * given massif height. (go-merklelog `massifs/massifindex.go` MassifIndexFromMMRIndex)
 */
export function massifIndexFromMMRIndex(
  massifHeight: number,
  i: bigint,
): bigint {
  const size = firstMMRSize(i);
  const leafIndex = peaksBitmap(size) - 1n;
  const massifMaxLeaves = 1n << BigInt(massifHeight - 1);
  return leafIndex / massifMaxLeaves;
}

/**
 * Map from ancestor-peak MMR index to peak-stack slot for the massif whose
 * first MMR index is `firstIndex`. Nodes below `firstIndex` resolve through the
 * fixed peak-stack region via this map.
 * (go-merklelog `massifs/peakstack.go` PeakStackMap)
 */
export function peakStackMap(
  massifHeight: number,
  firstIndex: bigint,
): Map<bigint, number> {
  const map = new Map<bigint, number>();
  const iPeaks = peakMMRIndexes(firstIndex);
  for (let i = 0; i < iPeaks.length; i++) {
    const ip = iPeaks[i]!;
    if (indexHeight(ip) < massifHeight - 1) {
      continue;
    }
    map.set(ip, i);
  }
  return map;
}
