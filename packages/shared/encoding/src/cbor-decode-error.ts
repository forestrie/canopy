/**
 * Why a decode failed. The names are the reasons the cross-language KAT
 * gives its `protected_headers` rows
 * ([checkpoint-receipt-format.md](https://github.com/forestrie/protocol/blob/main/vectors/checkpoint-receipt-format.md)),
 * so every verifier can map one fault to one error.
 *
 * - Any item: `shortest_form`, `indefinite_length`, `malformed` (reserved
 *   additional information, a break code, a two-byte simple value below 32,
 *   a text string that is not UTF-8, a protected header that is not a map),
 *   `truncated`, `trailing_bytes`, `key_order`, `duplicate_key`,
 *   `nesting_too_deep`.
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
