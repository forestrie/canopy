/**
 * Decode a Forestrie-Grant transparent statement in the -01 form (protocol
 * ADR-0072 D3, D5; wire format in grants.md §3.2):
 * https://github.com/forestrie/canopy/blob/main/docs/grants.md#32-custodian-transparent-statement-profile
 *
 * The grant's fields ride at unprotected -65538; their inner hash is the
 * COSE payload the owner signed and the grant's entry-digest. A completed
 * grant carries exactly one receipt at 394, as an array; the grant's
 * idtimestamp rides in that receipt's ts-leaf-data, so nothing else carries
 * it (-65537 is retired).
 */

import {
  ReceiptRefusal,
  byteStringContent,
  decodeForestrieGrantCose,
  readStatementEnvelope,
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
} from "@forestrie/receipt-verify";
import type { GrantResult } from "./grant-result.js";

export { HEADER_FORESTRIE_GRANT_V0, HEADER_RECEIPTS };

/**
 * Raw transparent-statement bytes to a {@link GrantResult}. Verifies no
 * signature and no receipt; {@link grantAuthorize} verifies the receipt.
 *
 * @throws {ReceiptRefusal} for a statement outside the strict envelope,
 *   `grant_payload_mismatch` when the -65538 fields do not hash to the
 *   payload, or `receipt_count` for more than one receipt at 394
 */
export async function decodeTransparentStatement(
  bytes: Uint8Array,
): Promise<GrantResult> {
  const { grant, receipts } = await decodeForestrieGrantCose(bytes);
  if (receipts.length > 1) {
    throw new ReceiptRefusal(
      "receipt_count",
      `a Forestrie-Grant carries exactly one receipt at 394, got ${receipts.length}`,
    );
  }
  // decodeForestrieGrantCose checked the payload is the fields' inner hash.
  const entryDigest = byteStringContent(
    readStatementEnvelope(bytes).payloadItem,
  )!;
  return { grant, entryDigest, receipt: receipts[0], bytes };
}
