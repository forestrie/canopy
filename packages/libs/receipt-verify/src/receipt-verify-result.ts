import type { VerifiedInclusion } from "./verified-inclusion.js";

/** Failure stage for falsifiable tests and CLI exit messaging (ADR-0045). */
export type ReceiptVerifyStage =
  | "parse"
  | "signature"
  | "inclusion"
  | "binding";

export type ReceiptVerifyResult = {
  ok: boolean;
  stage: ReceiptVerifyStage;
  /**
   * Present when ok === false; a stable snake_case token. For a receipt of
   * inclusion it is the reason the shared -01 vectors name.
   */
  reason?: string;
  /** Present when ok === true for a receipt of inclusion. */
  inclusion?: VerifiedInclusion;
};
