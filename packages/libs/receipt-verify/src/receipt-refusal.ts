/**
 * A refusal with the stable reason string the shared vectors name
 * (protocol `vectors/fixtures/mmr-profile-01.json`): `receipt_malformed`,
 * `ts_leaf_data_unsupported`, `path_too_long`, `signature_malleable`,
 * `signature_invalid`, `vds_unsupported`, the protected-header reasons of
 * `@forestrie/encoding`'s `CborDecodeError`, and the entry reasons
 * (`envelope_malformed`, `protected_header_invalid`,
 * `webauthn_entry_unsupported`, `grant_payload_mismatch`, `receipt_count`).
 */
export class ReceiptRefusal extends Error {
  constructor(
    readonly reason: string,
    message?: string,
  ) {
    super(message ? `${reason}: ${message}` : reason);
    this.name = "ReceiptRefusal";
  }
}
