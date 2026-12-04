/**
 * @forestrie/merklelog - TypeScript implementation of MMR Merklelog format
 *
 * This package provides TypeScript implementations of the MMR (Merkle Mountain Range)
 * merklelog format as defined by the go-merklelog project.
 *
 * @packageDocumentation
 */

// Export uint64 module
export { Uint64 } from "./uint64/index.js";

// Export massifs module
export { Massif } from "./massifs/massif.js";
export type {
  MassifStart,
  LeafComponent,
  LeafEnumeratorSpec,
  LeafEntry,
} from "./massifs/types.js";
export { MassifStartFmt } from "./massifs/types.js";
export {
  LogFormat,
  Urkle,
  Bloom,
  IndexV2,
  leafCountForMassifHeight,
  leafTableBytes,
  nodeCountMax,
  nodeStoreBytes,
  bloomMBits,
  bloomBitsetBytes,
  bloomRegionBytes,
  indexDataBytesV2,
  peakStackEnd,
  massifLogEntries,
  urkleLeafTableStartFieldIndex,
  urkleLeafTableStartByteOffset,
  createLeafEnumerator,
  leafComponentByteOffset,
  leafComponentSize,
  computeLastMMRIndex,
  isMassifFull,
} from "./massifs/types.js";

export {
  formatMassifObjectIndex,
  MASSIF_OBJECT_INDEX_DIGITS,
  MAX_MASSIF_INDEX,
  parseV2StorageObjectPath,
  v2CheckpointObjectKey,
  v2MassifObjectKey,
} from "./massifs/v2storagepaths.js";

// Massif blob node access for MMR proof building (plan-2607-15 §4)
export { massifIndexFromLeafIndex } from "./massifs/massifindex.js";
export { openMassifNodeStore } from "./massifs/nodestore.js";
export type { MassifNodeStore } from "./massifs/nodestore.js";

// Content-hash leaf lookup over the massif index region (FOR-373)
export { openMassifLeafIndex, MissingIndexError } from "./massifs/leafindex.js";
export type { MassifLeafIndex, LocatedLeaf } from "./massifs/leafindex.js";

// Export mmr module
export { mmrIndex, massifFirstLeaf, leafMinusSpurSum } from "./mmr/index.js";
export {
  heightIndex,
  height,
  mmrIndexFromLeafIndex,
  leafIndex,
  mmrPosition,
  mmrSizeFromHeightIndex,
  leafCount,
  leafCountFromHeightIndex,
} from "./mmr/math.js";
export {
  bagPeaks,
  calculateRoot,
  verifyInclusion,
  verifyConsistency,
  consistentRoots,
  consistentRootsForSizes,
  indexConsistencyProof,
  type ConsistencyProof,
} from "./mmr/algorithms.js";
// Typed proof-shape rejections raised by consistentRootsForSizes (names
// mirror the Solidity IUnivocityErrors members) — plan-2609-10 s4.3, FOR-568.
export {
  ConsistencyShapeError,
  IncompleteTreeSize,
  ConsistencyPeakCountMismatch,
  ConsistencyPathLengthMismatch,
  ConsistencyPathMalformed,
  ConsistencyRootMismatch,
  SizeMustIncrease,
  SizeNotUint64,
} from "./mmr/errors.js";
// Draft -01 leaf value and checked inclusion walk (protocol ADR-0072 D1,
// D10.4); names mirror go-merklelog `mmr/leafvalue.go`, `mmr/includedroot.go`.
export { leafValue } from "./mmr/leafvalue.js";
export {
  includedRootChecked,
  MAX_INCLUDED_PATH_HEIGHT,
} from "./mmr/includedroot.js";
export {
  InclusionPathError,
  PathTooLong,
  PathElementLength,
  LeafIndexOverflow,
  EntryDigestLength,
} from "./mmr/errors.js";
export { createSyncHasher } from "./mmr/algorithms-sync.js";
export type { Proof, Peak } from "./mmr/types.js";
export type { Hasher } from "./mmr/types.js";

// MMR proof building (pure; store-agnostic) — plan-2607-15 §4 (go: mmr/proof.go, peaks.go)
export {
  inclusionProof,
  inclusionProofPath,
  inclusionProofLocalExtend,
  peakMMRIndexes,
  peaksBitmap,
  peakIndexForLeafProof,
  mmrSizeForLeafCount,
  indexHeight,
  firstMMRSize,
  massifIndexFromMMRIndex,
  peakStackMap,
} from "./mmr/proof.js";
export type { NodeGetter, ConsistencyProofLocal } from "./mmr/proof.js";
