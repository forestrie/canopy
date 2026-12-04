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
  readUnprotectedHeader,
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
 *   payload, or `receipt_count` unless 394 is absent or one byte string in an array
 */
export async function decodeTransparentStatement(
  bytes: Uint8Array,
): Promise<GrantResult> {
  const { grant, receipts } = await decodeForestrieGrantCose(bytes);
  // decodeForestrieGrantCose drops 394 elements that are not byte strings,
  // so read 394 as written: present means an array of exactly one byte string.
  const at394 = readUnprotectedHeader(readStatementEnvelope(bytes)).get(
    HEADER_RECEIPTS,
  );
  if (
    at394 !== undefined &&
    (!Array.isArray(at394) ||
      at394.length !== 1 ||
      !(at394[0] instanceof Uint8Array))
  ) {
    throw new ReceiptRefusal(
      "receipt_count",
      "a Forestrie-Grant carries exactly one receipt at 394, as an array",
    );
  }
  // decodeForestrieGrantCose checked the payload is the fields' inner hash.
  const entryDigest = byteStringContent(
    readStatementEnvelope(bytes).payloadItem,
  )!;
  return { grant, entryDigest, receipt: receipts[0], bytes };
}
