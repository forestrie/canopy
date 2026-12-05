/** Narrow a decoded genesis field to `Uint8Array`, or `null` if it is not one. */
export function asGenesisUint8Array(v: unknown): Uint8Array | null {
  return v instanceof Uint8Array ? v : null;
}
