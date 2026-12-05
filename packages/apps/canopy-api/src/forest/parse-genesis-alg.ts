/**
 * The genesis alg (label -68014) as an integer, or null when it is not an
 * integer a number holds exactly. Shared by the genesis POST validator
 * ({@link ./post-genesis.ts}) and the genesis cache reader
 * ({@link ./genesis-cache.ts}), which each decide what an alg may be.
 *
 * @param raw - The decoded value at the genesis alg label
 * @returns The alg, or null
 */
export function parseGenesisAlg(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw)) return raw;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}
