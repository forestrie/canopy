/**
 * Merge key/value pairs into COSE Sign1 unprotected headers and re-encode.
 * Protected header, payload, and signature are unchanged (unprotected is not signed).
 */

import { decodeCoseSign1 } from "./decode-cose-sign1.js";
import { encodeCoseSign1Raw } from "./encode-cose-sign1-raw.js";
import { intKeyedMap } from "./int-keyed-map.js";

/**
 * Add unprotected header labels to an existing COSE Sign1 without re-signing.
 * Protected header, payload, and signature are preserved; unprotected fields
 * are not covered by the signature.
 *
 * @param coseSign1Bytes - Existing COSE Sign1 CBOR
 * @param additions - Header label → value pairs to merge (overwrites on clash)
 * A detached (nil) payload stays nil. Only integer labels are kept and the
 * result is untagged, as ADR-0072 D4 reads the header.
 *
 * @returns Re-encoded COSE Sign1 with merged unprotected map
 * @throws When `coseSign1Bytes` is not a valid COSE Sign1
 */
export function mergeUnprotectedIntoCoseSign1(
  coseSign1Bytes: Uint8Array,
  additions: ReadonlyMap<number, unknown>,
): Uint8Array {
  const decoded = decodeCoseSign1(coseSign1Bytes);
  if (!decoded) {
    throw new Error("mergeUnprotectedIntoCoseSign1: invalid COSE Sign1");
  }
  // Integer labels only: a text label is skipped, as ADR-0072 D4 ignores it.
  const merged = intKeyedMap(decoded.unprotected, "skip");
  for (const [k, v] of additions) {
    merged.set(k, v);
  }
  return encodeCoseSign1Raw(
    decoded.protectedBstr,
    merged,
    decoded.detached ? null : decoded.payloadBstr,
    decoded.signature,
  );
}
