/**
 * Strict CBOR reader for the Forestrie wire profile — the single decoder for
 * `@forestrie/encoding`, replacing `cbor-x` on every read path.
 *
 * The profile is RFC 8949 §4.2.1 core deterministic encoding as
 * [protocol ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D6 applies it to every format Forestrie defines or emits:
 *
 * - shortest-form heads and definite lengths;
 * - map keys strictly increasing in the bytewise order of their encodings
 *   ({@link compareCanonicalKeys}, shared with the encoder), so no
 *   duplicates;
 * - text strings that are valid UTF-8;
 * - floats in the shortest form that preserves the value, and NaN only as
 *   `f9 7e00`;
 * - any tag number, shortest form, its content checked as an item and not
 *   interpreted;
 * - any well-formed simple value, `undefined` included;
 * - arrays, maps and tags nested at most {@link MAX_NESTING_DEPTH} deep;
 * - one item consuming the whole input.
 *
 * A protected header's own labels carry further rules (integer or text,
 * integers within int64, `crit`): {@link ./decode-protected-header.ts}
 * applies them over this reader.
 *
 * Maps always decode to a JS `Map` with integer keys preserved as
 * `number`/`bigint` — never cbor-x's `mapsAsObjects` plain object — so
 * `.get(label)` works uniformly. Byte strings decode to `Uint8Array`, integers
 * to `number` when safe else `bigint`, tags to {@link CborTag}, simple values
 * other than false/true/null to {@link CborSimple} and floats to
 * {@link CborFloat}, never a plain JS `number`, so a reader can always tell a
 * float or a simple value from a major-type-0 integer.
 *
 * See status-2607-03-remove-cbor-x-for-scitt-cose-canonicity.
 */

import { compareCanonicalKeys } from "./canonical-key-order.js";

/** A decoded CBOR tag (major type 6): `tag(number)` wrapping `value`. */
export class CborTag {
  constructor(
    readonly tag: number,
    readonly value: unknown,
  ) {}
}

/**
 * A decoded CBOR simple value (major type 7) other than false/true/null: the
 * immediate simple values 0–19, `undefined` (23) and the two-byte simple
 * values 32–255. Wrapped in a class rather than returned as a `number` so a
 * reader can never mistake a simple value for an integer, nor `undefined` for
 * an absent map entry.
 */
export class CborSimple {
  constructor(readonly value: number) {}
}

/**
 * A decoded CBOR float (major type 7, additional information 25/26/27: half,
 * single, double). Wrapped in a class rather than returned as a `number` so a
 * reader can never mistake a float for a major-type-0 unsigned integer — the
 * distinction a signed tree size turns on.
 *
 * Only the shortest width that represents the value exactly decodes: a `fa`
 * or `fb` whose value fits a shorter width is rejected, as is any NaN other
 * than `f9 7e00`. See {@link isFloat16Exact}.
 */
export class CborFloat {
  constructor(readonly value: number) {}
}

/**
 * Why a decode failed. The names are the reasons the cross-language KAT
 * gives its `protected_headers` rows
 * ([checkpoint-receipt-format.md](https://github.com/forestrie/protocol/blob/main/vectors/checkpoint-receipt-format.md)),
 * so every verifier can map one fault to one error.
 *
 * - Any item: `shortest_form`, `indefinite_length`, `malformed` (reserved
 *   additional information, a break code, a two-byte simple value below 32,
 *   a protected header that is not a map), `truncated`, `trailing_bytes`,
 *   `key_order`, `duplicate_key`, `invalid_utf8`, `nesting_too_deep`.
 * - A protected header's labels (ADR-0072 D6.2 and D6.4): `label_type` (a
 *   label neither an integer nor a text string), `key_beyond_int64`,
 *   `crit_invalid` (`crit` not a non-empty array of labels present in the
 *   header), `crit_unsupported` (`crit` names a label the reader does not
 *   implement, or holds a text string).
 * - A checkpoint's signed size: `size_not_uint`.
 */
export type CborDecodeReason =
  | "shortest_form"
  | "indefinite_length"
  | "malformed"
  | "truncated"
  | "trailing_bytes"
  | "key_order"
  | "duplicate_key"
  | "invalid_utf8"
  | "nesting_too_deep"
  | "label_type"
  | "key_beyond_int64"
  | "crit_invalid"
  | "crit_unsupported"
  | "size_not_uint";

/** A decode failure, with the {@link CborDecodeReason} that names it. */
export class CborDecodeError extends Error {
  constructor(
    readonly reason: CborDecodeReason,
    message: string,
  ) {
    super(message);
    this.name = "CborDecodeError";
  }
}

/**
 * How deep arrays, maps and tags may nest: an item deeper than this is
 * rejected with `nesting_too_deep`. The top item is depth 0; a container's
 * items and a tag's content sit one level below it. Sixteen is ADR-0072 D6's
 * limit below a protected-header label's value, and every Forestrie format
 * nests far less.
 */
export const MAX_NESTING_DEPTH = 16;

/**
 * The reader under {@link decodeCborDeterministic}, exported within the
 * package so {@link ./decode-protected-header.ts} can read a header's map
 * head and labels with it. That module steps over the values with
 * `CborStepper`, which drops the shortest-form, definite-length, key-order,
 * float and UTF-8 checks (ADR-0075 D1). Not part of the package's public
 * API.
 */
export class CborReader {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}

  private need(n: number): void {
    if (this.pos + n > this.buf.length) {
      throw new CborDecodeError(
        "truncated",
        "decodeCbor: unexpected end of input",
      );
    }
  }

  u8(): number {
    this.need(1);
    return this.buf[this.pos++]!;
  }

  bytes(n: number): Uint8Array {
    this.need(n);
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    // Copy so callers can't observe the shared backing buffer.
    return out.slice();
  }

  /**
   * Read a CBOR argument for `additionalInfo` in its shortest form only
   * (RFC 8949 §4.2.1 "preferred serialization"): an argument that would fit a
   * shorter encoding is rejected, as are the reserved values 28–30 (31,
   * indefinite, is rejected by the caller before we get here).
   */
  argument(ai: number): number | bigint {
    if (ai < 24) return ai;
    if (ai === 24) {
      const v = this.u8();
      if (v < 24) throw this.notShortest(v);
      return v;
    }
    if (ai === 25) {
      this.need(2);
      const v = (this.buf[this.pos]! << 8) | this.buf[this.pos + 1]!;
      this.pos += 2;
      if (v < 0x100) throw this.notShortest(v);
      return v;
    }
    if (ai === 26) {
      this.need(4);
      const v =
        this.buf[this.pos]! * 0x1000000 +
        (this.buf[this.pos + 1]! << 16) +
        (this.buf[this.pos + 2]! << 8) +
        this.buf[this.pos + 3]!;
      this.pos += 4;
      if (v < 0x10000) throw this.notShortest(v);
      return v;
    }
    if (ai === 27) {
      this.need(8);
      let v = 0n;
      for (let i = 0; i < 8; i++)
        v = (v << 8n) | BigInt(this.buf[this.pos + i]!);
      this.pos += 8;
      if (v < 0x100000000n) throw this.notShortest(v);
      return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
    }
    throw new CborDecodeError(
      "malformed",
      `decodeCbor: malformed additional info ${ai}`,
    );
  }

  private notShortest(v: number | bigint): Error {
    return new CborDecodeError(
      "shortest_form",
      `decodeCbor: argument ${v} is not in shortest form (RFC 8949 4.2.1)`,
    );
  }

  /**
   * A container declaring more items than the remaining bytes could hold
   * (every item occupies at least one byte, and a map pair at least two) is
   * rejected before any allocation, so an over-declared length can neither allocate
   * nor be silently truncated.
   */
  private checkDeclaredLength(
    declared: number | bigint,
    itemsEach: number,
    what: string,
  ): number {
    const remaining = BigInt(this.buf.length - this.pos);
    if (BigInt(declared) * BigInt(itemsEach) > remaining) {
      throw new CborDecodeError(
        "truncated",
        `decodeCbor: ${what} declares ${declared} but only ${remaining} byte(s) remain`,
      );
    }
    return Number(declared);
  }

  /**
   * Half-precision (RFC 8949 §3.3, ai=25). A half is already the shortest
   * float width, so the only non-preferred half is a NaN whose payload is not
   * `7e00`: D6 allows NaN only as `f9 7e00`.
   */
  private float16(): number {
    const b = this.bytes(2);
    const half = (b[0]! << 8) | b[1]!;
    const exponent = (half >> 10) & 0x1f;
    const fraction = half & 0x3ff;
    if (exponent === 0x1f && fraction !== 0 && half !== 0x7e00) {
      throw notPreferredFloat(
        `NaN payload f9${half.toString(16).padStart(4, "0")}`,
        "f97e00",
      );
    }
    const sign = half & 0x8000 ? -1 : 1;
    if (exponent === 0) return sign * fraction * 2 ** -24;
    if (exponent === 0x1f) return fraction ? NaN : sign * Infinity;
    return sign * (fraction + 1024) * 2 ** (exponent - 25);
  }

  /**
   * Single-precision (ai=26). Accepted only when the value is not exactly
   * representable as a half and is not NaN.
   */
  private float32(): number {
    const v = new DataView(this.bytes(4).buffer).getFloat32(0);
    if (Number.isNaN(v)) throw notPreferredFloat("NaN as fa", "f97e00");
    if (isFloat16Exact(v)) throw notPreferredFloat(`single ${v}`, "half (f9)");
    return v;
  }

  /**
   * Double-precision (ai=27). Accepted only when the value is exactly
   * representable in neither half nor single, and is not NaN.
   */
  private float64(): number {
    const v = new DataView(this.bytes(8).buffer).getFloat64(0);
    if (Number.isNaN(v)) throw notPreferredFloat("NaN as fb", "f97e00");
    if (isFloat16Exact(v)) throw notPreferredFloat(`double ${v}`, "half (f9)");
    if (Math.fround(v) === v) {
      throw notPreferredFloat(`double ${v}`, "single (fa)");
    }
    return v;
  }

  value(depth: number): unknown {
    if (depth > MAX_NESTING_DEPTH) {
      throw new CborDecodeError(
        "nesting_too_deep",
        `decodeCbor: nesting deeper than ${MAX_NESTING_DEPTH}`,
      );
    }
    const ib = this.u8();
    const major = ib >> 5;
    const ai = ib & 0x1f;
    if (ai === 31) {
      // Strings, arrays and maps have an indefinite-length form, which the
      // profile refuses; on any other major type ai 31 is not well formed.
      throw major >= 2 && major <= 5
        ? new CborDecodeError(
            "indefinite_length",
            "decodeCbor: indefinite lengths not allowed",
          )
        : new CborDecodeError(
            "malformed",
            major === 7
              ? "decodeCbor: break code (0xff) is not a well-formed item"
              : `decodeCbor: additional info 31 on major type ${major}`,
          );
    }

    switch (major) {
      case 0: // unsigned int
        return this.argument(ai);
      case 1: {
        // negative int: -1 - n
        const n = this.argument(ai);
        return typeof n === "bigint" ? -1n - n : -1 - n;
      }
      case 2: {
        // byte string; a length beyond the remaining bytes throws in bytes()
        const len = Number(this.argument(ai));
        return this.bytes(len);
      }
      case 3: {
        // text string
        const len = Number(this.argument(ai));
        return decodeUtf8(this.bytes(len));
      }
      case 4: {
        // array
        const len = this.checkDeclaredLength(this.argument(ai), 1, "array");
        const out: unknown[] = new Array(len);
        for (let i = 0; i < len; i++) out[i] = this.value(depth + 1);
        return out;
      }
      case 5:
        return this.map(ai, depth);
      case 6: {
        // tag: any number, its content checked as an item, not interpreted
        const tag = Number(this.argument(ai));
        return new CborTag(tag, this.value(depth + 1));
      }
      case 7: {
        if (ai < 20) return new CborSimple(ai);
        switch (ai) {
          case 20:
            return false;
          case 21:
            return true;
          case 22:
            return null;
          case 23:
            // `undefined` is a well-formed simple value (D6.3).
            return new CborSimple(23);
          case 24: {
            // Two-byte simple value: 32–255 only; 0–31 in this form are not
            // well formed (RFC 8949 §3.3).
            const v = this.u8();
            if (v < 32) {
              throw new CborDecodeError(
                "malformed",
                `decodeCbor: two-byte simple value ${v} below 32 is malformed`,
              );
            }
            return new CborSimple(v);
          }
          case 25:
            return new CborFloat(this.float16());
          case 26:
            return new CborFloat(this.float32());
          case 27:
            return new CborFloat(this.float64());
          default:
            // 28–30 are reserved and not well formed.
            throw new CborDecodeError(
              "malformed",
              `decodeCbor: malformed additional info ${ai} (major type 7)`,
            );
        }
      }
      default:
        throw new CborDecodeError(
          "malformed",
          `decodeCbor: unsupported major type ${major}`,
        );
    }
  }

  /**
   * Decode a map whose head byte has been read. Keys may be any item; each
   * must follow the previous one in bytewise order ({@link checkKeyOrder}).
   */
  private map(ai: number, depth: number): Map<unknown, unknown> {
    const pairs = this.checkDeclaredLength(this.argument(ai), 2, "map");
    const m = new Map<unknown, unknown>();
    let previousKey: Uint8Array | null = null;
    for (let i = 0; i < pairs; i++) {
      const keyStart = this.pos;
      const key = this.value(depth + 1);
      const keyBytes = this.buf.subarray(keyStart, this.pos);
      checkKeyOrder(previousKey, keyBytes, key);
      previousKey = keyBytes;
      m.set(key, this.value(depth + 1));
    }
    return m;
  }

  /**
   * Read the head of a definite-length map and return its pair count, for a
   * caller that reads the pairs itself.
   *
   * @throws `malformed` when the next item is not a map
   */
  mapHead(): number {
    const ib = this.u8();
    const major = ib >> 5;
    const ai = ib & 0x1f;
    if (major !== 5) {
      throw new CborDecodeError("malformed", "decodeCbor: expected a map");
    }
    if (ai === 31) {
      throw new CborDecodeError(
        "indefinite_length",
        "decodeCbor: indefinite lengths not allowed",
      );
    }
    return this.checkDeclaredLength(this.argument(ai), 2, "map");
  }

  /** @throws `trailing_bytes` unless the item consumed the whole input */
  end(): void {
    if (this.pos !== this.buf.length) {
      throw new CborDecodeError(
        "trailing_bytes",
        `decodeCbor: ${this.buf.length - this.pos} trailing byte(s) after item`,
      );
    }
  }
}

/**
 * Require `keyBytes` to follow `previousKey` strictly in bytewise order
 * (RFC 8949 §4.2.1). The order makes any duplicate keys adjacent, so an equal
 * neighbour is a duplicate.
 *
 * @throws `duplicate_key` or `key_order`
 */
export function checkKeyOrder(
  previousKey: Uint8Array | null,
  keyBytes: Uint8Array,
  key: unknown,
): void {
  if (previousKey === null) return;
  const order = compareCanonicalKeys(previousKey, keyBytes);
  if (order === 0) {
    throw new CborDecodeError(
      "duplicate_key",
      `decodeCbor: duplicate map key ${describeKey(key)}`,
    );
  }
  if (order > 0) {
    throw new CborDecodeError(
      "key_order",
      `decodeCbor: map key ${describeKey(key)} is out of canonical order (bytewise, RFC 8949 4.2.1)`,
    );
  }
}

/**
 * A float is well formed in any width, but only one width is *preferred*
 * (RFC 8949 §4.2.2): the shortest one that represents the value exactly.
 * D6 requires it, so a single or double that has a shorter exact form is
 * rejected.
 */
function notPreferredFloat(got: string, want: string): Error {
  return new CborDecodeError(
    "shortest_form",
    `decodeCbor: float ${got} is not in shortest form; it re-encodes as ${want} (RFC 8949 4.2.2)`,
  );
}

/**
 * Is `v` exactly representable as an IEEE 754 binary16 (half)?
 *
 * ±0 and ±Inf are. A finite non-zero magnitude is iff it is a whole multiple
 * of the half's mantissa step at its exponent and within the half's range:
 * normals have exponents -14..15 with a 10-bit mantissa (step 2^(e-10)),
 * subnormals step by 2^-24 down to the smallest half subnormal 2^-24, and the
 * largest finite half is 65504. `%` on doubles is exact and the step is a
 * power of two, so the multiple test is exact — no rounding round-trip.
 *
 * NaN is handled by the callers (every NaN re-encodes as `f9 7e00`).
 */
function isFloat16Exact(v: number): boolean {
  if (v === 0) return true; // +0 and -0 both encode as a half
  if (!Number.isFinite(v)) return true; // ±Inf encode as f97c00 / f9fc00
  const a = Math.abs(v);
  if (a > 65504) return false; // beyond the largest finite half
  if (a < 2 ** -24) return false; // below the smallest half subnormal
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, a);
  // Unbiased binary64 exponent. `a >= 2^-24` above, so `a` is never a
  // binary64 subnormal and the biased field is never 0 here.
  const exponent = ((view.getUint32(0) >>> 20) & 0x7ff) - 1023;
  const step = exponent >= -14 ? 2 ** (exponent - 10) : 2 ** -24;
  return a % step === 0;
}

/**
 * Decode a text string's bytes, which must be valid UTF-8 (RFC 8949 §3.1).
 * A leading byte order mark is kept: stripping it would decode `"\uFEFFa"`
 * and `"a"`, two distinct keys, to one `Map` key.
 */
function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new CborDecodeError(
      "invalid_utf8",
      "decodeCbor: text string is not valid UTF-8",
    );
  }
}

function describeKey(key: unknown): string {
  return typeof key === "string" ? JSON.stringify(key) : String(key);
}

/**
 * Decode a single CBOR item from `bytes` under the ADR-0072 D6 profile (see
 * the module doc).
 *
 * @param bytes - Deterministically encoded CBOR
 * @returns Decoded value (Map for maps, Uint8Array for bstr, CborTag for tags,
 *   CborSimple for the simple values 0–19, 23 and 32–255, CborFloat for a
 *   float in its shortest exact width)
 * @throws {@link CborDecodeError} on any encoding the profile refuses
 */
export function decodeCborDeterministic(bytes: Uint8Array): unknown {
  const r = new CborReader(bytes);
  const v = r.value(0);
  r.end();
  return v;
}

/**
 * Decode a CBOR item, unwrapping a leading COSE tag (18 = COSE_Sign1, 98 =
 * COSE_Sign) if present. Convenience for COSE call sites.
 */
export function decodeCborUnwrapCose(bytes: Uint8Array): unknown {
  const v = decodeCborDeterministic(bytes);
  if (v instanceof CborTag && (v.tag === 18 || v.tag === 98)) return v.value;
  return v;
}
