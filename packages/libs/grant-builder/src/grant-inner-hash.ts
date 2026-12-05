/**
 * The inner hash of a grant's fields (protocol ADR-0072 D3): SHA-256 of
 * `@forestrie/encoding`'s `grantInnerHashPreimage`, read from the grant's
 * payload form (the -65538 byte string, keys 1 to 6). It is the grant's
 * entry-digest and the payload its owner signs. receipt-verify's
 * `grantFieldsInnerHash` hashes the same core with WebCrypto; this one is
 * synchronous so grant assembly stays synchronous. Browser-safe (noble
 * hashes).
 *
 * The core refuses a log id (keys 1 and 2) whose high 16 bytes are not
 * zero (protocol ADR-0076). Every grant this package signs is hashed here
 * first, so none is signed over such a log id.
 */

import { sha256 } from "@noble/hashes/sha256";
import { grantInnerHashPreimage } from "@forestrie/encoding";

/**
 * @param grantPayloadBytes - the grant's canonical payload form, keys 1 to 6
 * @throws {GrantPayloadMismatchError} (`@forestrie/encoding`), whose
 *   message begins `grant_payload_mismatch` (the verifier's reason), when
 *   the bytes are not deterministic CBOR, are not the six grant fields at
 *   their widths, or a log id's high 16 bytes are not zero
 */
export function grantPayloadInnerHash(
  grantPayloadBytes: Uint8Array,
): Uint8Array {
  return sha256(grantInnerHashPreimage(grantPayloadBytes));
}
