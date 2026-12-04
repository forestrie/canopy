/**
 * Receipts of inclusion in the draft -01 form, as protocol
 * [ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D1, D9 and D10 fix them for Forestrie:
 *
 * ```
 * COSE_Sign1 (tag 18) <
 *   protected:   { 1: alg, ? 4: kid, 395: 3 },
 *   unprotected: { 396: { -1: [ bstr .cbor [ index, [ *bstr ], ? ts-leaf-data ] ] } },
 *   payload:     nil >                       ; detached: the peak
 * ```
 *
 * The decoder carries any number of proofs, so a signed peak waiting for its
 * proof (none: label 396 absent) can be decoded, given its proof and
 * re-encoded. Several proofs are in increasing order of position. Only
 * verification requires exactly one (D10.3). Mirrors go-merklelog
 * `massifs/inclusionreceipt.go`.
 */
import {
  COSE_LABEL_VDP,
  CborTag,
  VDP_INCLUSION_PROOF_KEY,
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { ReceiptRefusal } from "./receipt-refusal.js";

/** ts-leaf-data's version byte for Forestrie leaves (ADR-0072 D1). */
export const TS_LEAF_DATA_VERSION = 0x01;
/** ts-leaf-data's length: the version byte and an 8-byte idtimestamp. */
export const TS_LEAF_DATA_LENGTH = 9;

const COSE_SIGN1_TAG = 18;
const MAX_UINT64 = (1n << 64n) - 1n;

/**
 * One inclusion proof: the node at `mmrIndex`, the path from it to a peak
 * and, for a leaf, its ts-leaf-data (`null` when absent, as it is for an
 * interior node).
 */
export type InclusionProof = {
  mmrIndex: bigint;
  path: Uint8Array[];
  tsLeafData: Uint8Array | null;
};

/** A decoded receipt of inclusion. */
export type InclusionReceipt = {
  /** The protected header map bytes, as signed. */
  protectedHeader: Uint8Array;
  /**
   * Unprotected labels other than the verifiable proofs (396): the
   * label-1000 delegation certificate rides here.
   */
  extras: Map<number, unknown>;
  /** The proofs, in increasing order of position; empty when 396 is absent. */
  proofs: InclusionProof[];
  /** An attached payload; Forestrie receipts carry none (D10.2). */
  payload: Uint8Array | null;
  signature: Uint8Array;
};

/** ts-leaf-data for a leaf with `idtimestamp` (D1). */
export function encodeTsLeafData(idtimestamp: bigint): Uint8Array {
  const out = new Uint8Array(TS_LEAF_DATA_LENGTH);
  out[0] = TS_LEAF_DATA_VERSION;
  new DataView(out.buffer).setBigUint64(1, idtimestamp, false);
  return out;
}

/**
 * The idtimestamp a leaf's ts-leaf-data holds, read strictly: exactly 0x01
 * and 8 bytes (D1, spec section 4).
 *
 * @throws {ReceiptRefusal} `ts_leaf_data_unsupported` for anything else,
 *   absent (`null`) included
 */
export function readTsLeafData(tsLeafData: Uint8Array | null): bigint {
  if (
    tsLeafData === null ||
    tsLeafData.length !== TS_LEAF_DATA_LENGTH ||
    tsLeafData[0] !== TS_LEAF_DATA_VERSION
  ) {
    throw new ReceiptRefusal(
      "ts_leaf_data_unsupported",
      `ts-leaf-data is not 0x01 and an 8-byte idtimestamp (${tsLeafData?.length ?? "absent"})`,
    );
  }
  return new DataView(
    tsLeafData.buffer,
    tsLeafData.byteOffset + 1,
    8,
  ).getBigUint64(0, false);
}

/** `bstr .cbor [index, path, ? ts-leaf-data]`: the content bytes. */
export function encodeInclusionProof(proof: InclusionProof): Uint8Array {
  const fields: unknown[] = [proof.mmrIndex, proof.path];
  if (proof.tsLeafData !== null && proof.tsLeafData.length > 0) {
    fields.push(proof.tsLeafData);
  }
  return encodeCborDeterministic(fields);
}

/**
 * Encode a receipt of inclusion: tag 18 over the COSE_Sign1, its proofs at
 * 396 beside `extras`, and a nil payload. With no proofs, 396 is omitted.
 *
 * @throws {ReceiptRefusal} `receipt_malformed` when the proofs are not in
 *   increasing order of position, or `extras` holds 396
 */
export function encodeInclusionReceipt(
  receipt: Omit<InclusionReceipt, "payload">,
): Uint8Array {
  requireIncreasing(receipt.proofs);
  if (receipt.extras.has(COSE_LABEL_VDP)) {
    throw new ReceiptRefusal(
      "receipt_malformed",
      "an extra unprotected label is the verifiable-proofs label (396)",
    );
  }
  const unprotected = new Map<number, unknown>(receipt.extras);
  if (receipt.proofs.length > 0) {
    unprotected.set(
      COSE_LABEL_VDP,
      new Map<number, unknown>([
        [VDP_INCLUSION_PROOF_KEY, receipt.proofs.map(encodeInclusionProof)],
      ]),
    );
  }
  const body = encodeCborDeterministic([
    receipt.protectedHeader,
    unprotected,
    null,
    receipt.signature,
  ]);
  const out = new Uint8Array(body.length + 1);
  out[0] = 0xc0 | COSE_SIGN1_TAG;
  out.set(body, 1);
  return out;
}

/**
 * Decode a receipt of inclusion, strictly: deterministic CBOR throughout,
 * tag 18, integer unprotected labels, a nil or byte-string payload (the
 * verifier refuses an attached one, in the reference's order), and every
 * proof in the -01 array form. It reads neither the protected header nor
 * the ts-leaf-data, and does not require exactly one proof.
 *
 * @throws {ReceiptRefusal} `receipt_malformed` for anything else: the -00
 *   map-form proof, `396 -> {-1: []}`, an empty ts-leaf-data written out
 *   (V38), proofs out of order
 */
export function decodeInclusionReceipt(bytes: Uint8Array): InclusionReceipt {
  let decoded: unknown;
  try {
    decoded = decodeCborDeterministic(bytes);
  } catch (err) {
    throw malformed(`not deterministic CBOR: ${describe(err)}`);
  }
  if (!(decoded instanceof CborTag) || decoded.tag !== COSE_SIGN1_TAG) {
    throw malformed("not tag 18 (COSE_Sign1)");
  }
  const sign1 = decoded.value;
  if (!Array.isArray(sign1) || sign1.length !== 4) {
    throw malformed("not a COSE_Sign1 array of four");
  }
  const [protectedHeader, unprotected, payload, signature] = sign1 as unknown[];
  if (!(protectedHeader instanceof Uint8Array)) {
    throw malformed("the protected header is not a byte string");
  }
  if (!(signature instanceof Uint8Array)) {
    throw malformed("the signature is not a byte string");
  }
  if (payload !== null && !(payload instanceof Uint8Array)) {
    throw malformed("the payload is neither nil nor a byte string");
  }
  if (!(unprotected instanceof Map)) {
    throw malformed("the unprotected header is not a map");
  }
  const extras = new Map<number, unknown>();
  let proofs: InclusionProof[] = [];
  for (const [label, value] of unprotected as Map<unknown, unknown>) {
    if (typeof label !== "number") {
      throw malformed("an unprotected label is not an integer");
    }
    if (label === COSE_LABEL_VDP) {
      proofs = decodeVerifiableProofs(value);
    } else {
      extras.set(label, value);
    }
  }
  return { protectedHeader, extras, proofs, payload, signature };
}

function decodeVerifiableProofs(value: unknown): InclusionProof[] {
  if (!(value instanceof Map)) {
    throw malformed("the verifiable proofs (396) are not a map");
  }
  const list = (value as Map<unknown, unknown>).get(VDP_INCLUSION_PROOF_KEY);
  if (!Array.isArray(list) || list.length === 0) {
    throw malformed("396 -> -1 is not a non-empty array of inclusion proofs");
  }
  const proofs = list.map(decodeInclusionProof);
  requireIncreasing(proofs);
  return proofs;
}

/**
 * Decode one `bstr .cbor [index, path, ? ts-leaf-data]`.
 *
 * @throws {ReceiptRefusal} `receipt_malformed`
 */
export function decodeInclusionProof(item: unknown): InclusionProof {
  if (!(item instanceof Uint8Array)) {
    throw malformed("an inclusion proof is not a byte string");
  }
  let fields: unknown;
  try {
    fields = decodeCborDeterministic(item);
  } catch (err) {
    throw malformed(
      `an inclusion proof is not deterministic CBOR: ${describe(err)}`,
    );
  }
  if (!Array.isArray(fields) || (fields.length !== 2 && fields.length !== 3)) {
    throw malformed("an inclusion proof is not [index, path, ? ts-leaf-data]");
  }
  const [index, path, tsLeafData] = fields as unknown[];
  if (!isUint64(index)) {
    throw malformed("an inclusion proof's index is not an unsigned integer");
  }
  if (!Array.isArray(path) || !path.every((e) => e instanceof Uint8Array)) {
    throw malformed("an inclusion path is not an array of byte strings");
  }
  if (fields.length === 3) {
    if (!(tsLeafData instanceof Uint8Array)) {
      throw malformed("ts-leaf-data is not a byte string");
    }
    if (tsLeafData.length === 0) {
      // A transparency service omits an empty ts-leaf-data, so a proof has
      // one encoding (-01 section 5): written out, it is malformed (V38).
      throw malformed("an empty ts-leaf-data is omitted, never encoded");
    }
  }
  return {
    mmrIndex: BigInt(index as number | bigint),
    path: path as Uint8Array[],
    tsLeafData: fields.length === 3 ? (tsLeafData as Uint8Array) : null,
  };
}

function isUint64(v: unknown): boolean {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0;
  return typeof v === "bigint" && v >= 0n && v <= MAX_UINT64;
}

function requireIncreasing(proofs: readonly InclusionProof[]): void {
  for (let i = 1; i < proofs.length; i++) {
    if (proofs[i]!.mmrIndex <= proofs[i - 1]!.mmrIndex) {
      throw malformed(
        `inclusion proof ${i} (index ${proofs[i]!.mmrIndex}) does not follow index ${proofs[i - 1]!.mmrIndex}`,
      );
    }
  }
}

function malformed(detail: string): ReceiptRefusal {
  return new ReceiptRefusal("receipt_malformed", detail);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
