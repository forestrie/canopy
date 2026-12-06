/**
 * The protected-header walk of
 * [protocol ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D6 as
 * [protocol ADR-0075](https://github.com/forestrie/protocol/blob/main/adr/adr-0075-receipt-header-values-are-stepped-over.md)
 * amends it, which every Forestrie verifier applies to a receipt's protected
 * header, of inclusion or of consistency.
 *
 * - **The map and its labels are strict (ADR-0075 D2).** The header's major
 *   type is checked from its first byte: not a map is `malformed`. The map
 *   head is definite and in shortest form, the labels strictly increase in
 *   bytewise order (so none repeats), and the map fills the byte string. A
 *   label's major type is checked before its head: an integer within int64
 *   or a text string, else `label_type`. A text label has a definite length
 *   and is not checked as UTF-8. A zero-length header is the empty map.
 * - **A value is stepped over (D1).** Every label's value is checked only
 *   for well-formedness and nesting at most 16 deep
 *   ({@link STEP_OVER_POLICY}): no shortest-form, definite-length,
 *   key-order, float or UTF-8 check.
 * - **A value read is read by value (D3).** `alg`, `vds`, `tree-size-2` and
 *   `crit` are returned as their decoded values whatever their encoding;
 *   the callers apply the type rules. `crit`, if present, is a non-empty
 *   array of labels (definite or indefinite length), each integer in it
 *   present in the header; one the caller does not implement, or any text
 *   string, is `crit_unsupported`, a text string without being compared.
 *
 * Only the two receipt readers call this ({@link readProtectedTreeSize2},
 * `readProtectedAlg`); the deterministic decoder other callers use is
 * unchanged (D4).
 *
 * The shared vectors pin every rule: the `protected_headers` rows of
 * [checkpoint-receipt-kat39.json](https://github.com/forestrie/protocol/blob/main/vectors/checkpoint-receipt-format.md).
 * Comparing `vds` (D7) is the verifier's, against its trusted value.
 */
import { CborDecodeError } from "./cbor-decode-error.js";
import {
  D6_POLICY,
  STEP_OVER_POLICY,
  type CborReaderPolicy,
} from "./cbor-reader-policy.js";
import { COSE_LABEL_CRIT } from "./cose-labels.js";
import { readCborHead } from "./read-cbor-head.js";
import {
  checkKeyOrder,
  walkCborItem,
  type CborItem,
} from "./walk-cbor-item.js";

/** A COSE header label: an integer or a text string (RFC 9052 §3). */
export type CoseLabel = number | bigint | string;

/**
 * The map head and labels (D2): D6's rules, but a text label is read
 * without a UTF-8 check.
 */
const HEADER_POLICY: CborReaderPolicy = {
  ...D6_POLICY,
  utf8: "lax",
  fault: STEP_OVER_POLICY.fault,
};

/** The int64 range a protected-header integer label must fall in (D6.2). */
const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;

/**
 * Walk a protected header under ADR-0072 D6 as ADR-0075 amends it, and return
 * its labels and values.
 *
 * @param protectedMapBytes - The protected header map bytes: the contents of
 *   the COSE_Sign1 element-0 byte string, not the byte string itself
 * @param implementedLabels - The labels the caller reads; `crit` may name
 *   only these
 * @returns Every label with its value decoded as read, in header order.
 *   Text labels decode without a UTF-8 check, each invalid sequence
 *   becoming U+FFFD, so two distinct labels, invalid or valid (`61 ff` and
 *   `63 ef bf bd`), can map to one key and the later value replaces the
 *   earlier; key order and duplicates are still checked on the raw bytes.
 * @throws {@link CborDecodeError} with the reason the shared vectors name
 *   (`label_type`, `key_beyond_int64`, `crit_invalid`, `crit_unsupported`,
 *   or any reason of the map head, label and well-formedness rules)
 */
export function decodeProtectedHeader(
  protectedMapBytes: Uint8Array,
  implementedLabels: Iterable<CoseLabel>,
): Map<CoseLabel, unknown> {
  const header = walkProtectedHeader(protectedMapBytes);
  checkProtectedHeaderCrit(header, implementedLabels);
  return header;
}

/**
 * The walk of {@link decodeProtectedHeader} without its `crit` check, for a
 * verifier whose order of verdicts puts a check between the two (a
 * receipt's vds comes before crit).
 *
 * @throws {@link CborDecodeError} with any reason but `crit_invalid` and
 *   `crit_unsupported`
 */
export function walkProtectedHeader(
  protectedMapBytes: Uint8Array,
): Map<CoseLabel, unknown> {
  const bytes = protectedMapBytes;
  const header = new Map<CoseLabel, unknown>();
  // h'' is the empty map (RFC 9052 section 3).
  if (bytes.length === 0) return header;
  if (bytes[0]! >> 5 !== 5) {
    throw HEADER_POLICY.fault("malformed", "expected a map");
  }
  // The count is not checked against the bytes left, so a defect within
  // the pairs gives its own reason.
  const head = readCborHead(bytes, 0, HEADER_POLICY);
  let pos = head.end;
  let previous: Uint8Array | null = null;
  for (let i = 0n; i < head.arg!; i++) {
    const label = readLabel(bytes, pos);
    const labelBytes = bytes.subarray(pos, label.end);
    checkKeyOrder(previous, labelBytes, label.value, HEADER_POLICY);
    previous = labelBytes;
    const value = walkCborItem(bytes, label.end, 0, STEP_OVER_POLICY);
    header.set(label.value as CoseLabel, value.value);
    pos = value.end;
  }
  if (pos !== bytes.length) {
    throw HEADER_POLICY.fault(
      "trailing_bytes",
      `${bytes.length - pos} trailing byte(s) after item`,
    );
  }
  return header;
}

/**
 * The `crit` rule of {@link decodeProtectedHeader} over a walked header.
 *
 * @throws {@link CborDecodeError} `crit_invalid` or `crit_unsupported`
 */
export function checkProtectedHeaderCrit(
  header: Map<CoseLabel, unknown>,
  implementedLabels: Iterable<CoseLabel>,
): void {
  checkCrit(header, new Set(implementedLabels));
}

/**
 * ADR-0075 D2: a label's major type comes first, then its head. An integer
 * within int64 or a text string with a definite length, in shortest form.
 *
 * @throws `label_type`, `indefinite_length`, `shortest_form`, `malformed`,
 *   `truncated` or `key_beyond_int64`
 */
function readLabel(bytes: Uint8Array, pos: number): CborItem {
  if (pos >= bytes.length) {
    throw HEADER_POLICY.fault("truncated", "unexpected end of input");
  }
  const major = bytes[pos]! >> 5;
  if (major !== 0 && major !== 1 && major !== 3) {
    throw new CborDecodeError(
      "label_type",
      "decodeProtectedHeader: a label is an integer or a text string",
    );
  }
  const label = walkCborItem(bytes, pos, 0, HEADER_POLICY);
  const v = label.value;
  if (typeof v === "bigint" && (v > INT64_MAX || v < INT64_MIN)) {
    throw new CborDecodeError(
      "key_beyond_int64",
      `decodeProtectedHeader: label ${v} is beyond int64`,
    );
  }
  return label;
}

/**
 * ADR-0075 D3: `crit`, when present, is a non-empty array of labels, each
 * integer label present in the header. Every element is checked for that
 * before any is checked for support; a text string names a label no
 * Forestrie verifier implements, so it is `crit_unsupported` unread.
 *
 * @throws `crit_invalid` or `crit_unsupported`
 */
function checkCrit(
  header: Map<CoseLabel, unknown>,
  implemented: ReadonlySet<CoseLabel>,
): void {
  if (!header.has(COSE_LABEL_CRIT)) return;
  const crit = header.get(COSE_LABEL_CRIT);
  if (
    !Array.isArray(crit) ||
    crit.length === 0 ||
    !crit.every(
      (label) =>
        typeof label === "string" ||
        ((typeof label === "number" || typeof label === "bigint") &&
          header.has(label)),
    )
  ) {
    throw new CborDecodeError(
      "crit_invalid",
      "decodeProtectedHeader: crit is not a non-empty array of labels present in the header",
    );
  }
  for (const label of crit as CoseLabel[]) {
    if (typeof label === "string" || !implemented.has(label)) {
      throw new CborDecodeError(
        "crit_unsupported",
        `decodeProtectedHeader: crit names label ${JSON.stringify(String(label))}, which this reader does not implement`,
      );
    }
  }
}
