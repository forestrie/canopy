/**
 * Grant commitment hash: the formula the Univocity contracts specify,
 * preimage = logId(32) || grant(32) || maxHeight_be(8) || minGrowth_be(8) ||
 * ownerLogId(32) || grantData; hash = SHA-256(preimage). This is the
 * grant's entry-digest under -01 (protocol ADR-0072 D3) and the payload its
 * owner signs. Idtimestamp is not part of it; the leaf combines them, with
 * the leaf's position (D1). ContentHash enqueued for grant-sequencing =
 * grant commitment hash. Documented in grants.md §3.3:
 * https://github.com/forestrie/canopy/blob/main/docs/grants.md#33-grant-commitment-what-the-chain-commits
 *
 * The hash is receipt-verify's, over `@forestrie/encoding`'s one pre-image,
 * so admission and offline verification compute it the same way.
 */

export { grantCommitmentHashFromGrant } from "@forestrie/receipt-verify";

/**
 * Encode grant commitment hash bytes as lowercase hex (for status URL path).
 */
export function grantCommitmentHashToHex(
  grantCommitmentHash: Uint8Array,
): string {
  return Array.from(grantCommitmentHash)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
