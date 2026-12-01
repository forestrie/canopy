/**
 * The protected-header walk of
 * [protocol ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D6, which every Forestrie verifier applies to a receipt's protected header,
 * of inclusion or of consistency. It replaces the -00 allowlist of value types
 * an unread label could carry.
 *
 * - **The header (D6.2)** is a core deterministic map that occupies the whole
 *   protected byte string, with no duplicate labels. A label is an integer
 *   within int64 or a text string (RFC 9052 §3).
 * - **An unread label is skipped whatever its type (D6.3).** Its value is
 *   checked at every depth against the rules of
 *   {@link ./decode-cbor-deterministic.ts}: shortest heads, definite lengths,
 *   bytewise map keys, valid UTF-8, shortest floats, any tag and any simple
 *   value, and nesting at most 16 deep below the label's value (the value is
 *   depth 0). The label rules bind the header's own labels only: below a
 *   label, a map key may be any item and an integer any size.
 * - **`crit` is read (D6.4).** If label 2 is present it must be a non-empty
 *   array of labels, each present in the header, and each one the caller
 *   implements.
 *
 * The shared vectors pin every rule: the `protected_headers` rows of
 * [checkpoint-receipt-kat39.json](https://github.com/forestrie/protocol/blob/main/vectors/checkpoint-receipt-format.md).
 * Comparing `vds` (D7) is the verifier's, against its trusted value.
 */
import { COSE_LABEL_CRIT } from "./cose-labels.js";
import {
  CborDecodeError,
  CborReader,
  checkKeyOrder,
} from "./decode-cbor-deterministic.js";

/** A COSE header label: an integer or a text string (RFC 9052 §3). */
export type CoseLabel = number | bigint | string;

/** The int64 range a protected-header integer label must fall in (D6.2). */
const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;

/**
 * Walk a protected header under ADR-0072 D6 and return its labels and values.
 *
 * @param protectedMapBytes - The protected header map bytes: the contents of
 *   the COSE_Sign1 element-0 byte string, not the byte string itself
 * @param implementedLabels - The labels the caller reads; `crit` may name
 *   only these
 * @returns Every label with its decoded value, in header order
 * @throws {@link CborDecodeError} with the reason the shared vectors name
 *   (`label_type`, `key_beyond_int64`, `crit_invalid`, `crit_unsupported`,
 *   or any reason of the item rules)
 */
export function decodeProtectedHeader(
  protectedMapBytes: Uint8Array,
  implementedLabels: Iterable<CoseLabel>,
): Map<CoseLabel, unknown> {
  const reader = new CborReader(protectedMapBytes);
  const pairs = reader.mapHead();
  const header = new Map<CoseLabel, unknown>();
  let previous: Uint8Array | null = null;
  for (let i = 0; i < pairs; i++) {
    const start = reader.pos;
    const label = reader.value(0);
    const labelBytes = protectedMapBytes.subarray(start, reader.pos);
    checkLabel(label);
    checkKeyOrder(previous, labelBytes, label);
    previous = labelBytes;
    header.set(label, reader.value(0));
  }
  reader.end();
  checkCrit(header, new Set(implementedLabels));
  return header;
}

/**
 * D6.2: a label is an integer within int64 or a text string.
 *
 * @throws `label_type` or `key_beyond_int64`
 */
function checkLabel(label: unknown): asserts label is CoseLabel {
  if (!isLabel(label)) {
    throw new CborDecodeError(
      "label_type",
      "decodeProtectedHeader: a label is an integer or a text string",
    );
  }
  if (typeof label === "bigint" && (label > INT64_MAX || label < INT64_MIN)) {
    throw new CborDecodeError(
      "key_beyond_int64",
      `decodeProtectedHeader: label ${label} is beyond int64`,
    );
  }
}

/**
 * D6.4: `crit`, when present, is a non-empty array of labels present in the
 * header, every one of them implemented.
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
    !crit.every((label) => isLabel(label) && header.has(label))
  ) {
    throw new CborDecodeError(
      "crit_invalid",
      "decodeProtectedHeader: crit is not a non-empty array of labels present in the header",
    );
  }
  for (const label of crit as CoseLabel[]) {
    if (!implemented.has(label)) {
      throw new CborDecodeError(
        "crit_unsupported",
        `decodeProtectedHeader: crit names label ${String(label)}, which this reader does not implement`,
      );
    }
  }
}

/**
 * An integer or a text string, as the decoder returns them. Floats, simple
 * values and tags decode to their own classes, so none passes for an integer.
 */
function isLabel(value: unknown): value is CoseLabel {
  return (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string"
  );
}
