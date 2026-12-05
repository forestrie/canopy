/**
 * Statement COSE encoder (artifact).
 * Produces COSE Sign1 for register-statement: 4-element array; protected = bstr
 * with map `{ 1: alg?, 3: cty?, 4: kid }`; payload and signature as CBOR bstrs
 * (RFC 8152).
 */

import { concatBytes } from "./concat-bytes.js";
import { encodeCborBstr } from "./encode-cbor-bstr.js";
import {
  type CoseProtectedHeaderOptions,
  encodeCoseProtectedWithKid,
} from "./encode-cose-protected.js";

/** `84`: array(4). */
const COSE_SIGN1_ARRAY_HEAD = new Uint8Array([0x84]);
/** `a0`: the empty unprotected header map. */
const EMPTY_MAP = new Uint8Array([0xa0]);

/**
 * Encode statement COSE Sign1 with kid (and optional alg/cty) in protected header.
 * @param payload - Statement payload bytes
 * @param kid - Key id (signer binding; must match grant's signer)
 * @param signature - Signature bytes (will be encoded as CBOR bstr)
 * @param options - Optional protected `alg` / `cty` labels (SCITT: keep both protected)
 * @returns COSE Sign1 as CBOR-encoded 4-element array
 */
export function encodeCoseSign1Statement(
  payload: Uint8Array,
  kid: Uint8Array,
  signature: Uint8Array,
  options?: CoseProtectedHeaderOptions,
): Uint8Array {
  return concatBytes(
    COSE_SIGN1_ARRAY_HEAD,
    encodeCoseProtectedWithKid(kid, options),
    EMPTY_MAP,
    encodeCborBstr(payload),
    encodeCborBstr(signature),
  );
}
