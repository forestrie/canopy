/**
 * CBOR byte string (major type 2) primitive.
 * Single-responsibility: encode a byte string for use in COSE, grant request, etc.
 */

import { encodeHead, MAJOR_BSTR } from "./cbor-head.js";
import { concatBytes } from "./concat-bytes.js";

/**
 * Encode bytes as CBOR bstr (major type 2).
 *
 * @param bytes - Payload to wrap
 * @returns CBOR header plus payload bytes (canonical short-form lengths)
 */
export function encodeCborBstr(bytes: Uint8Array): Uint8Array {
  return concatBytes(encodeHead(MAJOR_BSTR, bytes.length), bytes);
}
