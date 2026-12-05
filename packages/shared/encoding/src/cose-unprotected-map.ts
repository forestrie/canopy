/**
 * The unprotected header of a COSE_Sign1 as an integer-keyed map.
 */

import { intKeyedMap } from "./int-keyed-map.js";

/**
 * @deprecated Use {@link intKeyedMap} with `"skip"`. Kept exported while
 * callers on other branches still import it.
 *
 * @param value - Decoded COSE Sign1 `[1]`
 * @returns Its integer labels and their values; a text label is skipped
 * @throws When `value` is not a map
 */
export function coseUnprotectedToMap(
  value: unknown,
): Map<number | bigint, unknown> {
  return intKeyedMap(value, "skip");
}
