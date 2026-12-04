import { encodeCborDeterministic } from "@forestrie/encoding";
import { decodeCborDeterministic } from "@forestrie/encoding";
/**
 * Shared grant-completion logic for resolve-receipt-to-grant and generate-grant-pool.
 * Pure helpers; no I/O. Used by perf scripts and unit tests.
 */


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
  const grantBytes = decodeBase64ToBytes(originalGrantBase64);
  const cose = decodeCborDeterministic(grantBytes) as unknown[];
  if (!Array.isArray(cose) || cose.length !== 4) {
    throw new Error("Original grant must be COSE Sign1 (array of 4)");
  }
  const [protectedHeader, originalUnprotected, payload, signature] = cose as [
    Uint8Array,
    unknown,
    Uint8Array,
    Uint8Array,
  ];
  const unprotected = new Map<number, unknown>(
    originalUnprotected instanceof Map
      ? (originalUnprotected as Map<number, unknown>)
      : [],
  );
  unprotected.set(HEADER_RECEIPTS, [receiptBytes]);
  const completed = [protectedHeader, unprotected, payload, signature];
  const completedBytes = new Uint8Array(encodeCborDeterministic(completed));
  return btoa(String.fromCharCode(...completedBytes));
}

/**
 * Grant payload (COSE index 2) CBOR map key 6 **grantData** → hex for k6 **kid**,
 * matching `statementSignerBindingBytes` (first 32 bytes if grantData is 64-byte ES256 x||y).
 */
export function signerHexFromGrantPayload(payload: Uint8Array): string {
  const map = decodeCborDeterministic(payload) as
    | Map<number, Uint8Array>
    | Record<number, Uint8Array>;
  const gd = map.get?.(6) ?? (map as Record<number, Uint8Array>)[6];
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
