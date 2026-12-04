/**
 * The checked inclusion walk for a single path from an untrusted source
 * (draft -01 section 6.1; protocol ADR-0072 D10.4). Mirrors go-merklelog
 * `IncludedRootChecked` (`mmr/includedroot.go`).
 *
 * {@link calculateRoot} stays unbounded: consistency verification walks
 * catenated paths with it (ADR-0072 D10.9).
 */
import type { Hasher } from "./types.js";
import { PathElementLength, PathTooLong } from "./errors.js";
import { indexHeight } from "./proof.js";

/** Bound on `indexHeight(i) + path.length` for one inclusion path. */
export const MAX_INCLUDED_PATH_HEIGHT = 62;

const MAX_UINT64 = (1n << 64n) - 1n;

/**
 * The peak `path` reaches from the node `nodeHash` at MMR index `mmrIndex`:
 * each parent is `H(BE8(pos) ‖ left ‖ right)`, `pos` its 1-based position.
 *
 * For a 32-byte node value neither refusal changes a verdict: a path over
 * the bound cannot reproduce a peak, because every -01 node value commits
 * its position. The errors name the refusal the shared vectors require.
 *
 * @throws {PathTooLong} when `indexHeight(mmrIndex) + path.length` exceeds
 *   62, or `mmrIndex` is 2^64-1 (its position wraps)
 * @throws {PathElementLength} when a path element is not 32 bytes
 */
export async function includedRootChecked(
  hasher: Hasher,
  mmrIndex: bigint,
  nodeHash: Uint8Array,
  path: readonly Uint8Array[],
): Promise<Uint8Array> {
  if (mmrIndex < 0n || mmrIndex >= MAX_UINT64) {
    throw new PathTooLong(MAX_INCLUDED_PATH_HEIGHT + 1, path.length);
  }
  let g = indexHeight(mmrIndex);
  if (g + path.length > MAX_INCLUDED_PATH_HEIGHT) {
    throw new PathTooLong(g, path.length);
  }
  let i = mmrIndex;
  let root = nodeHash;
  for (let k = 0; k < path.length; k++) {
    const sibling = path[k]!;
    if (sibling.length !== 32) {
      throw new PathElementLength(k, sibling.length);
    }
    hasher.reset();
    const pos = new Uint8Array(8);
    const view = new DataView(pos.buffer);
    if (indexHeight(i + 1n) > g) {
      // i is a right sibling: the parent is stored at i+1
      i += 1n;
      view.setBigUint64(0, i + 1n, false);
      hasher.update(pos);
      hasher.update(sibling);
      hasher.update(root);
    } else {
      // i is a left sibling: the parent is stored 2<<g later
      i += 2n << BigInt(g);
      view.setBigUint64(0, i + 1n, false);
      hasher.update(pos);
      hasher.update(root);
      hasher.update(sibling);
    }
    root = await hasher.digest();
    g += 1;
  }
  return root;
}
