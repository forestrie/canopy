import type { GrantReceiptVerifyOutcome } from "../grant/grant-receipt-verify.js";

export interface GrantAuthorizeFailure {
  response: Response;
  outcome: GrantReceiptVerifyOutcome;
  /** The receipt-verify refusal reason, when there is one. */
  reason?: string;
  verifyKeyCount: number;
  hasDelegationCert: boolean;
}

export type GrantAuthorizeResult =
  | { ok: true }
  | ({ ok: false } & GrantAuthorizeFailure);
