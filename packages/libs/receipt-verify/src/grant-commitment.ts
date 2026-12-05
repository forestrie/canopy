import { encodeGrantPayload } from "@forestrie/encoding";
import type { Grant } from "@forestrie/encoding";
import { grantFieldsInnerHash } from "./grant-fields-inner-hash.js";

/**
 * The inner hash of a decoded grant (protocol ADR-0072 D3): its
 * entry-digest, the ContentHash the sequencer commits. It is the inner hash
 * of the grant's payload form, so a grant that has no payload form (a log
 * id off its wire form, a uint out of range) has none.
 *
 * @throws When `grant` cannot be encoded, or a `ReceiptRefusal`
 *   `grant_payload_mismatch` when its fields are off their widths
 */
export async function grantCommitmentHashFromGrant(
  grant: Grant,
): Promise<Uint8Array> {
  return grantFieldsInnerHash(encodeGrantPayload(grant));
}
