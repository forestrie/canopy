/**
 * A grant's payload-form fields are not the pre-image of its inner hash
 * (protocol ADR-0072 D3). `grant_payload_mismatch` is the verifier's reason
 * for it, in the protocol's vectors and in `@forestrie/receipt-verify`.
 */
export class GrantPayloadMismatchError extends Error {
  readonly reason = "grant_payload_mismatch";

  /**
   * @param detail - what is wrong with the fields, without the reason
   */
  constructor(readonly detail: string) {
    super(`grant_payload_mismatch: ${detail}`);
    this.name = "GrantPayloadMismatchError";
  }
}
