/**
 * RCA helpers for auth-data-log-chain parent grant artifacts (plan-0026).
 * Used to attach evidence on failure; safe to keep for e2e debugging.
 */

import { decodeCborDeterministic as decodeCbor } from "@forestrie/encoding";
import {
  decodeInclusionReceipt,
  readTsLeafData,
} from "@forestrie/receipt-verify";
import { DELEGATION_CERT_LABEL } from "@e2e-canopy-api-src/grant/delegation-verify.js";
import {
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
} from "@e2e-canopy-api-src/grant/transparent-statement.js";
import { decodeEntryIdHex } from "./entry-id-e2e.js";
import { base64ToBytes } from "./bootstrap-grant-flow.js";

/**
 * The -01 completed grant (ADR-0072 D5): its one receipt in the array at 394,
 * whose ts-leaf-data carries the idtimestamp. `null` when there is none.
 */
function oneReceipt(unprot: Map<number, unknown>): Uint8Array | null {
  const receipts = unprot.get(HEADER_RECEIPTS);
  if (!Array.isArray(receipts) || receipts.length !== 1) return null;
  const r = receipts[0];
  return r instanceof Uint8Array && r.length > 0 ? r : null;
}

export interface ParentGrantReceiptDiagnostic {
  hasReceiptHeader: boolean;
  receiptByteLength: number;
  hasDelegationCert: boolean;
  proofMmrIndex: string | null;
  /** The receipt's ts-leaf-data idtimestamp equals the entry id's. */
  idtimestampMatchesEntryId: boolean;
  receiptMatchesResolveReceiptBody: boolean;
}

export function diagnoseCompletedParentGrant(opts: {
  completedGrantBase64: string;
  resolveReceiptBody: Uint8Array;
  entryIdHex: string;
}): ParentGrantReceiptDiagnostic {
  const grantBytes = base64ToBytes(opts.completedGrantBase64);
  const sign1 = decodeCbor(grantBytes) as unknown[];
  const unprot =
    sign1[1] instanceof Map
      ? (sign1[1] as Map<number, unknown>)
      : new Map<number, unknown>(
          Object.entries(sign1[1] as Record<string, unknown>).map(([k, v]) => [
            Number(k),
            v,
          ]),
        );
  const receiptVal = oneReceipt(unprot);
  const hasReceipt = receiptVal !== null;

  let hasDelegationCert = false;
  let proofMmrIndex: string | null = null;
  let receiptMatchesResolveReceiptBody = false;
  let idtimestampMatchesEntryId = false;

  if (receiptVal) {
    const receipt = decodeInclusionReceipt(receiptVal);
    hasDelegationCert = receipt.extras.has(DELEGATION_CERT_LABEL);
    const proof = receipt.proofs[0];
    proofMmrIndex = proof?.mmrIndex.toString() ?? null;
    if (proof) {
      try {
        idtimestampMatchesEntryId =
          readTsLeafData(proof.tsLeafData) ===
          decodeEntryIdHex(opts.entryIdHex).idtimestamp;
      } catch {
        idtimestampMatchesEntryId = false;
      }
    }
    if (receiptVal.length === opts.resolveReceiptBody.length) {
      receiptMatchesResolveReceiptBody = receiptVal.every(
        (b, i) => b === opts.resolveReceiptBody[i],
      );
    }
  }

  const embedded = unprot.get(HEADER_FORESTRIE_GRANT_V0);
  if (!(embedded instanceof Uint8Array) || embedded.length === 0) {
    throw new Error("completed parent grant missing embedded grant v0");
  }

  const { mmrIndex } = decodeEntryIdHex(opts.entryIdHex);

  return {
    hasReceiptHeader: hasReceipt,
    receiptByteLength: receiptVal?.length ?? 0,
    hasDelegationCert,
    proofMmrIndex: proofMmrIndex ?? mmrIndex.toString(),
    idtimestampMatchesEntryId,
    receiptMatchesResolveReceiptBody,
  };
}
