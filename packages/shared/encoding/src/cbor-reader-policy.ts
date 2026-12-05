/**
 * What the one CBOR walker ({@link ./walk-cbor-item.ts}) checks, as a
 * policy, and the two policies this package reads with. The rules a policy
 * leaves out are the ones its format does not have; the reasons are the
 * caller's, through {@link CborReaderPolicy.fault}.
 *
 * | Policy | heads | indefinite | counts, key order | UTF-8 | floats | depth |
 * |---|---|---|---|---|---|---|
 * | {@link D6_POLICY} (ADR-0072 D6) | shortest | refused | checked | fatal | preferred | 16 |
 * | {@link STEP_OVER_POLICY} (ADR-0075 D1) | any | allowed | not checked | lax | any | 16 |
 * | V33 (receipt-verify) | any | allowed | not checked | fatal | any | 16 |
 * | D2 envelope (receipt-verify) | shortest | refused | not checked | not read | any | none |
 *
 * Every policy refuses what is not well formed (RFC 8949 Appendix C):
 * reserved additional information, an indefinite length on a major type
 * without one, a break outside an indefinite item, a two-byte simple value
 * below 32, a bad chunk, and truncation.
 */
import { CborDecodeError } from "./cbor-decode-error.js";
import type { CborTag } from "./cbor-tag.js";

/**
 * A well-formedness or profile fault the walker finds, or, for a caller
 * reading one item that fills its input, `trailing_bytes`.
 */
export type CborFault =
  | "truncated"
  | "trailing_bytes"
  | "malformed"
  | "shortest_form"
  | "indefinite_length"
  | "key_order"
  | "duplicate_key"
  | "nesting_too_deep";

/** The rules one reading of CBOR applies. */
export type CborReaderPolicy = {
  /** Heads of major types 0 to 6 in shortest form (RFC 8949 §4.2.1). */
  readonly shortestHeads: boolean;
  /** Indefinite-length strings, arrays and maps are read, not refused. */
  readonly indefinite: boolean;
  /** A declared count the bytes left cannot hold is `truncated` up front. */
  readonly checkCounts: boolean;
  /** Map keys strictly increase bytewise, so none repeats. */
  readonly keyOrder: boolean;
  /** Text is valid UTF-8 (fatal), decoded with U+FFFD (lax), or not read. */
  readonly utf8: "fatal" | "lax" | "skip";
  /** A float is in the shortest width that holds its value, NaN `f97e00`. */
  readonly preferredFloats: boolean;
  /** The deepest an item may sit; the walked item is depth 0. */
  readonly maxDepth: number;
  /**
   * A tag's value is a {@link CborTag}, or its content with the tag dropped
   * (a dropped tag adds no depth).
   */
  readonly tags: "wrap" | "strip";
  /**
   * A definite-length byte string's value is a view onto the input rather
   * than a copy, for a reader that keeps the input alive and would
   * otherwise double what many small strings cost. Default: a copy.
   */
  readonly viewBytes?: boolean;
  /** Build the item's value, or only find where it ends. */
  readonly emit: "value" | "span";
  /** The caller's error for a fault. */
  readonly fault: (kind: CborFault, detail: string) => Error;
};

/**
 * How deep arrays, maps and tags may nest: an item deeper than this is
 * rejected with `nesting_too_deep`. The top item is depth 0; a container's
 * items and a tag's content sit one level below it. Sixteen is ADR-0072 D6's
 * limit below a protected-header label's value, and every Forestrie format
 * nests far less.
 */
export const MAX_NESTING_DEPTH = 16;

/** ADR-0072 D6: core deterministic encoding, for every format Forestrie defines. */
export const D6_POLICY: CborReaderPolicy = {
  shortestHeads: true,
  indefinite: false,
  checkCounts: true,
  keyOrder: true,
  utf8: "fatal",
  preferredFloats: true,
  maxDepth: MAX_NESTING_DEPTH,
  tags: "wrap",
  emit: "value",
  fault: (kind, detail) => new CborDecodeError(kind, `decodeCbor: ${detail}`),
};

/**
 * ADR-0075 D1: a receipt protected-header value, stepped over. Only
 * well-formedness and depth; text decodes without a UTF-8 check and a map's
 * repeated key keeps its last value.
 */
export const STEP_OVER_POLICY: CborReaderPolicy = {
  shortestHeads: false,
  indefinite: true,
  checkCounts: false,
  keyOrder: false,
  utf8: "lax",
  preferredFloats: false,
  maxDepth: MAX_NESTING_DEPTH,
  tags: "wrap",
  emit: "value",
  fault: (kind, detail) =>
    new CborDecodeError(kind, `decodeProtectedHeader: ${detail}`),
};
