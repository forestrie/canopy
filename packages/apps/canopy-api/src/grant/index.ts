/**
 * Grant format (Plan 0001 Step 1): CBOR encode/decode and types.
 */

export {
  decodeGrantPayload,
  decodeGrantResponse,
  encodeGrantForResponse,
  encodeGrantPayload,
} from "@forestrie/encoding";
export {
  grantCommitmentHashFromGrant,
  grantCommitmentHashToHex,
} from "./grant-commitment.js";
export {
  hasAuthLogClass,
  hasCreateAndExtend,
  hasDataLogClass,
  hasExtendCapability,
  isDataLogStatementGrantFlags,
} from "./grant-flags.js";
export { grantStoragePath } from "./storage-path.js";
export {
  grantDataToBytes,
  type Grant,
  type GrantAssembly,
  type GrantData,
  type GrantRequest,
  type GrantResult,
} from "./types.js";
export {
  decodeTransparentStatement,
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
} from "./transparent-statement.js";
export {
  bytesToUuid,
  LOG_ID_BYTES,
  logIdBytesToCustodianLowerHex,
  uuidToBytes,
} from "./uuid-bytes.js";
export {
  verifyGrantReceipt,
  type GrantReceiptVerifyOutcome,
} from "./grant-receipt-verify.js";
export {
  isPublishCheckpointStatementAuthGrant,
  isStatementRegistrationGrant,
  statementSignerBindingBytes,
} from "./statement-signer-binding.js";
