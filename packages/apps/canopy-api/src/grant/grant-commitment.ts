/**
 * Grant commitment hash. Implements the formula specified by the Univocity smart
 * contracts: preimage = logId(32) || grant(32) || maxHeight_be(8) ||
 * minGrowth_be(8) || ownerLogId(32) || grantData; hash = SHA-256(preimage).
 * This is the grant's entry-digest under -01 (protocol ADR-0072 D3) and the
 * payload its owner signs. Idtimestamp is not part of it; the leaf combines
 * them, with the leaf's position (D1). ContentHash enqueued for
 * grant-sequencing = grant commitment hash. Documented in grants.md §3.3:
 * https://github.com/forestrie/canopy/blob/main/docs/grants.md#33-grant-commitment-what-the-chain-commits
 */

import { grantDataToBytes } from "./grant-data.js";
import type { Grant } from "./grant.js";
import { toPaddedWire32 } from "@forestrie/encoding";

const GRANT_FLAGS_32_BYTES = 32;
const U64_BYTES = 8;

function u64Be(n: number): Uint8Array {
  const out = new Uint8Array(U64_BYTES);
  let v = BigInt(n) & 0xffffffffffffffffn;
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** Grant flags in commitment preimage: 32 bytes, low 8 bytes from wire `grant` (go-univocity padGrant32). */
function grantFlags32(flags: Uint8Array): Uint8Array {
  const out = new Uint8Array(GRANT_FLAGS_32_BYTES);
  if (flags.length >= 8) {
    out.set(flags.slice(-8), 24);
  } else if (flags.length > 0) {
    out.set(flags, 32 - flags.length);
  }
  return out;
}

/**
 * Build the grant commitment preimage (no idtimestamp). Used to compute
 * grant commitment hash for grant-sequencing. Matches contract formula.
 */
function grantCommitmentPreimage(grant: Grant): Uint8Array {
  const logId = toPaddedWire32(grant.logId as Uint8Array);
  const flags32 = grantFlags32(grant.grant as Uint8Array);
  const maxHeight = grant.maxHeight ?? 0;
  const minGrowth = grant.minGrowth ?? 0;
  const ownerLogId = toPaddedWire32(grant.ownerLogId as Uint8Array);
  const grantData = grantDataToBytes(grant.grantData ?? new Uint8Array(0));

  const total =
    logId.length +
    flags32.length +
    U64_BYTES * 2 +
    ownerLogId.length +
    grantData.length;
  const out = new Uint8Array(total);
  let off = 0;
  out.set(logId, off);
  off += logId.length;
  out.set(flags32, off);
  off += flags32.length;
  out.set(u64Be(maxHeight), off);
  off += U64_BYTES;
  out.set(u64Be(minGrowth), off);
  off += U64_BYTES;
  out.set(ownerLogId, off);
  off += ownerLogId.length;
  out.set(grantData, off);
  return out;
}

/**
 * Compute grant commitment hash (32 bytes) for a grant. This is the value
 * used as ContentHash when enqueueing for grant-sequencing. Matches
 * contract inner = sha256(preimage).
 */
export async function grantCommitmentHashFromGrant(
  grant: Grant,
): Promise<Uint8Array> {
  const preimage = grantCommitmentPreimage(grant);
  const hash = await crypto.subtle.digest("SHA-256", preimage as BufferSource);
  return new Uint8Array(hash);
}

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
