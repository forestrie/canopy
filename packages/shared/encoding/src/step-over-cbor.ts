/**
 * The skip of [protocol ADR-0075](https://github.com/forestrie/protocol/blob/main/adr/adr-0075-receipt-header-values-are-stepped-over.md)
 * D1: the walk over the value of a receipt's protected-header label.
 *
 * It checks a value for well-formedness (RFC 8949 Appendix C, indefinite
 * lengths and the break code included) and for nesting at most
 * {@link MAX_NESTING_DEPTH} deep, and checks nothing else: no shortest-form
 * heads, definite lengths, key order, duplicate keys, float forms, simple
 * values or UTF-8. It is separate from {@link CborReader}, which keeps the
 * core deterministic rule for proof structures, the envelope and statements
 * (ADR-0075 D4).
 *
 * The walk also returns the item it stepped over, decoded by value, so the
 * caller can read `alg`, `vds`, `tree-size-2` and `crit` whatever their
 * encoding (D3). Text decodes without a UTF-8 check, and a map's repeated
 * key keeps its last value.
 *
 * Depth counts items: the value is depth 0, an array or map or tag's items
 * sit one below it, and an indefinite array or map counts as its definite
 * form does. The chunks of an indefinite string add no depth. A break is not
 * an item, so the break of an empty indefinite container at depth 16 is
 * accepted.
 */
import {
  CborDecodeError,
  CborFloat,
  CborReader,
  CborSimple,
  CborTag,
  MAX_NESTING_DEPTH,
} from "./decode-cbor-deterministic.js";

const BREAK = 0xff;

/** Steps over items from a position of a {@link CborReader}'s buffer. */
export class CborStepper extends CborReader {
  /** @returns the next byte, without consuming it */
  private peek(): number {
    if (this.pos >= this.buf.length) throw truncated();
    return this.buf[this.pos]!;
  }

  /** The head argument for `ai` in any form: no shortest-form check. */
  private looseArgument(ai: number, major: number): number | bigint {
    if (ai < 24) return ai;
    const width =
      ai === 24 ? 1 : ai === 25 ? 2 : ai === 26 ? 4 : ai === 27 ? 8 : 0;
    if (width === 0)
      throw malformed(`additional info ${ai} on major type ${major}`);
    if (this.pos + width > this.buf.length) throw truncated();
    let v = 0n;
    for (let i = 0; i < width; i++)
      v = (v << 8n) | BigInt(this.buf[this.pos + i]!);
    this.pos += width;
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
  }

  /**
   * Read the head of the header's definite-length map and return its pair
   * count. As {@link CborReader.mapHead}, but the count is not checked
   * against the bytes left, so a defect within the pairs gives its own reason.
   *
   * @throws `malformed`, `indefinite_length`, `shortest_form` or `truncated`
   */
  headerMapHead(): number {
    const ib = this.u8();
    const ai = ib & 0x1f;
    if (ib >> 5 !== 5) throw malformed("expected a map");
    if (ai === 31) {
      throw new CborDecodeError(
        "indefinite_length",
        "decodeProtectedHeader: indefinite lengths not allowed",
      );
    }
    return Number(this.argument(ai));
  }

  /** A declared length that the remaining bytes cannot hold is `truncated`. */
  private length(n: number | bigint, itemsEach: number): number {
    if (BigInt(n) * BigInt(itemsEach) > BigInt(this.buf.length - this.pos)) {
      throw truncated();
    }
    return Number(n);
  }

  /**
   * Step over the item at the position, `depth` levels below the label's
   * value, and return it decoded by value.
   *
   * @throws `nesting_too_deep`, `malformed` or `truncated`
   */
  step(depth: number): unknown {
    if (depth > MAX_NESTING_DEPTH) {
      throw new CborDecodeError(
        "nesting_too_deep",
        `decodeProtectedHeader: nesting deeper than ${MAX_NESTING_DEPTH}`,
      );
    }
    const ib = this.u8();
    const major = ib >> 5;
    const ai = ib & 0x1f;
    if (major === 7) return this.simpleOrFloat(ai);
    if (ai === 31) {
      if (major === 2 || major === 3) return this.chunks(major);
      if (major === 4) return this.indefiniteArray(depth);
      if (major === 5) return this.indefiniteMap(depth);
      throw malformed(`additional info 31 on major type ${major}`);
    }
    const arg = this.looseArgument(ai, major);
    switch (major) {
      case 0:
        return arg;
      case 1:
        return typeof arg === "bigint" ? -1n - arg : -1 - arg;
      case 2:
        return this.bytes(this.length(arg, 1));
      case 3:
        return decodeText(this.bytes(this.length(arg, 1)));
      case 4: {
        // No check of the count against the bytes left: each item takes at
        // least one byte, so the loop ends at the header's end, and a defect
        // before it gives its own reason, as the reference does.
        const out: unknown[] = [];
        for (let n = Number(arg); n > 0; n--) out.push(this.step(depth + 1));
        return out;
      }
      case 5: {
        const out = new Map<unknown, unknown>();
        for (let n = 2 * Number(arg); n > 0; n -= 2) {
          const key = this.step(depth + 1);
          out.set(key, this.step(depth + 1));
        }
        return out;
      }
      default:
        return new CborTag(Number(arg), this.step(depth + 1));
    }
  }

  /** The chunks of an indefinite string of `major`, to its break. */
  private chunks(major: number): Uint8Array | string {
    const parts: Uint8Array[] = [];
    for (;;) {
      const ib = this.peek();
      if (ib === BREAK) {
        this.pos++;
        break;
      }
      // The chunk's type and form come from its first byte, before its head.
      if (ib >> 5 !== major || (ib & 0x1f) === 31) {
        throw malformed(
          "a chunk is not a definite-length string of the same type",
        );
      }
      this.pos++;
      parts.push(
        this.bytes(this.length(this.looseArgument(ib & 0x1f, major), 1)),
      );
    }
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return major === 2 ? all : decodeText(all);
  }

  private indefiniteArray(depth: number): unknown[] {
    const out: unknown[] = [];
    while (this.peek() !== BREAK) out.push(this.step(depth + 1));
    this.pos++;
    return out;
  }

  private indefiniteMap(depth: number): Map<unknown, unknown> {
    const out = new Map<unknown, unknown>();
    while (this.peek() !== BREAK) {
      const key = this.step(depth + 1);
      if (this.peek() === BREAK)
        throw malformed("a map has an odd number of items");
      out.set(key, this.step(depth + 1));
    }
    this.pos++;
    return out;
  }

  private simpleOrFloat(ai: number): unknown {
    if (ai < 20) return new CborSimple(ai);
    switch (ai) {
      case 20:
        return false;
      case 21:
        return true;
      case 22:
        return null;
      case 23:
        return new CborSimple(23);
      case 24: {
        const v = this.u8();
        if (v < 32) throw malformed(`two-byte simple value ${v} below 32`);
        return new CborSimple(v);
      }
      case 25: {
        const half = (this.u8() << 8) | this.u8();
        const exponent = (half >> 10) & 0x1f;
        const fraction = half & 0x3ff;
        const sign = half & 0x8000 ? -1 : 1;
        if (exponent === 0) return new CborFloat(sign * fraction * 2 ** -24);
        if (exponent === 0x1f)
          return new CborFloat(fraction ? NaN : sign * Infinity);
        return new CborFloat(sign * (fraction + 1024) * 2 ** (exponent - 25));
      }
      case 26:
        return new CborFloat(new DataView(this.bytes(4).buffer).getFloat32(0));
      case 27:
        return new CborFloat(new DataView(this.bytes(8).buffer).getFloat64(0));
      case 31:
        throw malformed("a break with no open indefinite item");
      default:
        throw malformed(`additional info ${ai} on major type 7`);
    }
  }
}

/** Text without a UTF-8 check: an invalid sequence decodes to U+FFFD. */
export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(
    bytes,
  );
}

function malformed(what: string): CborDecodeError {
  return new CborDecodeError("malformed", `decodeProtectedHeader: ${what}`);
}

function truncated(): CborDecodeError {
  return new CborDecodeError(
    "truncated",
    "decodeProtectedHeader: unexpected end of header",
  );
}
