/**
 * Attach receipts to a Signed Statement, making it a transparent statement:
 * the receipts ride at unprotected label 394 as an array (protocol
 * ADR-0072 D5). The idtimestamp is no longer attached beside them: it rides
 * in each receipt's ts-leaf-data (D1). Moved from @forestrie/canopy-e2e-kit
 * (plan-2607-12 Phase 2, FOR-353).
 */
import { mergeUnprotectedIntoCoseSign1 } from "@forestrie/encoding";
import { HEADER_RECEIPTS } from "./forest-genesis-labels.js";

/**
 * Set the statement's receipts (label 394) to `receipts`, replacing any it
 * carries. The signed bytes are unchanged.
 */
export function attachReceiptsToTransparentStatement(
  statementBytes: Uint8Array,
  receipts: readonly Uint8Array[],
): Uint8Array {
  if (receipts.length === 0) {
    throw new Error("a transparent statement carries at least one receipt");
  }
  return mergeUnprotectedIntoCoseSign1(
    statementBytes,
    new Map<number, unknown>([[HEADER_RECEIPTS, [...receipts]]]),
  );
}
