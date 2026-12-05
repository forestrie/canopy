/**
 * COSE Sign1 statements for k6.
 *
 * The bytes come from `@forestrie/encoding`'s `encodeCoseSign1Statement`,
 * the encoder canopy-api's tests use, bundled by esbuild
 * (`pnpm perf:k6:bundle-canopy-api`), so the load test sends what the
 * API's own encoder writes. k6 cannot resolve the package itself: run the
 * bundle, not this source.
 *
 * Reference: RFC 9052 §4.2 (COSE_Sign1)
 */

import "./text-encoder.js";
import { encodeCoseSign1Statement } from "@forestrie/encoding";
import { utf8Encode } from "./text-encoder.js";

/** Placeholder signature length: the server matches kid to the grant only. */
const SIGNATURE_PLACEHOLDER_BYTES = 64;

/**
 * A COSE_Sign1 with kid in the protected header (grant-based auth). The
 * server matches kid to the grant signer; the signature is a placeholder.
 * @param {Uint8Array} payload - The payload bytes
 * @param {Uint8Array} kid - Key id (must match the grant's signer)
 * @returns {Uint8Array} - CBOR-encoded COSE_Sign1
 */
export function encodeCoseSign1WithKid(payload, kid) {
  return encodeCoseSign1Statement(
    payload,
    kid,
    new Uint8Array(SIGNATURE_PLACEHOLDER_BYTES),
  );
}

/**
 * Unique payload bytes for a statement.
 * @param {number} counter - A counter value for uniqueness
 * @param {number} [size=64] - Target payload size in bytes
 * @returns {Uint8Array} - Raw payload bytes
 */
export function generateUniquePayloadBytes(counter, size = 64) {
  const timestamp = Date.now();
  const prefixBytes = utf8Encode(`k6-${timestamp}-${counter}-`);

  if (prefixBytes.length >= size) {
    return prefixBytes.slice(0, size);
  }
  const payload = new Uint8Array(size);
  payload.set(prefixBytes, 0);
  for (let i = prefixBytes.length; i < size; i++) {
    payload[i] = (counter + i) & 0xff;
  }
  return payload;
}
