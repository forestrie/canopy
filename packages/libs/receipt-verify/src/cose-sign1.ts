/**
 * A checkpoint (`.sth`) COSE_Sign1 as a tuple, read by encoding's strict
 * reader (exactly four elements, tag 18 or none). Receipts of inclusion
 * have their own strict codec (`inclusion-receipt.ts`).
 */
import { readCoseSign1 } from "@forestrie/encoding";

export type CoseSign1 = [
  protectedHeader: Uint8Array,
  unprotectedHeader: Map<number, unknown>,
  payload: Uint8Array | null,
  signature: Uint8Array,
];

/**
 * @param bytes - The checkpoint's COSE_Sign1 bytes
 * @returns Its four elements, a nil payload as `null`
 * @throws {CborDecodeError} when the bytes are not deterministic CBOR
 * @throws {Error} when they are not a COSE_Sign1
 */
export function requireCoseSign1(bytes: Uint8Array): CoseSign1 {
  const sign1 = readCoseSign1(bytes);
  return [
    sign1.protectedBstr,
    sign1.unprotected as Map<number, unknown>,
    sign1.detached ? null : sign1.payloadBstr,
    sign1.signature,
  ];
}

export function toHeaderMap(
  value: Map<number, unknown> | Record<string, unknown>,
): Map<number, unknown> {
  if (value instanceof Map) return value as Map<number, unknown>;
  const out = new Map<number, unknown>();
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const n = Number(k);
      if (Number.isFinite(n)) out.set(n, v);
    }
  }
  return out;
}
