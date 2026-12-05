/**
 * The value of an IEEE 754 binary16 (half-precision) float, as CBOR
 * carries it after `f9` (RFC 8949 §3.3, Appendix D). Shared by the strict
 * reader ({@link ./decode-cbor-deterministic.ts}), which also refuses a NaN
 * other than `7e00`, and the step-over ({@link ./step-over-cbor.ts}).
 *
 * @param half - The two bytes as a big-endian 16-bit integer
 * @returns The value; every NaN payload gives `NaN`
 */
export function decodeFloat16(half: number): number {
  const exponent = (half >> 10) & 0x1f;
  const fraction = half & 0x3ff;
  const sign = half & 0x8000 ? -1 : 1;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 0x1f) return fraction ? NaN : sign * Infinity;
  return sign * (fraction + 1024) * 2 ** (exponent - 25);
}
