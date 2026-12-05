/**
 * The inner hash of a grant's fields (protocol ADR-0072 D3): SHA-256 over
 * `logId32 ‖ flags32 ‖ maxHeight_be8 ‖ minGrowth_be8 ‖ ownerLogId32 ‖
 * grantData`, read from the grant's payload form (the -65538 byte string,
 * keys 1 to 6). It is the grant's entry-digest and the payload its owner
 * signs. `@forestrie/receipt-verify`'s `grantFieldsInnerHash` is the
 * verifier's form of the same hash; this one is synchronous so grant
 * assembly stays synchronous. Browser-safe (noble hashes).
 *
 * Like the verifier's, it refuses a log id (keys 1 and 2) whose leading 16
 * bytes are not zero: the 16-byte UUID is left-padded, and a grant
 * pre-image that begins `0x00…` is what keeps it from colliding with a
 * statement's data-hash input, which begins `d2 84` (ADR-0072 D3). Every
 * grant this package signs is hashed here first, so none is signed over
 * such a log id.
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
 * @throws an Error whose message begins `grant_payload_mismatch` (the
 *   verifier's reason) when the bytes are not deterministic CBOR, are not
 *   the six grant fields at their widths, or a log id's leading 16 bytes are not zero
 */
export function grantPayloadInnerHash(
  grantPayloadBytes: Uint8Array,
): Uint8Array {
  let fields: unknown;
  try {
    fields = decodeCborDeterministic(grantPayloadBytes);
  } catch (err) {
    mismatch(
      `not deterministic CBOR: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (
    !(fields instanceof Map) ||
    fields.size !== 6 ||
    ![1, 2, 3, 4, 5, 6].every((k) => (fields as Map<unknown, unknown>).has(k))
  ) {
    mismatch("grant payload must hold exactly keys 1 to 6");
  }
  const m = fields as Map<number, unknown>;
  for (const k of [1, 2, 3, 6]) {
    if (!(m.get(k) instanceof Uint8Array)) {
      mismatch(`grant payload key ${k} is not a byte string`);
    }
  }
  for (const [k, width] of WIDTHS) {
    const n = (m.get(k) as Uint8Array).length;
    if (n !== width) {
      mismatch(`grant payload key ${k} is ${n} bytes, not ${width}`);
    }
  }
  for (const k of [1, 2]) {
    if ((m.get(k) as Uint8Array).subarray(0, 16).some((b) => b !== 0)) {
      mismatch(`grant payload key ${k} is not a UUID left-padded with zeros`);
    }
  }
  const u64 = (k: number): Uint8Array => {
    const v = m.get(k);
    const n = typeof v === "number" || typeof v === "bigint" ? BigInt(v) : -1n;
    if (n < 0n || n > 0xffffffffffffffffn) {
      mismatch(`grant payload key ${k} is not a uint64`);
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

/** Refuse under the verifier's reason, `grant_payload_mismatch`. */
function mismatch(detail: string): never {
  throw new Error(`grant_payload_mismatch: ${detail}`);
}
