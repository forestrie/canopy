/**
 * COSE Sig_structure encoding (RFC 8152).
 * `["Signature1", protected_bstr, external_aad, payload_bstr]` — must match
 * arbor Custodian signing and {@link verifyCoseSign1} verification bytes.
 */

import { concatBytes } from "./concat-bytes.js";
import { encodeCborBstr } from "./encode-cbor-bstr.js";

/** `84 6a "Signature1"`: array(4), then the context text string. */
const SIGNATURE1_PREFIX = new Uint8Array([
  0x84, 0x6a, 0x53, 0x69, 0x67, 0x6e, 0x61, 0x74, 0x75, 0x72, 0x65, 0x31,
]);

/**
 * Encode Sig_structure for COSE Sign1 (RFC 8152 / RFC 9052).
 * Same bytes as veraison/go-cose `Sign1Message.toBeSigned` and Custodian signing.
 *
 * @param protectedHeaderMapBytes — CBOR map bytes inside Sign1 `protected` (the bstr
 *   **contents** from COSE_Sign1[0], not a pre-wrapped bstr item).
 * @param externalAad — Additional authenticated data (empty for Forestrie statements)
 * @param payloadBstr — Payload bytes as they appear in Sig_structure (may be detached)
 * @returns CBOR Sig_structure bytes hashed/signed by ES256 verify paths
 */
export function encodeSigStructure(
  protectedHeaderMapBytes: Uint8Array,
  externalAad: Uint8Array,
  payloadBstr: Uint8Array,
): Uint8Array {
  return concatBytes(
    SIGNATURE1_PREFIX,
    encodeCborBstr(protectedHeaderMapBytes),
    encodeCborBstr(externalAad),
    encodeCborBstr(payloadBstr),
  );
}
