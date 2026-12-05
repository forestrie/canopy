/**
 * COSE Sign1 helpers for register-statement: extract statement `kid` and compare to
 * **`grantData`**-derived binding from the Forestrie-Grant payload (Plan 0005).
 *
 * Grant bytes come from **Authorization: Forestrie-Grant** only — no R2 fetch or
 * X-Grant-Location path (Plan 0008).
 */

import {
  decodeCborDeterministic,
  decodeCoseSign1,
  COSE_KID,
} from "@forestrie/encoding";
import { custodianStatementKidFromXyGrantData } from "../grant/custodian-statement-kid.js";
import { grantDataToBytes } from "../grant/grant-data.js";
import type { Grant } from "../grant/types.js";
import { statementSignerBindingBytes } from "../grant/statement-signer-binding.js";
import { CBOR_CONTENT_TYPES } from "../cbor-api/cbor-content-types.js";
import { cborResponse } from "../cbor-api/cbor-response.js";

/**
 * Extract signer (kid) from COSE Sign1 bytes. Returns Uint8Array of kid if present, else null.
 */
export function getSignerFromCoseSign1(
  coseSign1Bytes: Uint8Array,
): Uint8Array | null {
  const sign1 = decodeCoseSign1(coseSign1Bytes);
  if (sign1 === null) return null;
  let protectedMap: unknown;
  try {
    protectedMap = decodeCborDeterministic(sign1.protectedBstr);
  } catch {
    return null;
  }
  if (!(protectedMap instanceof Map)) return null;
  const kid = protectedMap.get(COSE_KID);
  // Binding requires raw bytes (bstr). String kid would be UTF-8 encoded and not match grantData-derived binding.
  if (kid instanceof Uint8Array) return kid;
  return null;
}

/**
 * Compare statement COSE `kid` with grant binding bytes (byte equality).
 */
export function signerMatchesGrant(
  statementSigner: Uint8Array | null,
  grantSigner: Uint8Array,
): boolean {
  if (!statementSigner || statementSigner.length !== grantSigner.length)
    return false;
  for (let i = 0; i < grantSigner.length; i++) {
    if (statementSigner[i] !== grantSigner[i]) return false;
  }
  return true;
}

/**
 * Register-statement: COSE `kid` must equal {@link statementSignerBindingBytes} **or**, for
 * 64-byte ES256 **x||y** `grantData`, the 16-byte Custodian profile kid (bootstrap KMS Sign1).
 */
export function signerMatchesStatementRegistrationGrant(
  statementSigner: Uint8Array | null,
  grant: Grant,
): boolean {
  const primaryBinding = statementSignerBindingBytes(grant);
  if (primaryBinding.length === 0) return false;
  if (signerMatchesGrant(statementSigner, primaryBinding)) return true;

  const gd = grantDataToBytes(grant.grantData);
  if (gd.length !== 64 || !statementSigner || statementSigner.length !== 16) {
    return false;
  }
  try {
    const custodianKid = custodianStatementKidFromXyGrantData(gd);
    return signerMatchesGrant(statementSigner, custodianKid);
  } catch {
    return false;
  }
}

/** Problem detail body for admission failures (Concise Problem Details, CBOR). */
function grantAuthProblem(
  status: 400 | 401 | 402 | 403,
  title: string,
  detail: string,
  reason?: string,
): Response {
  const body: Record<string, unknown> = {
    type: "about:blank",
    title,
    status,
    detail,
  };
  if (reason) body.reason = reason;
  return cborResponse(body, status, {
    "content-type": CBOR_CONTENT_TYPES.PROBLEM_CBOR,
  });
}

export const GrantAuthErrors = {
  /** kid ≠ the resolved binding (grantData x, custodian kid, or the endorsed session x). */
  signerMismatch: () =>
    grantAuthProblem(
      403,
      "Forbidden",
      "Statement signer does not match the grant's signer binding (grantData, or the endorsed session key).",
      "signer_mismatch",
    ),
  /**
   * A statement the strict envelope refuses, or whose own alg is -65800
   * (protocol ADR-0072 D2, D4): checked before the signer source, under
   * the envelope's stable reason.
   */
  statementRefused: (reason: string, detail: string) =>
    reason === "endorsement_invalid"
      ? GrantAuthErrors.endorsementInvalid(detail)
      : grantAuthProblem(400, "Invalid Statement", detail, reason),
  /**
   * Endorsement rejections (ADR-0065 §4 as protocol ADR-0071 §4 amends
   * it) — distinct reasons, and admission never falls back to the
   * grantData binding when one of these fires. Only the protected header
   * is read for an endorsement: the unprotected header is ignored (plan
   * decision V45), so nothing there is refused.
   */
  endorsementInvalid: (detail?: string) =>
    grantAuthProblem(
      403,
      "Forbidden",
      detail ??
        "Session-key endorsement is malformed, at the retired protected -65801, of the wrong algorithm, or not a version 3 token.",
      "endorsement_invalid",
    ),
  endorsementRootMismatch: (detail?: string) =>
    grantAuthProblem(
      403,
      "Forbidden",
      detail ??
        "Session-key endorsement does not verify under this grant's grantData root.",
      "endorsement_root_mismatch",
    ),
  endorsementUvRequired: () =>
    grantAuthProblem(
      403,
      "Forbidden",
      "Grant requires user verification (GF_REQUIRES_USER_VERIFICATION) but the endorsement's assertion lacks UV.",
      "endorsement_uv_required",
    ),
  endorsementExpired: (detail?: string) =>
    grantAuthProblem(
      403,
      "Forbidden",
      detail ?? "Session-key endorsement is outside its validity window.",
      "endorsement_expired",
    ),
};
