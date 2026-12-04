/**
 * Decode a Forestrie-Grant transparent statement in the -01 form (protocol
 * ADR-0072 D3, D5): the grant's payload-form fields at unprotected -65538,
 * whose inner hash is the signed payload and the grant's entry-digest, and
 * its receipts at 394. The grant's idtimestamp is no longer attached
 * (-65537 is gone): it rides in its receipt's ts-leaf-data.
 *
 * This decodes; it verifies no signature. `verifyTransparentStatement`
 * verifies the owner's signature and the one receipt.
 */
import type { Grant } from "@forestrie/encoding";
import {
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
} from "./forest-genesis-labels.js";
import { grantFieldsInnerHash } from "./grant-fields-inner-hash.js";
import { decodeGrantPayload } from "./grant-codec.js";
import { ReceiptRefusal } from "./receipt-refusal.js";
import {
  byteStringContent,
  readStatementEnvelope,
  readUnprotectedHeader,
} from "./statement-entry-digest.js";

/**
 * @returns the grant, and the receipts at 394 (empty when there are none)
 * @throws {ReceiptRefusal} for an envelope that is not a Signed Statement,
 *   or `grant_payload_mismatch` when the -65538 fields are not the payload's
 *   preimage at their fixed widths
 */
export async function decodeForestrieGrantCose(bytes: Uint8Array): Promise<{
  grant: Grant;
  receipts: Uint8Array[];
}> {
  const envelope = readStatementEnvelope(bytes);
  const unprotected = readUnprotectedHeader(envelope);
  const container = unprotected.get(HEADER_FORESTRIE_GRANT_V0);
  const digest = await grantFieldsInnerHash(container);
  const payload = byteStringContent(envelope.payloadItem);
  if (
    payload === null ||
    payload.length !== digest.length ||
    payload.some((b, i) => b !== digest[i])
  ) {
    throw new ReceiptRefusal(
      "grant_payload_mismatch",
      "the -65538 fields do not hash to the signed payload",
    );
  }
  const receipts = unprotected.get(HEADER_RECEIPTS);
  return {
    grant: decodeGrantPayload(container as Uint8Array),
    receipts: Array.isArray(receipts)
      ? receipts.filter((r): r is Uint8Array => r instanceof Uint8Array)
      : [],
  };
}
