/**
 * A checkpoint (`.sth`) COSE_Sign1 as a tuple, read by encoding's strict
 * reader (exactly four elements, tag 18 or none). Receipts of inclusion
 * have their own strict codec (`inclusion-receipt.ts`).
 */
import { intKeyedMap, readCoseSign1 } from "@forestrie/encoding";

export type CoseSign1 = [
  protectedHeader: Uint8Array,
  unprotectedHeader: Map<number | bigint, unknown>,
  payload: Uint8Array | null,
  signature: Uint8Array,
];

/**
 * @param bytes - The checkpoint's COSE_Sign1 bytes
 * @returns Its four elements: the unprotected header's integer labels (a
 *   text label is skipped, as ADR-0072 D4 ignores it), a nil payload as
 *   `null`
 * @throws {CborDecodeError} when the bytes are not deterministic CBOR
 * @throws {Error} when they are not a COSE_Sign1
 */
export function requireCoseSign1(bytes: Uint8Array): CoseSign1 {
  const sign1 = readCoseSign1(bytes);
  return [
    sign1.protectedBstr,
    intKeyedMap(sign1.unprotected, "skip"),
    sign1.detached ? null : sign1.payloadBstr,
    sign1.signature,
  ];
}
