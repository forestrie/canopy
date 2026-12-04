/**
 * Building -01 receipts of inclusion for tests (protocol ADR-0072 D1, D9,
 * D10): leaves from an entry-digest and ts-leaf-data, the checked walk to
 * the peak, and a low-s ES256 signature over it.
 */
import {
  COSE_LABEL_VDS,
  VDS_MMR_CONSISTENCY,
  encodeCborDeterministic,
  encodeSigStructure,
} from "@forestrie/encoding";
import { includedRootChecked, leafValue } from "@forestrie/merklelog";
import {
  encodeInclusionReceipt,
  encodeTsLeafData,
} from "../../src/inclusion-receipt.js";
import { SubtleHasher } from "../../src/subtle-hasher.js";
import { toLowS } from "./to-low-s.js";

/** `{1: -7, 395: 3}`: a receipt of inclusion's protected header. */
export const RECEIPT_PROTECTED_HEADER = encodeCborDeterministic(
  new Map<number, unknown>([
    [1, -7],
    [COSE_LABEL_VDS, VDS_MMR_CONSISTENCY],
  ]),
);

/** The idtimestamp the two-leaf log's entry under test carries. */
export const FIXTURE_IDTIMESTAMP = 0x0202020202020202n;
/** The idtimestamp and entry-digest of the filler leaf at index 0. */
const FILLER_IDTIMESTAMP = 0x0101010101010101n;
const FILLER_ENTRY_DIGEST = new Uint8Array(32).fill(0xaa);

/** An idtimestamp as the 8 big-endian bytes callers used to supply. */
export function idtimestampBe8(idtimestamp: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, idtimestamp, false);
  return out;
}

/** The -01 leaf at `mmrIndex` (D1). */
export async function leafAt(
  mmrIndex: bigint,
  idtimestamp: bigint,
  entryDigest: Uint8Array,
): Promise<Uint8Array> {
  return leafValue(
    new SubtleHasher(),
    mmrIndex,
    encodeTsLeafData(idtimestamp),
    entryDigest,
  );
}

/** The peak `path` reaches from `node` at `mmrIndex`. */
export async function peakOf(
  mmrIndex: bigint,
  node: Uint8Array,
  path: Uint8Array[],
): Promise<Uint8Array> {
  return includedRootChecked(new SubtleHasher(), mmrIndex, node, path);
}

/** A low-s ES256 signature over `peak` as the detached payload. */
export async function signPeak(
  privateKey: CryptoKey,
  peak: Uint8Array,
  protectedHeader: Uint8Array = RECEIPT_PROTECTED_HEADER,
): Promise<Uint8Array> {
  const toSign = encodeSigStructure(protectedHeader, new Uint8Array(0), peak);
  return toLowS(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        privateKey,
        toSign as BufferSource,
      ),
    ),
  );
}

/**
 * A signed receipt of inclusion with one proof. `idtimestamp` gives the
 * leaf's ts-leaf-data; leave it out for an interior node.
 */
export async function signedInclusionReceipt(opts: {
  signer: CryptoKey;
  peak: Uint8Array;
  mmrIndex: bigint;
  path: Uint8Array[];
  idtimestamp?: bigint;
  extras?: Map<number, unknown>;
  protectedHeader?: Uint8Array;
}): Promise<Uint8Array> {
  const protectedHeader = opts.protectedHeader ?? RECEIPT_PROTECTED_HEADER;
  return encodeInclusionReceipt({
    protectedHeader,
    extras: opts.extras ?? new Map(),
    proofs: [
      {
        mmrIndex: opts.mmrIndex,
        path: opts.path,
        tsLeafData:
          opts.idtimestamp === undefined
            ? null
            : encodeTsLeafData(opts.idtimestamp),
      },
    ],
    signature: await signPeak(opts.signer, opts.peak, protectedHeader),
  });
}

/**
 * The two-leaf log the fixtures share: a filler entry at index 0 and the
 * entry under test at index 1, whose one-element path reaches peak 2.
 */
export async function twoLeafLog(
  entryDigest: Uint8Array,
  idtimestamp: bigint = FIXTURE_IDTIMESTAMP,
): Promise<{
  mmrIndex: bigint;
  idtimestamp: bigint;
  leaf: Uint8Array;
  path: Uint8Array[];
  peak: Uint8Array;
  filler: Uint8Array;
}> {
  const filler = await leafAt(0n, FILLER_IDTIMESTAMP, FILLER_ENTRY_DIGEST);
  const leaf = await leafAt(1n, idtimestamp, entryDigest);
  const path = [filler];
  return {
    mmrIndex: 1n,
    idtimestamp,
    leaf,
    path,
    peak: await peakOf(1n, leaf, path),
    filler,
  };
}
