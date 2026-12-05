/**
 * Byte concatenation, shared by the CBOR and COSE writers here and by
 * `@forestrie/receipt-verify`'s data-hash input.
 *
 * @param chunks - Byte arrays, in order
 * @returns One new buffer holding every chunk
 */
export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  return concatByteList(chunks);
}

/**
 * Byte concatenation of a list whose length the input decides: unlike
 * {@link concatBytes} it has no argument-count limit (about 110k in V8).
 *
 * @param chunks - Byte arrays, in order
 * @returns One new buffer holding every chunk
 */
export function concatByteList(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
