/**
 * The single offline rung for a passkey-rooted log (devdocs ADR-0065 §5 as
 * protocol
 * [ADR-0071](https://github.com/forestrie/protocol/blob/main/adr/adr-0071-session-key-endorsement-in-kcwt.md)
 * §4 amends it). From public artifacts only — the log root (on-chain
 * `logRootKey` == the grant's `grantData`), the exact registered entry
 * bytes and the receipt — reconstruct, in four stages:
 *
 *   endorsement: the v3 token at the entry's protected `kcwt` (13)
 *     verifies under the root, UV per the grant flag
 *   leaf: kid == the cnf key's x, ES256 signature under the cnf key
 *   window: the receipt's idtimestamp, in ms, is in [nbf × 1000, exp × 1000)
 *   receipt: the entry's entry-digest and the proof's ts-leaf-data give the
 *     leaf the path starts from; inclusion verifies
 *
 * There is exactly one route and no fallback: an entry without an
 * endorsement is not verified under the root here (that is the plain
 * `verifyReceiptOffline*` path for root-signed logs). An endorsement
 * anywhere but protected `kcwt` — `kcwt` unprotected, or the retired
 * `-65801` in either header — is `endorsement_invalid`.
 *
 * Tampering closes both ways: editing the endorsement changes the entry's
 * protected header, so its entry-digest and inclusion fail; substituting a
 * different valid endorsement changes the session key, so the entry's
 * signature fails.
 */

import {
  COSE_LABEL_KCWT,
  COSE_LABEL_SESSION_KEY_ENDORSEMENT,
  WEBAUTHN_ENVELOPE_LABEL,
  encodeSigStructure,
} from "@forestrie/encoding";
import { importEs256PublicKeyFromGrantDataXy64 } from "./decode-trust-root-cbor.js";
import { decodeInclusionReceipt, readTsLeafData } from "./inclusion-receipt.js";
import { ReceiptRefusal } from "./receipt-refusal.js";
import { idtimestampToUnixMs } from "./resolve-delegated-verify-key.js";
import {
  checkEndorsementWindow,
  verifySessionKeyEndorsement,
  type SessionKeyEndorsementFailureReason,
} from "./session-key-endorsement.js";
import {
  byteStringContent,
  protectedByteStringContent,
  protectedHeaderItem,
  readStatementEnvelope,
  unprotectedIntegerLabels,
} from "./statement-entry-digest.js";
import { verifyReceiptOfflineWithKeys } from "./verify-grant-receipt-offline.js";

/** COSE header label for key id (kid). */
const COSE_KID = 4;

export interface VerifyEndorsedLeafInput {
  /**
   * The log root as raw P-256 x‖y (64 bytes): the grant's `grantData`, the
   * value univocity binds as `logRootKey`. The endorsement's trust anchor;
   * its kid is pinned to this x.
   */
  rootPublicKeyXY: Uint8Array;
  /** The registered entry bytes (a COSE Sign1 carrying protected kcwt). */
  statementCbor: Uint8Array;
  /** The receipt over that entry; its ts-leaf-data gives the idtimestamp. */
  receiptCbor: Uint8Array;
  /**
   * Receipt trust anchors (the sealer or, for a delegated seal, the
   * delegation-cert issuer — for a user log that is the root itself, which
   * signs the sealing delegation with a passkey gesture). Defaults to the
   * root. See `verifyReceiptOfflineWithKeys` for the trust model.
   */
  trustKeys?: CryptoKey[];
}

export interface VerifyEndorsedLeafOptions {
  /**
   * The grant's `GF_REQUIRES_USER_VERIFICATION` (ADR-0063 §4): when set the
   * endorsement's assertion must carry UV. User presence is always required.
   */
  requireUserVerification?: boolean;
  /** Emit JSON warning lines on failure paths (no secrets). */
  logFailures?: boolean;
  logPrefix?: string;
}

export type VerifyEndorsedLeafStage =
  | "endorsement"
  | "leaf"
  | "window"
  | "receipt";

export type VerifyEndorsedLeafResult =
  | {
      ok: true;
      /** The endorsed session public key, raw x‖y (64 bytes). */
      sessionPublicKeyXY: Uint8Array;
      /** The endorsement window, NumericDate seconds: [nbf, exp). */
      nbf: number;
      exp: number;
      /** The receipted idtimestamp's time component, unix ms. */
      leafIdtimestampMs: number;
    }
  | { ok: false; stage: VerifyEndorsedLeafStage; reason: string };

/** ADR-0065 §4 reason vocabulary (ADR-0071 §4), shared with admission. */
export type EndorsementAdmissionReason =
  | "endorsement_missing"
  | "endorsement_invalid"
  | "endorsement_root_mismatch"
  | "endorsement_uv_required"
  | "endorsement_expired"
  | "endorsement_not_yet_valid";

/**
 * Fold the endorsement verifier's fine-grained reasons into the admission
 * vocabulary (ADR-0065 §4 as ADR-0071 §4 amends it). `signature_invalid`
 * under a coordinate anchor means "a well-formed endorsement that does not
 * chain to THIS root" — the `endorsement_root_mismatch` case; a malformed
 * window is `endorsement_expired` (no instant is inside it); everything
 * else structural — the shape, the algorithm, a wrong `typ`, a v2 or v1
 * token — is `endorsement_invalid`.
 */
export function endorsementAdmissionReason(
  reason: SessionKeyEndorsementFailureReason,
): EndorsementAdmissionReason {
  switch (reason) {
    case "kid_mismatch":
    case "signature_invalid":
      return "endorsement_root_mismatch";
    case "uv_required":
      return "endorsement_uv_required";
    case "window_invalid":
      return "endorsement_expired";
    default:
      return "endorsement_invalid";
  }
}

/**
 * Read the endorsement from an entry's protected `kcwt` (ADR-0071 §1, §4).
 *
 * - `ok`: the token as its own encoded item, and the entry's kid when that
 *   is a byte string.
 * - `missing`: no endorsement anywhere; the `grantData` binding applies.
 * - `invalid`: an endorsement where none may be (`kcwt` unprotected, or
 *   `-65801` in either header), or a `kcwt` that is not a COSE message.
 *   Present-but-unusable is never absent.
 *
 * The entry is read under the strict envelope first (ADR-0072 D2, D4), as
 * admission orders it, so that the endorsement is read from the bytes the
 * entry-digest commits.
 *
 * @throws {ReceiptRefusal} the envelope's reasons:
 *   `envelope_not_shortest_form`, `envelope_malformed`,
 *   `protected_header_invalid` or `webauthn_entry_unsupported`
 */
export function extractLeafEndorsement(
  statementCbor: Uint8Array,
):
  | { kind: "ok"; endorsement: Uint8Array; kid: Uint8Array | null }
  | { kind: "missing" }
  | { kind: "invalid"; detail: string } {
  const envelope = readStatementEnvelope(statementCbor);
  const unprotected = unprotectedIntegerLabels(envelope);
  if (
    unprotected.has(COSE_LABEL_KCWT) ||
    unprotected.has(COSE_LABEL_SESSION_KEY_ENDORSEMENT) ||
    protectedHeaderItem(envelope, COSE_LABEL_SESSION_KEY_ENDORSEMENT) !== null
  ) {
    return { kind: "invalid", detail: "an endorsement outside protected kcwt" };
  }
  const token = protectedHeaderItem(envelope, COSE_LABEL_KCWT);
  const kidItem = protectedHeaderItem(envelope, COSE_KID);
  if (token === null) return { kind: "missing" };
  // The value is the COSE message itself, an array, not bytes wrapping one.
  if (token[0]! >> 5 !== 4) {
    return { kind: "invalid", detail: "kcwt is not a COSE message" };
  }
  return { kind: "ok", endorsement: token, kid: readKid(kidItem) };
}

/**
 * The entry's ES256 signature under `key`, over the envelope's protected
 * header and payload as submitted. The unprotected header is not decoded
 * at all (spec section 5.5), so an entry D2 admits is not refused for what
 * it holds there. Pure over bytes; `false` for anything the strict
 * envelope refuses, for a detached payload, for an entry that carries a
 * -65800 envelope, and for a signature that does not verify.
 *
 * A detached (nil, `f6`) payload is refused, fail-closed: the signature
 * covers content the entry does not carry, so nothing here can check it.
 * This differs from the reference's `statement_signature_verifies`, which
 * returns true for a nil payload without checking the signature. The spec
 * does not say which a signer check does, so an endorsed nil-payload entry
 * that D2 admits as an envelope is refused at admission (400) and offline
 * (`leaf_signature_invalid`).
 */
export async function verifyEntrySignature(
  statementCbor: Uint8Array,
  key: CryptoKey,
): Promise<boolean> {
  try {
    const envelope = readStatementEnvelope(statementCbor);
    if (unprotectedIntegerLabels(envelope).has(WEBAUTHN_ENVELOPE_LABEL)) {
      return false;
    }
    const payload = byteStringContent(envelope.payloadItem);
    const signature = byteStringContent(envelope.signatureItem);
    if (payload === null || signature === null || signature.length !== 64) {
      return false;
    }
    const sigStructure = encodeSigStructure(
      envelope.protectedHeader,
      new Uint8Array(0),
      payload,
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature as BufferSource,
      sigStructure as BufferSource,
    );
  } catch (err) {
    if (err instanceof ReceiptRefusal) return false;
    throw err;
  }
}

/**
 * The kid's bytes, read as admission reads them: head lengths inside the
 * protected header are the signer's (spec section 5.5), so a non-shortest
 * or indefinite head gives the same kid.
 */
function readKid(item: Uint8Array | null): Uint8Array | null {
  return item === null ? null : protectedByteStringContent(item);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

/**
 * The idtimestamp the receipt's one proof carries in its ts-leaf-data.
 * Inclusion, which binds it into the leaf, is the receipt stage's.
 *
 * @throws {ReceiptRefusal} `receipt_malformed` or `ts_leaf_data_unsupported`
 */
function receiptIdtimestamp(receiptCbor: Uint8Array): bigint {
  const { proofs } = decodeInclusionReceipt(receiptCbor);
  if (proofs.length !== 1) {
    throw new ReceiptRefusal(
      "receipt_malformed",
      `${proofs.length} proofs; a receipt carries exactly one`,
    );
  }
  return readTsLeafData(proofs[0]!.tsLeafData);
}

/**
 * Verify an endorsed leaf and its receipt from public artifacts only.
 * Pure over bytes; no network (rules-of-the-road C1).
 */
export async function verifyEndorsedLeaf(
  input: VerifyEndorsedLeafInput,
  opts?: VerifyEndorsedLeafOptions,
): Promise<VerifyEndorsedLeafResult> {
  if (input.rootPublicKeyXY.length !== 64) {
    return { ok: false, stage: "endorsement", reason: "root_invalid" };
  }
  const logPrefix = opts?.logPrefix ?? "verify-endorsed-leaf";

  // 1. The endorsement, from the entry's protected kcwt. An envelope the
  // strict reader refuses is the leaf's fault, named by its reason.
  let extracted: ReturnType<typeof extractLeafEndorsement>;
  try {
    extracted = extractLeafEndorsement(input.statementCbor);
  } catch (err) {
    if (err instanceof ReceiptRefusal) {
      return { ok: false, stage: "leaf", reason: err.reason };
    }
    throw err;
  }
  if (extracted.kind === "missing") {
    return { ok: false, stage: "endorsement", reason: "endorsement_missing" };
  }
  if (extracted.kind === "invalid") {
    return { ok: false, stage: "endorsement", reason: "endorsement_invalid" };
  }

  // 2. Under the root (kid pinned to root x by the coordinate anchor).
  const endorsed = await verifySessionKeyEndorsement(
    extracted.endorsement,
    {
      x: input.rootPublicKeyXY.subarray(0, 32),
      y: input.rootPublicKeyXY.subarray(32, 64),
      curve: "P-256",
    },
    {
      requireUserVerification: opts?.requireUserVerification,
      logFailures: opts?.logFailures,
      logPrefix,
    },
  );
  if (!endorsed.ok) {
    return {
      ok: false,
      stage: "endorsement",
      reason: endorsementAdmissionReason(endorsed.reason),
    };
  }

  // 3. The leaf: kid == the cnf key's x, signature under the cnf key. The
  // shared verify branch rejects a -65800 entry on a plain-ES256 leaf.
  const sessionX = endorsed.sessionPublicKeyXY.subarray(0, 32);
  if (!extracted.kid || !bytesEqual(extracted.kid, sessionX)) {
    return { ok: false, stage: "leaf", reason: "signer_mismatch" };
  }
  const leafOk = await verifyEntrySignature(
    input.statementCbor,
    endorsed.sessionKey,
  );
  if (!leafOk) {
    return { ok: false, stage: "leaf", reason: "leaf_signature_invalid" };
  }

  // 4. The window, against the receipt's idtimestamp (never wall-clock —
  // a valid receipt verifies forever). Exact: no skew.
  let idtimestamp: bigint;
  try {
    idtimestamp = receiptIdtimestamp(input.receiptCbor);
  } catch (err) {
    if (err instanceof ReceiptRefusal) {
      return { ok: false, stage: "receipt", reason: err.reason };
    }
    throw err;
  }
  const leafIdtimestampMs = idtimestampToUnixMs(idtimestamp);
  const window = checkEndorsementWindow(endorsed, leafIdtimestampMs);
  if (!window.ok) {
    return { ok: false, stage: "window", reason: window.reason };
  }

  // 5. Inclusion of the entry's entry-digest (the endorsement is inside
  // its protected header).
  let trustKeys = input.trustKeys;
  if (!trustKeys) {
    try {
      trustKeys = [
        await importEs256PublicKeyFromGrantDataXy64(input.rootPublicKeyXY),
      ];
    } catch {
      return { ok: false, stage: "receipt", reason: "root_invalid" };
    }
  }
  const receipt = await verifyReceiptOfflineWithKeys({
    receiptCbor: input.receiptCbor,
    statement: input.statementCbor,
    trustKeys,
  });
  if (!receipt.ok) {
    return {
      ok: false,
      stage: "receipt",
      reason: receipt.reason ?? "receipt_invalid",
    };
  }

  return {
    ok: true,
    sessionPublicKeyXY: endorsed.sessionPublicKeyXY,
    nbf: endorsed.nbf,
    exp: endorsed.exp,
    leafIdtimestampMs,
  };
}
