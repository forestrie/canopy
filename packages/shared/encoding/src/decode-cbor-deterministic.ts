/**
 * Strict CBOR reader for the Forestrie wire profile — the single decoder for
 * `@forestrie/encoding`, replacing `cbor-x` on every read path.
 *
 * The profile is RFC 8949 §4.2.1 core deterministic encoding as
 * [protocol ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D6 applies it to every format Forestrie defines or emits:
 *
 * - shortest-form heads and definite lengths;
 * - map keys strictly increasing in the bytewise order of their encodings
 *   ({@link compareCanonicalKeys}, shared with the encoder), so no
 *   duplicates;
 * - text strings that are valid UTF-8;
 * - floats in the shortest form that preserves the value, and NaN only as
 *   `f9 7e00`;
 * - any tag number, shortest form, its content checked as an item and not
 *   interpreted;
 * - any well-formed simple value, `undefined` included;
 * - arrays, maps and tags nested at most {@link MAX_NESTING_DEPTH} deep;
 * - one item consuming the whole input.
 *
 * The walk is {@link walkCborItem} under {@link D6_POLICY}. A protected
 * header's own labels carry further rules (integer or text, integers within
 * int64, `crit`): {@link ./decode-protected-header.ts} applies them.
 *
 * Maps always decode to a JS `Map` with integer keys preserved as
 * `number`/`bigint` — never cbor-x's `mapsAsObjects` plain object — so
 * `.get(label)` works uniformly. Byte strings decode to `Uint8Array`, integers
 * to `number` when safe else `bigint`, tags to {@link CborTag}, simple values
 * other than false/true/null to {@link CborSimple} and floats to
 * {@link CborFloat}, never a plain JS `number`, so a reader can always tell a
 * float or a simple value from a major-type-0 integer.
 *
 * See status-2607-03-remove-cbor-x-for-scitt-cose-canonicity.
 */

import { D6_POLICY } from "./cbor-reader-policy.js";
import { walkCborItem } from "./walk-cbor-item.js";

/**
 * Decode a single CBOR item from `bytes` under the ADR-0072 D6 profile (see
 * the module doc).
 *
 * @param bytes - Deterministically encoded CBOR
 * @returns Decoded value (Map for maps, Uint8Array for bstr, CborTag for tags,
 *   CborSimple for the simple values 0–19, 23 and 32–255, CborFloat for a
 *   float in its shortest exact width)
 * @throws {@link CborDecodeError} on any encoding the profile refuses
 */
export function decodeCborDeterministic(bytes: Uint8Array): unknown {
  const { end, value } = walkCborItem(bytes, 0, 0, D6_POLICY);
  if (end !== bytes.length) {
    throw D6_POLICY.fault(
      "trailing_bytes",
      `${bytes.length - end} trailing byte(s) after item`,
    );
  }
  return value;
}
