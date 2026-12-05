/**
 * Byte-array equality. Equal-length inputs are compared in full, with no
 * early exit, so a caller comparing a secret-derived value leaks only its
 * length. The one copy for canopy's packages.
 *
 * @param a - First array
 * @param b - Second array
 * @returns True when both hold the same bytes
 */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
