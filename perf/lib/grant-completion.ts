/**
 * Shared grant-completion logic for resolve-receipt-to-grant and generate-grant-pool.
 * Pure helpers; no I/O. Used by perf scripts and unit tests.
 */

import {
  decodeCborDeterministic,
  intKeyedMap,
  mergeUnprotectedIntoCoseSign1,
  readCoseSign1,
} from "@forestrie/encoding";


/** A grant's fields (ADR-0072 D3) and its one receipt of inclusion (D5). */
export const HEADER_FORESTRIE_GRANT_V0 = -65538;
export const HEADER_RECEIPTS = 394;

/**
 * Build the completed transparent statement: the original grant with its one
 * receipt in the array at 394, beside the headers it already carries. The
 * receipt's ts-leaf-data carries the idtimestamp; -65537 is retired.
 */
export function buildCompletedGrant(
  originalGrantBase64: string,
  receiptBytes: Uint8Array,
): string {
  const completedBytes = mergeUnprotectedIntoCoseSign1(
    decodeBase64ToBytes(originalGrantBase64),
    new Map([[HEADER_RECEIPTS, [receiptBytes]]]),
  );
  return btoa(String.fromCharCode(...completedBytes));
}

/**
 * The grant's fields (keys 1 to 6, at unprotected -65538) from a grant's
 * COSE_Sign1. The COSE payload is their inner hash (ADR-0072 D3), not them.
 */
export function grantFieldsFromGrant(grantBytes: Uint8Array): Uint8Array {
  const unprotected = intKeyedMap(readCoseSign1(grantBytes).unprotected, "skip");
  const fields = unprotected.get(HEADER_FORESTRIE_GRANT_V0);
  if (!(fields instanceof Uint8Array)) {
    throw new Error(`Grant carries no fields at ${HEADER_FORESTRIE_GRANT_V0}`);
  }
  return fields;
}

/**
 * Grant fields (unprotected -65538) key 6 **grantData** → hex for k6 **kid**,
 * matching `statementSignerBindingBytes` (first 32 bytes if grantData is 64-byte ES256 x||y).
 */
export function signerHexFromGrantPayload(payload: Uint8Array): string {
  const gd = intKeyedMap(decodeCborDeterministic(payload)).get(6);
  if (!(gd instanceof Uint8Array) || gd.length === 0) {
    throw new Error("Grant payload missing grantData (key 6) for statement signer");
  }
  const bind = gd.length === 64 ? gd.subarray(0, 32) : gd.subarray(0, Math.min(32, gd.length));
  if (bind.length < 1) {
    throw new Error("Grant grantData too short for statement signer binding");
  }
  return Array.from(bind)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(normalized), (c) => c.charCodeAt(0));
}
