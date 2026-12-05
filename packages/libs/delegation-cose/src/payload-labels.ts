/**
 * Integer label constants for the Forestrie delegation payload. The COSE
 * header labels, algorithm identifiers and COSE_Key parameters come from
 * `@forestrie/encoding`.
 * Values must match arbor
 * [delegationcert constants](https://github.com/forestrie/arbor/tree/main/services/pkgs/delegationcert)
 * — changing a label breaks sealer and coordinator interop.
 */

/** Delegation payload label: Forestrie log id (32-char hex string). */
export const PAYLOAD_LOG_ID = 1;
/** Delegation payload label: inclusive MMR start index. */
export const PAYLOAD_MMR_START = 3;
/** Delegation payload label: exclusive MMR end index. */
export const PAYLOAD_MMR_END = 4;
/** Delegation payload label: inline EC2 P-256 COSE_Key map. */
export const PAYLOAD_DELEGATED_KEY = 5;
/** Delegation payload label: opaque constraints map. */
export const PAYLOAD_CONSTRAINTS = 6;
/** Delegation payload label: schema version integer. */
export const PAYLOAD_SCHEMA_VER = 7;
/** Delegation payload label: issued-at Unix seconds. */
export const PAYLOAD_ISSUED_AT = 8;
/** Delegation payload label: expires-at Unix seconds. */
export const PAYLOAD_EXPIRES_AT = 9;
/** Delegation payload label: 16-byte delegation correlation id. */
export const PAYLOAD_DELEGATION_ID = 10;

/** KS256 EOA signature size: 32-byte r + 32-byte s + 1-byte recovery id. */
export const KS256_EOA_SIG_BYTES = 65;
/** ES256 signature size: IEEE P1363 32-byte r + 32-byte s. */
export const ES256_SIG_BYTES = 64;
