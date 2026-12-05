/**
 * COSE_Key parameters and values (RFC 9052 §7, RFC 9053 §7.1; IANA COSE
 * Key Common Parameters, Key Type Parameters and Elliptic Curves). The one
 * declaration for canopy: the forest genesis, the trust root and the
 * delegated key in a delegation certificate all read EC2 P-256 keys with
 * these labels. The algorithm identifiers live beside the verifier
 * ({@link ./verify-cose-sign1.ts}) and the header labels in
 * {@link ./cose-labels.ts}.
 */

/** COSE_Key label: key type (`kty`). */
export const COSE_KEY_KTY = 1;
/** COSE_Key label: algorithm (`alg`). */
export const COSE_KEY_ALG = 3;
/** EC2 COSE_Key label: curve (`crv`). */
export const COSE_EC2_CRV = -1;
/** EC2 COSE_Key label: x coordinate. */
export const COSE_EC2_X = -2;
/** EC2 COSE_Key label: y coordinate. */
export const COSE_EC2_Y = -3;

/** `kty` value for elliptic curve keys with x and y (EC2). */
export const COSE_KTY_EC2 = 2;
/** `crv` value for NIST P-256. */
export const COSE_CRV_P256 = 1;
