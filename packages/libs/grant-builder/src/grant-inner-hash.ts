/**
 * The inner hash of a grant's fields (protocol ADR-0072 D3): SHA-256 over
 * `logId32 ‖ flags32 ‖ maxHeight_be8 ‖ minGrowth_be8 ‖ ownerLogId32 ‖
 * grantData`, read from the grant's payload form (the -65538 byte string,
 * keys 1 to 6). It is the grant's entry-digest and the payload its owner
 * signs. `@forestrie/receipt-verify`'s `grantFieldsInnerHash` is the
 * verifier's form of the same hash; this one is synchronous so grant
 * assembly stays synchronous. Browser-safe (noble hashes).
 */

import { sha256 } from "@noble/hashes/sha256";
import { decodeCborDeterministic } from "@forestrie/encoding";

/** Byte widths fixed by D3: log ids 32, flags 8 (placed in 32). */
const WIDTHS: [number, number][] = [
  [1, 32],
  [2, 32],
  [3, 8],
];

/**
 * @param grantPayloadBytes - the grant's canonical payload form, keys 1 to 6
 * @throws when the bytes are not the six grant fields at their widths
 */
export function grantPayloadInnerHash(
  grantPayloadBytes: Uint8Array,
): Uint8Array {
  const fields = decodeCborDeterministic(grantPayloadBytes);
  if (
    !(fields instanceof Map) ||
    fields.size !== 6 ||
    ![1, 2, 3, 4, 5, 6].every((k) => (fields as Map<unknown, unknown>).has(k))
  ) {
    throw new Error("grant payload must hold exactly keys 1 to 6");
  }
  const m = fields as Map<number, unknown>;
  for (const k of [1, 2, 3, 6]) {
    if (!(m.get(k) instanceof Uint8Array)) {
      throw new Error(`grant payload key ${k} is not a byte string`);
    }
  }
  for (const [k, width] of WIDTHS) {
    const n = (m.get(k) as Uint8Array).length;
    if (n !== width) {
      throw new Error(`grant payload key ${k} is ${n} bytes, not ${width}`);
    }
  }
  const u64 = (k: number): Uint8Array => {
    const v = m.get(k);
    const n = typeof v === "number" || typeof v === "bigint" ? BigInt(v) : -1n;
    if (n < 0n || n > 0xffffffffffffffffn) {
      throw new Error(`grant payload key ${k} is not a uint64`);
    }
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, n, false);
    return out;
  };
  const flags32 = new Uint8Array(32);
  flags32.set(m.get(3) as Uint8Array, 24);
  const parts = [
    m.get(1) as Uint8Array,
    flags32,
    u64(4),
    u64(5),
    m.get(2) as Uint8Array,
    m.get(6) as Uint8Array,
  ];
  const preimage = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) {
    preimage.set(p, off);
    off += p.length;
  }
  return sha256(preimage);
}
