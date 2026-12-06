/**
 * @forestrie/encoding — shared CBOR/COSE wire helpers consumed by canopy-api,
 * forestrie-ingress, and Custodian signing paths. One encoder per artifact;
 * sign and verify must share identical bytes (see {@link encodeSigStructure}).
 *
 * Grant and statement shapes align with
 * [grants.md](https://github.com/forestrie/canopy/blob/main/docs/grants.md)
 * and Univocity `PublishGrant` —
 * [ARC-0019](https://github.com/forestrie/devdocs/blob/main/arc/arc-0019-grant-verification-model.md).
 */

export { compareCanonicalKeys } from "./canonical-key-order.js";
export { encodeCborBstr } from "./encode-cbor-bstr.js";
export { encodeCborDeterministic } from "./encode-cbor-deterministic.js";
export { CborDecodeError, type CborDecodeReason } from "./cbor-decode-error.js";
export { CborFloat } from "./cbor-float.js";
export { CborSimple } from "./cbor-simple.js";
export { CborTag } from "./cbor-tag.js";
export { decodeCborDeterministic } from "./decode-cbor-deterministic.js";
/**
 * The one CBOR head reader and item walker, and the policy type they read
 * under: every reader of CBOR in canopy walks items with these.
 */
export {
  type CborFault,
  type CborReaderPolicy,
  MAX_NESTING_DEPTH,
} from "./cbor-reader-policy.js";
export { type CborHead, readCborHead } from "./read-cbor-head.js";
export { type CborItem, walkCborItem } from "./walk-cbor-item.js";
/** The one strict COSE_Sign1 reader. */
export {
  type DecodeCoseSign1Options,
  decodeCoseSign1,
  readCoseSign1,
} from "./decode-cose-sign1.js";
export type { DecodedCoseSign1 } from "./decoded-cose-sign1.js";
export {
  type CoseLabel,
  checkProtectedHeaderCrit,
  decodeProtectedHeader,
  walkProtectedHeader,
} from "./decode-protected-header.js";
export { encodeSigStructure } from "./encode-sig-structure.js";
export {
  COSE_ALG,
  COSE_CTY,
  COSE_CWT_CLAIMS,
  COSE_KID,
  type CoseProtectedHeaderOptions,
  CWT_IAT,
  CWT_ISS,
  CWT_SUB,
  type CwtClaims,
  encodeCoseProtectedMapBytes,
  encodeCoseProtectedWithKid,
} from "./encode-cose-protected.js";
export {
  COSE_LABEL_ALG,
  COSE_LABEL_CRIT,
  COSE_LABEL_DELEGATION_PROOF,
  COSE_LABEL_KCWT,
  COSE_LABEL_PEAK_RECEIPTS,
  COSE_LABEL_TREE_SIZE_2,
  COSE_LABEL_TYP,
  VDS_MMR_CONSISTENCY,
  COSE_LABEL_VDP,
  COSE_LABEL_VDS,
  VDP_CONSISTENCY_PROOF_KEY,
  VDP_INCLUSION_PROOF_KEY,
} from "./cose-labels.js";
export {
  COSE_CRV_P256,
  COSE_EC2_CRV,
  COSE_EC2_X,
  COSE_EC2_Y,
  COSE_KEY_ALG,
  COSE_KEY_KTY,
  COSE_KTY_EC2,
} from "./cose-key-labels.js";
export { readProtectedTreeSize2 } from "./cose-protected-tree-size.js";
export { encodeCoseSign1Statement } from "./encode-cose-sign1-statement.js";
export { signCoseSign1Statement } from "./sign-cose-sign1-statement.js";
export { base64UrlDecode, base64UrlEncode } from "./base64url.js";
export {
  algToCurve,
  COSE_ALG_ES256,
  COSE_ALG_ES256_WEBAUTHN,
  COSE_ALG_KS256,
  COSE_LABEL_SESSION_KEY_ENDORSEMENT,
  type CoseAlgorithm,
  WEBAUTHN_ENVELOPE_LABEL,
  extractAlgFromProtected,
  isLowS,
  ProtectedHeaderAlgError,
  readProtectedAlg,
  type ParsedEcPublicKey,
  type ParsedVerifyKey,
  type VerifyCoseSign1Options,
  verifyCoseSign1,
  verifyCoseSign1WithParsedKey,
} from "./verify-cose-sign1.js";
export {
  type DelegateKeyVoucherClaims,
  type VerifyDelegateKeyVoucherOptions,
  parseRegistrarKeyXY,
  verifyDelegateKeyVoucher,
  type VerifyDelegateKeyVoucherResult,
} from "./verify-delegate-key-voucher.js";
export { coseKeyThumbprintUriP256 } from "./cose-key-thumbprint.js";
/** The one integer-keyed map normaliser (V42). */
export { intKeyedMap } from "./int-keyed-map.js";
export { encodeCoseSign1Raw } from "./encode-cose-sign1-raw.js";
export { mergeUnprotectedIntoCoseSign1 } from "./merge-cose-sign1-unprotected.js";

/**
 * Grant wire layer (ADR-0048): encoding is the single owner of grant wire
 * shapes and codecs. `@forestrie/grant-builder` (signs) and
 * `@forestrie/receipt-verify` (verifies) both import from here; neither
 * depends on the other.
 */

/** Grant wire type + grantData variants. */
export type { Grant } from "./grant.js";
export { grantDataToBytes } from "./grant-data.js";
export type { GrantData, GrantDataEs256Xy } from "./grant-data.js";

/** Grant CBOR encode/decode (Forestrie-Grant v0). */
export {
  decodeGrantPayload,
  decodeGrantResponse,
  encodeGrantForResponse,
  encodeGrantPayload,
} from "./grant-codec.js";

/**
 * The grant inner hash's pre-image (ADR-0072 D3, ADR-0076): the one core
 * receipt-verify and grant-builder each hash.
 */
export { grantInnerHashPreimage } from "./grant-inner-hash-preimage.js";
export { GrantPayloadMismatchError } from "./grant-payload-mismatch-error.js";

/** Canonical (tag-free) byte and text string emit helpers. */
export { appendCborBstr, appendCborText } from "./append-cbor-string.js";
/** The one CBOR head writer (shortest form, full uint64 range). */
export { appendHead, encodeHead } from "./cbor-head.js";
/** Byte concatenation shared by the writers and receipt-verify. */
export { concatByteList, concatBytes } from "./concat-bytes.js";
/** The one byte-array equality for canopy's packages. */
export { bytesEqual } from "./bytes-equal.js";
/** Grant maxHeight / minGrowth conversion (shared with receipt-verify). */
export { grantUintFromCbor, grantUintToCbor } from "./grant-uint.js";

/** Log id (UUID) wire helpers. */
export {
  LOG_ID_BYTES,
  WIRE_LOG_ID_BYTES,
  bytesToUuid,
  fromPaddedWire32,
  logIdBytesToCustodianLowerHex,
  logIdToStorageSegment,
  parseLogIdSegment,
  toPaddedWire32,
  uuidToBytes,
} from "./uuid-bytes.js";
export type { LogId } from "./uuid-bytes.js";

/** uint64 validation and the be8 BLOB storage form (DO SQLite). */
export { UINT64_MAX, toUint64 } from "./uint64.js";
export { decodeUint64Be8, encodeUint64Be8 } from "./uint64-be8.js";
