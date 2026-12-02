/**
 * The one map-key order for `@forestrie/encoding`: RFC 8949 §4.2.1 core
 * deterministic order, the **bytewise lexicographic order of the keys'
 * encodings**. Every format Forestrie defines or emits uses it, on encode and
 * on decode, with no exception
 * ([protocol ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D6, which supersedes the checkpoint envelope's length-first exception).
 *
 * It differs from RFC 7049's length-first order only when a map mixes a key
 * whose encoding is shorter but sorts higher, for example `-1` (`20`) beside
 * `100` (`18 64`): bytewise puts `100` first. No header Forestrie emits mixes
 * such keys, so the emitted bytes do not change.
 *
 * Both the encoder ({@link ./encode-cbor-deterministic.ts}) and the decoder's
 * key-order check ({@link ./decode-cbor-deterministic.ts}) call this function,
 * so `encode → decode` round-trips for every key class.
 */

/**
 * Compare two encoded CBOR map keys bytewise (RFC 8949 §4.2.1). Where one
 * encoding is a prefix of the other, the shorter sorts first; two complete
 * CBOR items can never stand in that relation, so it does not arise for keys.
 *
 * @param a - Encoded key bytes
 * @param b - Encoded key bytes
 * @returns Negative if `a` sorts before `b`, positive if after, 0 if the two
 *   encodings are identical (which is a duplicate key)
 */
export function compareCanonicalKeys(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}
