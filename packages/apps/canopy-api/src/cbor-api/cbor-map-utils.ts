/**
 * Helpers for CBOR-decoded maps keyed by integers (COSE_Key, application-private labels, etc.).
 */

import { intKeyedMap } from "@forestrie/encoding";

/**
 * A request or genesis body as an integer-keyed map, or `null` when it is
 * not one: not a map, or a key that is not an integer (V42 refuses a text
 * or float key in a payload map).
 *
 * @param raw - The decoded body
 */
export function decodeBodyAsIntKeyMap(
  raw: unknown,
): Map<number | bigint, unknown> | null {
  try {
    return intKeyedMap(raw);
  } catch {
    return null;
  }
}

/**
 * @deprecated Import `bytesEqual` from `@forestrie/encoding`. This
 * re-export stays only for files that another open branch also edits; it
 * goes once that branch merges.
 */
export { bytesEqual } from "@forestrie/encoding";
