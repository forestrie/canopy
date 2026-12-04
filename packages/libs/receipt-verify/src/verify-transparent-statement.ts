/**
 * Verifying a transparent statement: a Signed Statement, or a
 * Forestrie-Grant, carrying its receipts at unprotected label 394 as an
 * array (protocol ADR-0072 D5, attributed as ADR-0073 amends it).
 *
 * - A Forestrie-Grant, and any artifact a Forestrie registration service
 *   mints, carries exactly one receipt (`receipt_count` otherwise), and
 *   that receipt's verdict is the statement's.
 * - Any other statement may carry several. Each is verified under the trust
 *   keys the verifier holds and exactly one must verify (`receipt_count`
 *   otherwise). Receipts that do not verify are ignored, and a receipt's
 *   kid decides nothing.
 *
 * The entry-digest comes from the artifact, never from a receipt: D2's
 * data-hash for a statement; for a grant, the inner hash of the fields at
 * -65538 (D3), which must equal the payload the grant owner signed
 * (`grant_payload_mismatch`). The owner's ES256 signature need not be
 * low-s (V32): the leaf binds the fields, not that signature. Mirrors
 * `transparent_statement_verdict` in protocol `scripts/check-vectors.py`.
 */
import { encodeSigStructure } from "@forestrie/encoding";
import {
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
} from "./forest-genesis-labels.js";
import { grantFieldsInnerHash } from "./grant-fields-inner-hash.js";
import { ReceiptRefusal } from "./receipt-refusal.js";
import type { ReceiptVerifyResult } from "./receipt-verify-result.js";
import type { RootVerifyKey } from "./root-verify-key.js";
import {
  byteStringContent,
  dataHashInput,
  readStatementEnvelope,
  readUnprotectedHeader,
  type StatementEnvelope,
} from "./statement-entry-digest.js";
import { verifyEntryReceiptOfflineWithKeys } from "./verify-grant-receipt-offline.js";

export type VerifyTransparentStatementInput = {
  transparentStatement: Uint8Array;
  /** A Signed Statement, or a Forestrie-Grant (its fields at -65538). */
  kind: "statement" | "grant";
  /**
   * The artifact was minted by a Forestrie registration service, so it
   * carries exactly one receipt. A grant always is.
   */
  minted?: boolean;
  /**
   * The keys receipts are verified under, as for
   * `verifyReceiptOfflineWithKeys`: the log's ES256 sealer key, or the
   * owner key a label-1000 delegation certificate chains to.
   */
  trustKeys: RootVerifyKey[];
  /** For a grant: the grant owner's ES256 keys, tried in order. */
  grantOwnerKeys?: readonly CryptoKey[];
};

export type TransparentStatementResult = ReceiptVerifyResult & {
  /** Present when ok: the receipt at 394 that verified. */
  receiptIndex?: number;
  /** Present when ok: the artifact's entry-digest (D2 or D3). */
  entryDigest?: Uint8Array;
};

/** Verify a transparent statement and the one receipt attributed to it. */
export async function verifyTransparentStatement(
  input: VerifyTransparentStatementInput,
): Promise<TransparentStatementResult> {
  let receipts: Uint8Array[];
  let entryDigest: Uint8Array;
  try {
    const envelope = readStatementEnvelope(input.transparentStatement);
    const unprotected = readUnprotectedHeader(envelope);
    receipts = receiptsAt394(unprotected);
    if ((input.kind === "grant" || input.minted) && receipts.length !== 1) {
      throw new ReceiptRefusal(
        "receipt_count",
        `${receipts.length} receipts on a Forestrie-minted artifact`,
      );
    }
    entryDigest =
      input.kind === "grant"
        ? await grantEntryDigest(envelope, unprotected, input.grantOwnerKeys)
        : await sha256(dataHashInput(envelope));
  } catch (err) {
    if (err instanceof ReceiptRefusal) {
      return { ok: false, stage: "binding", reason: err.reason };
    }
    throw err;
  }

  const verify = (receiptCbor: Uint8Array) =>
    verifyEntryReceiptOfflineWithKeys({
      receiptCbor,
      entryDigest,
      trustKeys: input.trustKeys,
    });

  if (input.kind === "grant" || input.minted) {
    return withAttribution(await verify(receipts[0]!), 0, entryDigest);
  }
  const verified: number[] = [];
  let chosen: ReceiptVerifyResult | undefined;
  for (const [i, receipt] of receipts.entries()) {
    const result = await verify(receipt);
    if (result.ok) {
      verified.push(i);
      chosen = result;
    }
  }
  if (verified.length !== 1) {
    return { ok: false, stage: "binding", reason: "receipt_count" };
  }
  return withAttribution(chosen!, verified[0]!, entryDigest);
}

function withAttribution(
  result: ReceiptVerifyResult,
  receiptIndex: number,
  entryDigest: Uint8Array,
): TransparentStatementResult {
  return result.ok ? { ...result, receiptIndex, entryDigest } : result;
}

/** 394 holds a non-empty array of byte strings (D5). */
function receiptsAt394(unprotected: Map<unknown, unknown>): Uint8Array[] {
  const receipts = unprotected.get(HEADER_RECEIPTS);
  if (
    !Array.isArray(receipts) ||
    receipts.length === 0 ||
    !receipts.every((r) => r instanceof Uint8Array)
  ) {
    throw new ReceiptRefusal("receipt_count", "no receipts at 394");
  }
  return receipts as Uint8Array[];
}

/**
 * A grant's entry-digest: the inner hash of its -65538 fields (D3), which
 * must be the payload its owner signed.
 */
async function grantEntryDigest(
  envelope: StatementEnvelope,
  unprotected: Map<unknown, unknown>,
  ownerKeys: readonly CryptoKey[] = [],
): Promise<Uint8Array> {
  const digest = await grantFieldsInnerHash(
    unprotected.get(HEADER_FORESTRIE_GRANT_V0),
  );
  const payload = byteStringContent(envelope.payloadItem);
  if (payload === null || !bytesEqual(payload, digest)) {
    throw new ReceiptRefusal(
      "grant_payload_mismatch",
      "the -65538 fields do not hash to the signed payload",
    );
  }
  // No low-s rule here (V32): the leaf binds the fields, not this signature,
  // so its high-s twin changes neither the leaf nor any receipt count.
  const signature = byteStringContent(envelope.signatureItem)!;
  const signed = encodeSigStructure(
    envelope.protectedHeader,
    new Uint8Array(0),
    payload,
  );
  for (const key of ownerKeys) {
    try {
      if (
        await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          signature as BufferSource,
          signed as BufferSource,
        )
      ) {
        return digest;
      }
    } catch {
      // a key of another kind does not verify
    }
  }
  throw new ReceiptRefusal(
    "signature_invalid",
    "the owner's signature does not verify over the payload",
  );
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", data as BufferSource),
  );
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a[i]! ^ b[i]!;
  return x === 0;
}
