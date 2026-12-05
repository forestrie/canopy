/**
 * The inner hash of a Forestrie-Grant's payload-form fields, the map a
 * transparent grant carries at unprotected -65538: a grant's entry-digest
 * (protocol ADR-0072 D3), and the payload its owner signs.
 *
 * It hashes `@forestrie/encoding`'s `grantInnerHashPreimage` with
 * WebCrypto. That core reads each field at its fixed wire width and refuses
 * a log id (keys 1 and 2) whose high 16 bytes are not zero (protocol
 * ADR-0076), as grant-builder's `grantPayloadInnerHash` does over the same
 * core. Mirrors `grant_fields_inner_hash` in protocol
 * `scripts/check-vectors.py`.
 */
import {
  GrantPayloadMismatchError,
  grantInnerHashPreimage,
} from "@forestrie/encoding";
import { ReceiptRefusal } from "./receipt-refusal.js";

/**
 * @param container - the byte string at -65538
 * @throws {ReceiptRefusal} `grant_payload_mismatch` when the container is
 *   not a byte string holding exactly keys 1 to 6 at their widths, in the
 *   deterministic form, or a log id's high 16 bytes are not zero
 */
export async function grantFieldsInnerHash(
  container: unknown,
): Promise<Uint8Array> {
  if (!(container instanceof Uint8Array)) {
    throw new ReceiptRefusal(
      "grant_payload_mismatch",
      "-65538 is absent or not a byte string",
    );
  }
  let preimage: Uint8Array;
  try {
    preimage = grantInnerHashPreimage(container);
  } catch (err) {
    if (!(err instanceof GrantPayloadMismatchError)) throw err;
    throw new ReceiptRefusal("grant_payload_mismatch", `-65538 ${err.detail}`);
  }
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", preimage as BufferSource),
  );
}
