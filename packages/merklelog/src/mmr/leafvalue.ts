/**
 * The draft -01 leaf value (section 4.3; protocol ADR-0072 D1). Mirrors
 * go-merklelog `mmr/leafvalue.go`.
 */
import type { Hasher } from "./types.js";
import { EntryDigestLength, LeafIndexOverflow } from "./errors.js";

const MAX_UINT64 = (1n << 64n) - 1n;

/**
 * `SHA-256(0x00 ‖ BE8(mmrIndex + 1) ‖ SHA-256(tsLeafData) ‖ entryDigest)`.
 *
 * `tsLeafData` is opaque here: it is hashed, never read, and may be empty.
 * What it holds is the caller's contract (Forestrie writes
 * `0x01 ‖ idtimestamp`, ADR-0072 D1). `entryDigest` is exactly 32 bytes.
 *
 * @throws {LeafIndexOverflow} when `mmrIndex + 1` does not fit in 64 bits
 * @throws {EntryDigestLength} when `entryDigest` is not 32 bytes
 */
export async function leafValue(
  hasher: Hasher,
  mmrIndex: bigint,
  tsLeafData: Uint8Array,
  entryDigest: Uint8Array,
): Promise<Uint8Array> {
  if (mmrIndex < 0n || mmrIndex >= MAX_UINT64) {
    throw new LeafIndexOverflow(mmrIndex);
  }
  if (entryDigest.length !== 32) {
    throw new EntryDigestLength(entryDigest.length);
  }
  hasher.reset();
  hasher.update(tsLeafData);
  const tsHash = await hasher.digest();
  const pos = new Uint8Array(8);
  new DataView(pos.buffer).setBigUint64(0, mmrIndex + 1n, false);
  hasher.reset();
  hasher.update(new Uint8Array([0x00]));
  hasher.update(pos);
  hasher.update(tsHash);
  hasher.update(entryDigest);
  return hasher.digest();
}
