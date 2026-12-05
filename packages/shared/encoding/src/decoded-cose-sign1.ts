/**
 * The four elements of a COSE_Sign1 (RFC 9052 §4.2), as
 * {@link ./decode-cose-sign1.ts} reads them.
 */
export interface DecodedCoseSign1 {
  /** `[0]`: the protected header bstr's content (the map bytes). */
  protectedBstr: Uint8Array;
  /** `[1]`: the unprotected header map, keys as decoded. */
  unprotected: Map<unknown, unknown>;
  /** `[2]`: the payload bstr's content; empty when {@link detached}. */
  payloadBstr: Uint8Array;
  /** True when `[2]` is nil: the payload travels separately. */
  detached: boolean;
  /** `[3]`: the signature bstr's content. */
  signature: Uint8Array;
}
