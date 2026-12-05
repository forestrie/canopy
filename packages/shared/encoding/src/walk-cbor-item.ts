/**
 * The one CBOR item walker. Every reader of CBOR in canopy walks items here,
 * under a {@link CborReaderPolicy} that says which rules its format has: the
 * D6 decoder, the ADR-0075 receipt-header step-over, and receipt-verify's
 * V33 protected-header walk and D2 envelope skip.
 *
 * The walk is iterative, with an explicit stack of the containers and tags
 * it is inside, so a policy with no depth bound (the envelope's) walks any
 * nesting the bytes hold without growing the call stack.
 *
 * Depth counts items: the walked item is at `depth`, an array's or map's
 * items and a wrapped tag's content one below (a stripped tag adds none). The chunks of an indefinite string
 * add no depth, and a break is not an item, so the break of an empty
 * indefinite container at the deepest level is accepted.
 */
import { compareCanonicalKeys } from "./canonical-key-order.js";
import { CborFloat } from "./cbor-float.js";
import type { CborReaderPolicy } from "./cbor-reader-policy.js";
import { CborSimple } from "./cbor-simple.js";
import { CborTag } from "./cbor-tag.js";
import { concatByteList } from "./concat-bytes.js";
import { decodeFloat16 } from "./float16.js";
import { readCborHead, type CborHead } from "./read-cbor-head.js";

/** An item walked: where it ends and, under `emit: "value"`, its value. */
export interface CborItem {
  readonly end: number;
  readonly value: unknown;
}

const BREAK = 0xff;

/** A container or tag the walk is inside; `left` is null when indefinite. */
type Frame =
  | { kind: "tag"; tag: number }
  | { kind: "array"; left: bigint | null; out: unknown[] }
  | {
      kind: "map";
      left: bigint | null;
      out: Map<unknown, unknown>;
      key: unknown;
      hasKey: boolean;
      keyStart: number;
      previousKey: Uint8Array | null;
    };

/**
 * Walk the item at `start` under `policy`.
 *
 * Values: a map is a `Map` (keys as decoded), a byte string a fresh
 * `Uint8Array` (a view onto `buf` under `viewBytes`), an integer a `number` when safe else a `bigint`, a tag a
 * {@link CborTag}, a simple value other than false/true/null a
 * {@link CborSimple}, a float a {@link CborFloat}.
 *
 * @param depth - the depth the walked item sits at
 * @throws the policy's fault for the first rule the item breaks
 */
export function walkCborItem(
  buf: Uint8Array,
  start: number,
  depth: number,
  policy: CborReaderPolicy,
): CborItem {
  const p = policy;
  if (
    p.emit === "span" &&
    !p.indefinite &&
    !p.keyOrder &&
    p.maxDepth === Infinity
  ) {
    return skipCborItem(buf, start, p);
  }
  const keep = p.emit === "value";
  const frames: Frame[] = [];
  let pos = start;
  // A stripped tag pushes no frame, so a break right after one must not
  // close the container the tag sits in: the tag's content is missing.
  let afterStrippedTag = false;
  for (;;) {
    const top = frames[frames.length - 1];
    let value: unknown;
    if (
      !afterStrippedTag &&
      top !== undefined &&
      top.kind !== "tag" &&
      top.left === null &&
      peek(buf, pos, p) === BREAK
    ) {
      if (top.kind === "map" && top.hasKey) {
        throw p.fault("malformed", "a map has an odd number of items");
      }
      pos += 1;
      frames.pop();
      value = top.out;
    } else {
      if (top?.kind === "map" && !top.hasKey) top.keyStart = pos;
      if (depth + frames.length > p.maxDepth) {
        throw p.fault("nesting_too_deep", `nesting deeper than ${p.maxDepth}`);
      }
      const h = readCborHead(buf, pos, p);
      pos = h.end;
      afterStrippedTag = false;
      if (h.major === 4 || h.major === 5) {
        if (h.arg !== null && p.checkCounts) checkCount(buf, pos, h, p);
        if (h.arg === 0n) {
          value = h.major === 4 ? [] : new Map();
        } else {
          frames.push(
            h.major === 4
              ? { kind: "array", left: h.arg, out: [] }
              : {
                  kind: "map",
                  left: h.arg,
                  out: new Map(),
                  key: undefined,
                  hasKey: false,
                  keyStart: pos,
                  previousKey: null,
                },
          );
          continue;
        }
      } else if (h.major === 6) {
        // A stripped tag changes nothing, so it adds neither depth nor
        // memory; only a wrapped one is a frame.
        if (p.tags === "strip") afterStrippedTag = true;
        else frames.push({ kind: "tag", tag: Number(h.arg) });
        continue;
      } else if (h.major === 2 || h.major === 3) {
        const s = readString(buf, pos, h, p);
        pos = s.end;
        value = s.value;
      } else if (h.major === 7) {
        value = simpleOrFloat(h, p);
      } else {
        const n = h.arg! <= MAX_SAFE ? Number(h.arg) : h.arg!;
        value = h.major === 0 ? n : typeof n === "bigint" ? -1n - n : -1 - n;
      }
    }
    // Hand the item to the frames it completes, innermost first.
    for (;;) {
      const parent = frames[frames.length - 1];
      if (parent === undefined) {
        return { end: pos, value: keep ? value : undefined };
      }
      if (parent.kind === "tag") {
        frames.pop();
        if (keep && p.tags === "wrap") value = new CborTag(parent.tag, value);
        continue;
      }
      if (parent.kind === "array") {
        if (keep) parent.out.push(value);
      } else if (!parent.hasKey) {
        if (p.keyOrder) {
          const keyBytes = buf.subarray(parent.keyStart, pos);
          checkKeyOrder(parent.previousKey, keyBytes, value, p);
          parent.previousKey = keyBytes;
        }
        parent.key = value;
        parent.hasKey = true;
        break;
      } else {
        if (keep) parent.out.set(parent.key, value);
        parent.hasKey = false;
      }
      if (parent.left === null || --parent.left > 0n) break;
      frames.pop();
      value = parent.out;
    }
  }
}

/**
 * Find where the item at `start` ends in constant memory: a count of the
 * items still to read stands in for the frames. Only for a policy that
 * spans, refuses indefinite lengths, checks no key order and bounds no
 * depth (the envelope's), where nothing is kept per level, so a statement
 * nested to the byte limit costs no more than a flat one.
 */
function skipCborItem(
  buf: Uint8Array,
  start: number,
  p: CborReaderPolicy,
): CborItem {
  let pos = start;
  let pending = 1n;
  while (pending > 0n) {
    const h = readCborHead(buf, pos, p);
    pos = h.end;
    pending -= 1n;
    if (h.major === 4 || h.major === 5) {
      if (p.checkCounts) checkCount(buf, pos, h, p);
      pending += h.major === 4 ? h.arg! : 2n * h.arg!;
    } else if (h.major === 6) {
      pending += 1n;
    } else if (h.major === 2 || h.major === 3) {
      pos = readString(buf, pos, h, p).end;
    } else if (h.major === 7) {
      simpleOrFloat(h, p);
    }
  }
  return { end: pos, value: undefined };
}

/**
 * Require `keyBytes` to follow `previousKey` strictly in bytewise order
 * (RFC 8949 §4.2.1). The order makes any duplicate keys adjacent, so an equal
 * neighbour is a duplicate.
 *
 * @throws the policy's `duplicate_key` or `key_order` fault
 */
export function checkKeyOrder(
  previousKey: Uint8Array | null,
  keyBytes: Uint8Array,
  key: unknown,
  policy: CborReaderPolicy,
): void {
  if (previousKey === null) return;
  const order = compareCanonicalKeys(previousKey, keyBytes);
  if (order === 0) {
    throw policy.fault(
      "duplicate_key",
      `duplicate map key ${describeKey(key)}`,
    );
  }
  if (order > 0) {
    throw policy.fault(
      "key_order",
      `map key ${describeKey(key)} is out of canonical order (bytewise, RFC 8949 4.2.1)`,
    );
  }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * A UTF-8 decoder that keeps text exactly: a leading BOM is part of the
 * string. Built when text is read, never at load: the k6 scripts bundle
 * this package, and k6 has no `TextDecoder`.
 */
function utf8(fatal: boolean): TextDecoder {
  return new TextDecoder("utf-8", { fatal, ignoreBOM: true });
}

/** @throws the policy's `truncated` fault when no byte is left */
function peek(buf: Uint8Array, pos: number, p: CborReaderPolicy): number {
  if (pos >= buf.length) throw p.fault("truncated", "unexpected end of input");
  return buf[pos]!;
}

/**
 * A container declaring more items than the remaining bytes could hold
 * (every item occupies at least one byte, and a map pair at least two) is
 * refused before any allocation.
 */
function checkCount(
  buf: Uint8Array,
  pos: number,
  h: CborHead,
  p: CborReaderPolicy,
): void {
  const remaining = BigInt(buf.length - pos);
  if (h.arg! * (h.major === 5 ? 2n : 1n) > remaining) {
    throw p.fault(
      "truncated",
      `${h.major === 4 ? "array" : "map"} declares ${h.arg} but only ${remaining} byte(s) remain`,
    );
  }
}

/**
 * A byte or text string whose head has been read: definite, or the chunks
 * of an indefinite one to its break. A chunk's type and form come from its
 * first byte, before its head. Under fatal UTF-8 each chunk is checked on
 * its own (RFC 8949 §3.2.3); lax text decodes the chunks joined.
 */
function readString(
  buf: Uint8Array,
  pos: number,
  h: CborHead,
  p: CborReaderPolicy,
): CborItem {
  const parts: Uint8Array[] = [];
  if (h.arg !== null) {
    parts.push(take(buf, pos, h.arg, p));
    pos += Number(h.arg);
  } else {
    for (;;) {
      const b = peek(buf, pos, p);
      if (b === BREAK) {
        pos += 1;
        break;
      }
      if (b >> 5 !== h.major || (b & 0x1f) === 31) {
        throw p.fault(
          "malformed",
          "a chunk is not a definite-length string of the same type",
        );
      }
      const c = readCborHead(buf, pos, p);
      parts.push(take(buf, c.end, c.arg!, p));
      pos = c.end + Number(c.arg);
    }
  }
  if (h.major === 2) {
    if (p.viewBytes && h.arg !== null && p.emit === "value") {
      return { end: pos, value: parts[0] };
    }
    return {
      end: pos,
      value: p.emit === "value" ? concatByteList(parts) : undefined,
    };
  }
  if (p.utf8 === "fatal") {
    const fatal = utf8(true);
    try {
      return {
        end: pos,
        value: parts.map((c) => fatal.decode(c)).join(""),
      };
    } catch {
      throw p.fault("malformed", "text string is not valid UTF-8");
    }
  }
  if (p.utf8 === "lax") {
    return { end: pos, value: utf8(false).decode(concatByteList(parts)) };
  }
  return { end: pos, value: undefined };
}

/** @throws the policy's `truncated` fault when fewer than `n` bytes are left */
function take(
  buf: Uint8Array,
  pos: number,
  n: bigint,
  p: CborReaderPolicy,
): Uint8Array {
  if (BigInt(pos) + n > BigInt(buf.length)) {
    throw p.fault("truncated", "unexpected end of input");
  }
  return buf.subarray(pos, pos + Number(n));
}

/**
 * Major type 7 with a definite head: a simple value or a float. A two-byte
 * simple value below 32 is not well formed (RFC 8949 §3.3) under any
 * policy; the preferred-float rule is D6's.
 */
function simpleOrFloat(h: CborHead, p: CborReaderPolicy): unknown {
  if (h.ai < 20) return new CborSimple(h.ai);
  switch (h.ai) {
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
      const v = Number(h.arg);
      if (v < 32) {
        throw p.fault(
          "malformed",
          `two-byte simple value ${v} below 32 is malformed`,
        );
      }
      return new CborSimple(v);
    }
    case 25:
      return new CborFloat(float16(Number(h.arg), p));
    case 26:
      return new CborFloat(float32(Number(h.arg), p));
    default:
      return new CborFloat(float64(h.arg!, p));
  }
}

/**
 * Half precision. A half is already the shortest width, so the only
 * non-preferred half is a NaN whose payload is not `7e00`.
 */
function float16(half: number, p: CborReaderPolicy): number {
  const exponent = (half >> 10) & 0x1f;
  const fraction = half & 0x3ff;
  if (
    p.preferredFloats &&
    exponent === 0x1f &&
    fraction !== 0 &&
    half !== 0x7e00
  ) {
    throw notPreferredFloat(
      `NaN payload f9${half.toString(16).padStart(4, "0")}`,
      "f97e00",
      p,
    );
  }
  return decodeFloat16(half);
}

/** Single precision: preferred only when no half holds it and not NaN. */
function float32(bits: number, p: CborReaderPolicy): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, bits);
  const v = view.getFloat32(0);
  if (p.preferredFloats) {
    if (Number.isNaN(v)) throw notPreferredFloat("NaN as fa", "f97e00", p);
    if (isFloat16Exact(v)) {
      throw notPreferredFloat(`single ${v}`, "half (f9)", p);
    }
  }
  return v;
}

/** Double precision: preferred only when no half or single holds it. */
function float64(bits: bigint, p: CborReaderPolicy): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits);
  const v = view.getFloat64(0);
  if (p.preferredFloats) {
    if (Number.isNaN(v)) throw notPreferredFloat("NaN as fb", "f97e00", p);
    if (isFloat16Exact(v)) {
      throw notPreferredFloat(`double ${v}`, "half (f9)", p);
    }
    if (Math.fround(v) === v) {
      throw notPreferredFloat(`double ${v}`, "single (fa)", p);
    }
  }
  return v;
}

/**
 * A float is well formed in any width, but only one width is preferred
 * (RFC 8949 §4.2.2): the shortest that represents the value exactly.
 */
function notPreferredFloat(
  got: string,
  want: string,
  p: CborReaderPolicy,
): Error {
  return p.fault(
    "shortest_form",
    `float ${got} is not in shortest form; it re-encodes as ${want} (RFC 8949 4.2.2)`,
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
 * power of two, so the multiple test is exact.
 */
function isFloat16Exact(v: number): boolean {
  if (v === 0) return true;
  if (!Number.isFinite(v)) return true;
  const a = Math.abs(v);
  if (a > 65504) return false;
  if (a < 2 ** -24) return false;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, a);
  // `a >= 2^-24`, so `a` is never a binary64 subnormal here.
  const exponent = ((view.getUint32(0) >>> 20) & 0x7ff) - 1023;
  const step = exponent >= -14 ? 2 ** (exponent - 10) : 2 ** -24;
  return a % step === 0;
}

function describeKey(key: unknown): string {
  return typeof key === "string" ? JSON.stringify(key) : String(key);
}
