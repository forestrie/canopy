/**
 * Forestrie-Grant unprotected header labels (protocol ADR-0072 D3, D5).
 * A grant carries its fields at -65538 and, once sequenced, its one
 * receipt of inclusion in the array at 394.
 */
export const HEADER_RECEIPTS = 394;
/** The grant's payload form (keys 1 to 6); the COSE payload is its inner hash. */
export const HEADER_FORESTRIE_GRANT_V0 = -65538;
