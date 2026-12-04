/**
 * Minimal v2 MMRS checkpoint + massif blobs for receipt tests: the massif's
 * log nodes and its Urkle leaf table keys (each leaf's idtimestamp), and a
 * checkpoint carrying -01 peak receipts (protocol ADR-0072 D9). The layout
 * arithmetic is this file's own, not the code under test's (massif height 3
 * in the tests).
 */

import {
  COSE_LABEL_TREE_SIZE_2,
  COSE_LABEL_VDS,
  VDS_MMR_CONSISTENCY,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { v2CheckpointObjectKey, v2MassifObjectKey } from "@forestrie/merklelog";
import {
  encodeInclusionReceipt,
  encodeTsLeafData,
} from "@forestrie/receipt-verify";
import { DELEGATION_CERT_LABEL } from "../../src/grant/delegation-verify.js";
import {
  RECEIPT_PROTECTED_HEADER,
  inclusionReceipt,
  signLowS,
} from "./grant-receipt-01.js";

export const SEAL_PEAK_RECEIPTS_LABEL = -65931;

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

export function mmrsCheckpointKey(
  logId: string,
  massifHeight: number,
  massifIndex: bigint,
): string {
  return v2CheckpointObjectKey(massifHeight, logId, massifIndex);
}

export function mmrsMassifKey(
  logId: string,
  massifHeight: number,
  massifIndex: bigint,
): string {
  return v2MassifObjectKey(massifHeight, logId, massifIndex);
}

/**
 * Build v2 massif bytes with `logHashes[i]` at MMR log index i (32-byte nodes)
 * and `leafIdtimestamps[k]` as the key of leaf ordinal k's Urkle record.
 */
export function buildV2MassifBytes(opts: {
  massifHeight: number;
  massifIndex: number;
  logHashes: Uint8Array[];
  leafIdtimestamps?: bigint[];
}): Uint8Array {
  const { massifHeight, massifIndex, logHashes } = opts;
  const leafCount = 1 << (massifHeight - 1);
  const mBits = BLOOM_BITS_PER_ELEMENT_V1 * leafCount;
  const bitsetBytes = Math.ceil(mBits / 8);
  const bloomRegionBytes = BLOOM_HEADER_BYTES_V1 + BLOOM_FILTERS * bitsetBytes;
  const bloomBitsetsBytes = bloomRegionBytes - BLOOM_HEADER_BYTES_V1;
  const leafTableBytes = leafCount * URKLE_LEAF_RECORD_BYTES;
  const nodeStoreBytes = (2 * leafCount - 1) * URKLE_NODE_RECORD_BYTES;
  const indexDataBytes =
    bloomBitsetsBytes +
    URKLE_FRONTIER_STATE_V1_BYTES +
    leafTableBytes +
    nodeStoreBytes;

  const fixedHeaderEnd = VALUE_BYTES + VALUE_BYTES * RESERVED_HEADER_SLOTS;
  const trieHeaderEnd = fixedHeaderEnd + INDEX_HEADER_BYTES;
  const peakStackStart = trieHeaderEnd + indexDataBytes;
  const logStart = peakStackStart + MAX_MMR_HEIGHT * VALUE_BYTES;

  const logEntries = logHashes.length;
  const massifBytes = new Uint8Array(logStart + logEntries * VALUE_BYTES);
  const view = new DataView(massifBytes.buffer);

  view.setBigUint64(8, 0n, false);
  view.setUint16(21, 2, false);
  view.setUint32(23, 1, false);
  massifBytes[27] = massifHeight;
  view.setUint32(28, massifIndex, false);

  for (let i = 0; i < logHashes.length; i++) {
    const h = logHashes[i]!;
    if (h.length !== 32) {
      throw new Error(`logHashes[${i}] must be 32 bytes`);
    }
    massifBytes.set(h, logStart + i * VALUE_BYTES);
  }

  // Leaf records follow the bloom bitsets and the frontier state; each is
  // `key(8) || value(32) || extras`, the key the leaf's idtimestamp.
  const leafTableStart =
    trieHeaderEnd + bloomBitsetsBytes + URKLE_FRONTIER_STATE_V1_BYTES;
  (opts.leafIdtimestamps ?? []).forEach((idtimestamp, ordinal) => {
    view.setBigUint64(
      leafTableStart + ordinal * URKLE_LEAF_RECORD_BYTES,
      idtimestamp,
      false,
    );
  });

  return massifBytes;
}

/**
 * A -01 peak receipt that is well formed but signed by nobody: for tests that
 * never verify it.
 */
export function placeholderPeakReceipt(): Uint8Array {
  return encodeInclusionReceipt({
    protectedHeader: RECEIPT_PROTECTED_HEADER,
    extras: new Map(),
    proofs: [],
    signature: new Uint8Array(64),
  });
}

/** The draft -01 leaf value: H(0x00 || pos_be8 || H(ts-leaf-data) || d) (D1). */
export async function leafValue01(
  mmrIndex: bigint,
  idtimestamp: bigint,
  entryDigest: Uint8Array,
): Promise<Uint8Array> {
  const pos = new Uint8Array(8);
  new DataView(pos.buffer).setBigUint64(0, mmrIndex + 1n, false);
  const tsHash = await sha256(encodeTsLeafData(idtimestamp));
  return sha256(new Uint8Array([0x00]), pos, tsHash, entryDigest);
}

/**
 * A sealed two-leaf -01 log, nodes `[leaf0, leaf1, peak]`: the entries'
 * leaf values, their idtimestamps for the leaf table, and the checkpoint's
 * one peak receipt, signed by `sealer` over the peak with the peak's own
 * empty-path proof (D9).
 */
export async function twoLeafLog01(
  sealer: CryptoKey,
  entries: [
    { idtimestamp: bigint; entryDigest: Uint8Array },
    { idtimestamp: bigint; entryDigest: Uint8Array },
  ],
): Promise<{
  mmrSize: bigint;
  logHashes: Uint8Array[];
  leafIdtimestamps: bigint[];
  peakReceipts: Uint8Array[];
}> {
  const [e0, e1] = entries;
  const leaf0 = await leafValue01(0n, e0.idtimestamp, e0.entryDigest);
  const leaf1 = await leafValue01(1n, e1.idtimestamp, e1.entryDigest);
  const { peak } = await inclusionReceipt({
    signer: sealer,
    entryDigest: e1.entryDigest,
    idtimestamp: e1.idtimestamp,
    mmrIndex: 1n,
    path: [leaf0],
  });
  const peakReceipt = encodeInclusionReceipt({
    protectedHeader: RECEIPT_PROTECTED_HEADER,
    extras: new Map(),
    proofs: [{ mmrIndex: 2n, path: [], tsLeafData: null }],
    signature: await signLowS(sealer, RECEIPT_PROTECTED_HEADER, peak),
  });
  return {
    mmrSize: 3n,
    logHashes: [leaf0, leaf1, peak],
    leafIdtimestamps: [e0.idtimestamp, e1.idtimestamp],
    peakReceipts: [peakReceipt],
  };
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
}

export function buildV2CheckpointBytes(opts: {
  /** SIGNED `tree-size-2` (protected header label -65933, ADR-0066 D1 as
   * amended) — the sealed size every reader must use. */
  mmrSize: bigint;
  /** Declared `tree-size-2` of the UNPROTECTED consistency proof, when it is
   * to differ from the signed one. The unprotected header carries no
   * signature, so a relaying party can set this freely; a fixture that
   * leaves it equal to `mmrSize` cannot tell the two reads apart. */
  declaredTreeSize2?: bigint;
  /** Omit the signed tree-size-2 label from the protected header entirely:
   * a checkpoint with no size to read. */
  omitSignedTreeSize2?: boolean;
  peakReceipts: Uint8Array[];
  delegationCert?: Uint8Array;
}): Uint8Array {
  // Checkpoint format v3 (ADR-0046): detached (null) payload; the sealed
  // size travels as tree-size-2 of the consistency proof under the
  // verifiable-proofs unprotected header (draft-bryce: label 396, key -2,
  // `bstr .cbor [tree-size-1, tree-size-2, paths, right-peaks]`). ADR-0066
  // D1 as amended (FOR-568): resolve-receipt reads the SIGNED tree-size-2
  // from the protected header, so the protected map must carry the
  // canonical sealer shape `{1: alg, 395: 3, -65933: tree-size-2}` — this
  // fixture's checkpoint is never signature-checked (the signature bstr is
  // empty), so the labels alone are sufficient for the sealed size to
  // resolve.
  const consistencyProof = cborBytes([
    0n,
    opts.declaredTreeSize2 ?? opts.mmrSize,
    [],
    [],
  ]);
  const verifiableProofs = new Map<number, unknown>([[-2, consistencyProof]]);
  const checkpointUnprotected = new Map<number, unknown>([
    [396, verifiableProofs],
    [SEAL_PEAK_RECEIPTS_LABEL, opts.peakReceipts],
  ]);
  if (opts.delegationCert?.length) {
    checkpointUnprotected.set(DELEGATION_CERT_LABEL, opts.delegationCert);
  }
  const protectedMap = new Map<number, unknown>([
    [1, -7],
    [COSE_LABEL_VDS, VDS_MMR_CONSISTENCY],
  ]);
  if (!opts.omitSignedTreeSize2) {
    protectedMap.set(COSE_LABEL_TREE_SIZE_2, opts.mmrSize);
  }
  const checkpointProtected = cborBytes(protectedMap);
  const emptySig = new Uint8Array();
  return cborBytes([
    checkpointProtected,
    checkpointUnprotected,
    null,
    emptySig,
  ]);
}

export async function putMmrsFixture(
  bucket: R2Bucket,
  opts: {
    logId: string;
    massifHeight: number;
    massifIndex?: bigint;
    /** SIGNED tree-size-2 (see {@link buildV2CheckpointBytes}). */
    mmrSize: bigint;
    declaredTreeSize2?: bigint;
    omitSignedTreeSize2?: boolean;
    logHashes: Uint8Array[];
    leafIdtimestamps?: bigint[];
    peakReceipts: Uint8Array[];
    delegationCert?: Uint8Array;
  },
): Promise<{ checkpointKey: string; massifKey: string }> {
  const massifIndex = opts.massifIndex ?? 0n;
  const massifIndexNum = Number(massifIndex);
  const checkpointKey = mmrsCheckpointKey(
    opts.logId,
    opts.massifHeight,
    massifIndex,
  );
  const massifKey = mmrsMassifKey(opts.logId, opts.massifHeight, massifIndex);
  await bucket.put(
    checkpointKey,
    buildV2CheckpointBytes({
      mmrSize: opts.mmrSize,
      declaredTreeSize2: opts.declaredTreeSize2,
      omitSignedTreeSize2: opts.omitSignedTreeSize2,
      peakReceipts: opts.peakReceipts,
      delegationCert: opts.delegationCert,
    }),
  );
  await bucket.put(
    massifKey,
    buildV2MassifBytes({
      massifHeight: opts.massifHeight,
      massifIndex: massifIndexNum,
      logHashes: opts.logHashes,
      leafIdtimestamps: opts.leafIdtimestamps,
    }),
  );
  return { checkpointKey, massifKey };
}

function cborBytes(value: unknown): Uint8Array {
  const encoded = encodeCborDeterministic(value);
  return encoded instanceof Uint8Array
    ? encoded
    : new Uint8Array(encoded as ArrayLike<number>);
}
