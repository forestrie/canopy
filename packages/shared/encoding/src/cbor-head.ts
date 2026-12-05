/**
 * The package's one CBOR head writer: a major type and its argument in the
 * shortest form (RFC 8949 §3.1, §4.2.1), over the full uint64 range.
 *
 * Every writer that emits a head goes through it: the value tree writer
 * ({@link ./encode-cbor-deterministic.ts}), the byte and text string
 * writers, the Sig_structure, and the byte-by-byte COSE protected header
 * builder ({@link ./encode-cose-protected.ts}). Copies of this logic each
 * lacked some width (no 4-byte text length, no 8-byte negative integer) and
 * would have written malformed CBOR once an input reached it.
 */

import { UINT64_MAX } from "./uint64.js";

/** CBOR major types (RFC 8949 §3.1). */
export const MAJOR_UINT = 0;
export const MAJOR_NINT = 1;
export const MAJOR_BSTR = 2;
export const MAJOR_TSTR = 3;
export const MAJOR_ARRAY = 4;
export const MAJOR_MAP = 5;

/**
 * Encode a CBOR head in the shortest form.
 *
 * @param major - Major type, 0 to 7
 * @param argument - A non-negative integer up to 2^64-1. An integer
 *   `number` denotes one exact value, so one above 2^53 is written exactly.
 * @returns The head bytes: 1, 2, 3, 5 or 9 of them
 * @throws When `major` is not 0 to 7, or `argument` is negative, not an
 *   integer, or above 2^64-1
 */
export function encodeHead(
  major: number,
  argument: number | bigint,
): Uint8Array {
  const out: number[] = [];
  appendHead(out, major, argument);
  return new Uint8Array(out);
}

/**
 * Append a CBOR head in the shortest form to a byte accumulator, for
 * writers that emit byte by byte. Nothing is appended when it throws.
 *
 * @param out - Byte accumulator
 * @param major - Major type, 0 to 7
 * @param argument - As {@link encodeHead}
 * @throws As {@link encodeHead}
 */
export function appendHead(
  out: number[],
  major: number,
  argument: number | bigint,
): void {
  const mt = majorBits(major);
  const n = headArgument(argument);
  if (n < 24n) {
    out.push(mt | Number(n));
  } else if (n <= 0xffn) {
    out.push(mt | 24, Number(n));
  } else if (n <= 0xffffn) {
    out.push(mt | 25, Number(n >> 8n), Number(n & 0xffn));
  } else if (n <= 0xffffffffn) {
    out.push(mt | 26);
    for (let shift = 24n; shift >= 0n; shift -= 8n) {
      out.push(Number((n >> shift) & 0xffn));
    }
  } else {
    out.push(mt | 27);
    for (let shift = 56n; shift >= 0n; shift -= 8n) {
      out.push(Number((n >> shift) & 0xffn));
    }
  }
}

function majorBits(major: number): number {
  if (!Number.isInteger(major) || major < 0 || major > 7) {
    throw new Error(`CBOR major type must be 0 to 7, got ${major}`);
  }
  return major << 5;
}

function headArgument(argument: number | bigint): bigint {
  if (typeof argument === "number" && !Number.isInteger(argument)) {
    throw new Error(`CBOR head argument must be an integer, got ${argument}`);
  }
  const n = BigInt(argument);
  if (n < 0n) {
    throw new Error(`CBOR head argument must not be negative: ${n}`);
  }
  if (n > UINT64_MAX) {
    throw new Error(`CBOR head argument exceeds the uint64 range: ${n}`);
  }
  return n;
}
