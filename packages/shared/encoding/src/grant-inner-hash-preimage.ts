/**
 * The pre-image of a grant's inner hash (protocol ADR-0072 D3), read from
 * the grant's payload form: the -65538 byte string, keys 1 to 6. The inner
 * hash is SHA-256 of it. It is the grant's entry-digest and the payload its
 * owner signs.
 *
 * ```
 * logId(32) ‖ flags(32) ‖ maxHeight_be(8) ‖ minGrowth_be(8) ‖ ownerLogId(32) ‖ grantData
 * ```
 *
 * The one synchronous core: receipt-verify's `grantFieldsInnerHash` hashes
 * it with WebCrypto, and grant-builder's `grantPayloadInnerHash` with noble,
 * so the verifier and the signer refuse the same fields.
 *
 * Each field is read at its fixed wire width (go-univocity
 * `docs/grant-and-leaf-format.md` section 6): keys 1 and 2 exactly 32
 * bytes with a zero high half (protocol ADR-0076), key 3 exactly 8, keys 4
 * and 5 unsigned 64-bit integers, key 6 bytes. A field one byte off its
 * width can concatenate to the signed pre-image, so a width is checked,
 * never padded or truncated. Mirrors `grant_fields_inner_hash` in protocol
 * `scripts/check-vectors.py`.
 */

import { concatByteList } from "./concat-bytes.js";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";
import { GrantPayloadMismatchError } from "./grant-payload-mismatch-error.js";
import { UINT64_MAX } from "./uint64.js";
import { fromPaddedWire32 } from "./uuid-bytes.js";

const FLAGS_BYTES = 8;
const FLAGS_WORD_BYTES = 32;

/**
 * @param fields - the grant's payload form, keys 1 to 6
 * @returns the bytes whose SHA-256 is the grant's inner hash
 * @throws {GrantPayloadMismatchError} when the bytes are not deterministic
 *   CBOR, not a map of exactly keys 1 to 6, or a field is off its type or
 *   width, or a log id's high 16 bytes are not zero
 */
export function grantInnerHashPreimage(fields: Uint8Array): Uint8Array {
  let decoded: unknown;
  try {
    decoded = decodeCborDeterministic(fields);
  } catch (err) {
    mismatch(`not deterministic CBOR: ${(err as Error).message}`);
  }
  if (
    !(decoded instanceof Map) ||
    decoded.size !== 6 ||
    ![1, 2, 3, 4, 5, 6].every((k) => (decoded as Map<unknown, unknown>).has(k))
  ) {
    mismatch("the grant fields do not hold exactly keys 1 to 6");
  }
  const m = decoded as Map<number, unknown>;
  const flags32 = new Uint8Array(FLAGS_WORD_BYTES);
  flags32.set(bytesOf(m, 3, FLAGS_BYTES), FLAGS_WORD_BYTES - FLAGS_BYTES);
  return concatByteList([
    logIdOf(m, 1),
    flags32,
    uint64Be(m, 4),
    uint64Be(m, 5),
    logIdOf(m, 2),
    bytesOf(m, 6),
  ]);
}

/** Key 1 or 2 as written, once it is a log id's 32-byte wire form. */
function logIdOf(m: Map<number, unknown>, key: number): Uint8Array {
  const wire = bytesOf(m, key);
  try {
    fromPaddedWire32(wire);
  } catch (err) {
    mismatch(`key ${key}: ${(err as Error).message}`);
  }
  return wire;
}

function bytesOf(
  m: Map<number, unknown>,
  key: number,
  width?: number,
): Uint8Array {
  const v = m.get(key);
  if (!(v instanceof Uint8Array)) mismatch(`key ${key} is not a byte string`);
  if (width !== undefined && v.length !== width) {
    mismatch(`key ${key} is ${v.length} bytes, not ${width}`);
  }
  return v;
}

function uint64Be(m: Map<number, unknown>, key: number): Uint8Array {
  const v = m.get(key);
  const n = typeof v === "number" || typeof v === "bigint" ? BigInt(v) : -1n;
  if (n < 0n || n > UINT64_MAX) mismatch(`key ${key} is not a uint64`);
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, false);
  return out;
}

function mismatch(detail: string): never {
  throw new GrantPayloadMismatchError(detail);
}
