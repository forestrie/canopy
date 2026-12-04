/**
 * Attach receipts to a Signed Statement, making it a transparent statement:
 * the receipts ride at unprotected label 394 as an array (protocol
 * ADR-0072 D5). The idtimestamp is no longer attached beside them: it rides
 * in each receipt's ts-leaf-data (D1). Moved from @forestrie/canopy-e2e-kit
 * (plan-2607-12 Phase 2, FOR-353).
 */
import {
  coseUnprotectedToMap,
  decodeCoseSign1,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { HEADER_RECEIPTS } from "./forest-genesis-labels.js";
import { readStatementEnvelope } from "./statement-entry-digest.js";

/**
 * Set the statement's receipts (label 394) to `receipts`, replacing any it
 * carries. The signed bytes are unchanged: the protected header, payload
 * and signature items are copied as submitted, so a nil (detached)
 * payload stays nil and the D2 entry-digest does not move.
 *
 * @throws {ReceiptRefusal} when the statement is not a strict envelope
 */
export function attachReceiptsToTransparentStatement(
  statementBytes: Uint8Array,
  receipts: readonly Uint8Array[],
): Uint8Array {
  if (receipts.length === 0) {
    throw new Error("a transparent statement carries at least one receipt");
  }
  const envelope = readStatementEnvelope(statementBytes);
  const decoded = decodeCoseSign1(statementBytes);
  if (!decoded) {
    throw new Error("attachReceiptsToTransparentStatement: invalid COSE Sign1");
  }
  const unprotected = coseUnprotectedToMap(decoded.unprotected);
  unprotected.set(HEADER_RECEIPTS, [...receipts]);
  const unprotectedItem = encodeCborDeterministic(unprotected);
  const parts = [
    Uint8Array.of(0x84),
    envelope.protectedItem,
    unprotectedItem,
    envelope.payloadItem,
    envelope.signatureItem,
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
