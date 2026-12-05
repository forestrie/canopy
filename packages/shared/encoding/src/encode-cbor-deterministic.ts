/**
 * General-purpose deterministic CBOR writer for the Forestrie wire profile.
 *
 * The single canonical encoder for `@forestrie/encoding`: definite lengths,
 * shortest-form heads, canonically ordered map keys, **no tags**. Replaces
 * `cbor-x` everywhere on the wire — cbor-x tags every `Uint8Array` (tag 64)
 * and `Map` (tag 259), emits non-shortest lengths and 8-byte bignums, and its
 * output differs by runtime (Workers vs node). Strict COSE/SCITT decoders and
 * Go fxamacker reject all of that. See
 * status-2607-03-remove-cbor-x-for-scitt-cose-canonicity.
 *
 * Map keys are in RFC 8949 §4.2.1 core deterministic order, bytewise on their
 * encodings, as protocol ADR-0072 D6 requires of every format Forestrie
 * defines or emits. The comparator is {@link compareCanonicalKeys}, shared
 * with {@link ./decode-cbor-deterministic.ts}, so whatever this writer emits
 * its decoder accepts. Nesting stops at the decoder's limit for the same
 * reason.
 *
 * It is the one encoder for grant v0 payloads, requests and responses
 * (grant-codec.ts, encode-grant-request.ts) as well as arbitrary COSE
 * headers / receipts / responses. Its heads come from the package's one
 * head writer ({@link ./cbor-head.ts}), which byte-by-byte emitters that
 * cannot build a value tree call directly.
 *
 * Supported value types: unsigned + negative integers (`number` | `bigint`),
 * `boolean`, `null`, byte strings (`Uint8Array` | `ArrayBuffer`), text strings
 * (`string`), arrays, integer/text-keyed maps (`Map`), and plain objects
 * (encoded as canonical text-keyed maps with `undefined` properties skipped,
 * matching Go `map[string]any` — a deliberate divergence from cbor-x, which
 * emits CBOR `undefined` (0xf7)). Non-integer numbers, `undefined` at the top
 * level, duplicate map keys, and any other type throw rather than emitting
 * silently-wrong bytes.
 */

import { compareCanonicalKeys } from "./canonical-key-order.js";
import {
  encodeHead,
  MAJOR_ARRAY,
  MAJOR_BSTR,
  MAJOR_MAP,
  MAJOR_NINT,
  MAJOR_TSTR,
  MAJOR_UINT,
} from "./cbor-head.js";
import { concatByteList, concatBytes } from "./concat-bytes.js";
import { MAX_NESTING_DEPTH } from "./decode-cbor-deterministic.js";

/**
 * The nesting limit the decoder enforces ({@link MAX_NESTING_DEPTH}), so this
 * writer never emits bytes its own decoder refuses. It also stops cyclic
 * input.
 */
const MAX_DEPTH = MAX_NESTING_DEPTH;

/** Encode a JS integer (number or bigint) as CBOR major type 0 or 1. */
function encodeInteger(v: number | bigint): Uint8Array {
  if (typeof v === "number" && !Number.isInteger(v)) {
    throw new Error(`encodeCborDeterministic: non-integer number ${v}`);
  }
  const n = typeof v === "bigint" ? v : BigInt(v);
  if (n >= 0n) return encodeHead(MAJOR_UINT, n);
  return encodeHead(MAJOR_NINT, -1n - n);
}

/**
 * Serialize a value as canonical (RFC 8949 §4.2) CBOR.
 *
 * @param value - Integer, boolean, null, byte string, text string, array, Map,
 *   or plain object (see module doc for the full supported set)
 * @returns Deterministic CBOR bytes (definite lengths, canonically
 *   ordered map keys, no tags)
 * @throws On non-integer numbers, `undefined`, functions, symbols, non-string
 *   map keys, duplicate map keys, or nesting deeper than {@link MAX_DEPTH}
 */
export function encodeCborDeterministic(value: unknown): Uint8Array {
  return encodeValue(value, 0);
}

function encodeValue(value: unknown, depth: number): Uint8Array {
  if (depth > MAX_DEPTH) {
    throw new Error(`encodeCborDeterministic: nesting exceeds ${MAX_DEPTH}`);
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return encodeInteger(value);
  }
  if (typeof value === "boolean") {
    return new Uint8Array([value ? 0xf5 : 0xf4]); // major 7: true / false
  }
  if (value === null) {
    return new Uint8Array([0xf6]); // major 7: null
  }
  if (value instanceof Uint8Array) {
    return concatBytes(encodeHead(MAJOR_BSTR, value.length), value);
  }
  if (value instanceof ArrayBuffer) {
    const bytes = new Uint8Array(value);
    return concatBytes(encodeHead(MAJOR_BSTR, bytes.length), bytes);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concatBytes(encodeHead(MAJOR_TSTR, bytes.length), bytes);
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => encodeValue(v, depth + 1));
    return concatByteList([encodeHead(MAJOR_ARRAY, value.length), ...items]);
  }
  if (value instanceof Map) {
    return encodeMap(value.entries(), depth);
  }
  if (typeof value === "object") {
    // Plain object → canonical text-keyed map; skip undefined-valued props.
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    return encodeMap(entries[Symbol.iterator](), depth);
  }
  throw new Error(
    `encodeCborDeterministic: unsupported value type ${typeof value}`,
  );
}

/**
 * Encode map entries with keys in bytewise order ({@link
 * compareCanonicalKeys}, RFC 8949 §4.2.1), the order this package's decoder
 * enforces on read. Rejects duplicate
 * encoded keys (RFC 8949 §4.2: a map must not have duplicate keys) — e.g. a
 * `Map` mixing `1` and `1n`.
 */
function encodeMap(
  entries: Iterable<[unknown, unknown]>,
  depth: number,
): Uint8Array {
  const encoded = Array.from(entries).map(([k, v]) => {
    if (
      typeof k !== "number" &&
      typeof k !== "bigint" &&
      typeof k !== "string"
    ) {
      throw new Error(
        `encodeCborDeterministic: unsupported map key type ${typeof k}`,
      );
    }
    return {
      keyBytes: encodeValue(k, depth + 1),
      valueBytes: encodeValue(v, depth + 1),
    };
  });
  encoded.sort((a, b) => compareCanonicalKeys(a.keyBytes, b.keyBytes));
  for (let i = 1; i < encoded.length; i++) {
    if (
      compareCanonicalKeys(encoded[i - 1]!.keyBytes, encoded[i]!.keyBytes) === 0
    ) {
      throw new Error("encodeCborDeterministic: duplicate map key");
    }
  }
  const chunks: Uint8Array[] = [encodeHead(MAJOR_MAP, encoded.length)];
  for (const e of encoded) chunks.push(e.keyBytes, e.valueBytes);
  return concatByteList(chunks);
}
