/**
 * The inner hash of a Forestrie-Grant's payload-form fields, the map a
 * transparent grant carries at unprotected -65538: a grant's entry-digest
 * (protocol ADR-0072 D3), and the payload its owner signs.
 *
 * The fields are read at their fixed wire widths (go-univocity
 * `docs/grant-and-leaf-format.md` section 6): keys 1 and 2 exactly 32
 * bytes, key 3 exactly 8, keys 4 and 5 unsigned 64-bit integers, key 6
 * bytes. A field one byte off its width can concatenate to the signed
 * preimage, so a width is checked, never padded or truncated. Mirrors
 * `grant_fields_inner_hash` in protocol `scripts/check-vectors.py`, and
 * also refuses a log id (keys 1 and 2) whose leading 16 bytes are not zero:
 * the 16-byte UUID is left-padded (log-authority-and-grants.md §2.1), and a
 * grant pre-image that begins `0x00…` is what keeps it from colliding with
 * a statement's data-hash input, which begins `d2 84` (ADR-0072 D3).
 */
import { decodeCborDeterministic } from "@forestrie/encoding";
import { ReceiptRefusal } from "./receipt-refusal.js";

const WIDTHS: ReadonlyArray<[number, number]> = [
  [1, 32],
  [2, 32],
  [3, 8],
];
const MAX_UINT64 = (1n << 64n) - 1n;

/**
 * @param container - the byte string at -65538
 * @throws {ReceiptRefusal} `grant_payload_mismatch` when the container is
 *   not a byte string holding exactly keys 1 to 6 at their widths, in the
 *   deterministic form, or a log id's leading 16 bytes are not zero
 */
export async function grantFieldsInnerHash(
  container: unknown,
): Promise<Uint8Array> {
  if (!(container instanceof Uint8Array)) {
    mismatch("-65538 is absent or not a byte string");
  }
  let fields: unknown;
  try {
    fields = decodeCborDeterministic(container);
  } catch (err) {
    mismatch(
      `-65538 is not deterministic CBOR: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (
    !(fields instanceof Map) ||
    fields.size !== 6 ||
    ![1, 2, 3, 4, 5, 6].every((k) => (fields as Map<unknown, unknown>).has(k))
  ) {
    mismatch("the -65538 map does not hold exactly keys 1 to 6");
  }
  const m = fields as Map<number, unknown>;
  for (const k of [1, 2, 3, 6]) {
    if (!(m.get(k) instanceof Uint8Array)) {
      mismatch(`-65538 key ${k} is not a byte string`);
    }
  }
  for (const [k, width] of WIDTHS) {
    const n = (m.get(k) as Uint8Array).length;
    if (n !== width) mismatch(`-65538 key ${k} is ${n} bytes, not ${width}`);
  }
  for (const k of [1, 2]) {
    if ((m.get(k) as Uint8Array).subarray(0, 16).some((b) => b !== 0)) {
      mismatch(`-65538 key ${k} is not a UUID left-padded with zeros`);
    }
  }
  const u64 = (k: number): Uint8Array => {
    const v = m.get(k);
    const n = typeof v === "number" || typeof v === "bigint" ? BigInt(v) : -1n;
    if (n < 0n || n > MAX_UINT64) mismatch(`-65538 key ${k} is not a uint64`);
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
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", preimage as BufferSource),
  );
}

function mismatch(detail: string): never {
  throw new ReceiptRefusal("grant_payload_mismatch", detail);
}
