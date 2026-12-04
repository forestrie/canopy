export type {
  ReceiptVerifyResult,
  ReceiptVerifyStage,
} from "./receipt-verify-result.js";
/** Canonical grant wire type — owned by @forestrie/encoding (FOR-353, ADR-0048). */
export type { Grant } from "@forestrie/encoding";
export type { VerifyGrantReceiptOfflineInput } from "./verify-grant-receipt-offline.js";
export type { VerifyReceiptOfflineInput } from "./verify-grant-receipt-offline.js";
export { parseReceipt } from "./parse-receipt.js";
/**
 * Receipts of inclusion in the draft -01 form (protocol ADR-0072 D1, D9,
 * D10): decode, encode, and the ts-leaf-data rule.
 */
export {
  decodeInclusionProof,
  decodeInclusionReceipt,
  encodeInclusionProof,
  encodeInclusionReceipt,
  encodeTsLeafData,
  readTsLeafData,
  TS_LEAF_DATA_LENGTH,
  TS_LEAF_DATA_VERSION,
} from "./inclusion-receipt.js";
export type { InclusionProof, InclusionReceipt } from "./inclusion-receipt.js";
export { ReceiptRefusal } from "./receipt-refusal.js";
/**
 * Verifying -01 receipts: the entry-digests a verifier computes from the
 * entry it holds (D2, D3), receipts of inclusion and peak receipts in the
 * shared verify order, and transparent statements (D5, ADR-0073).
 */
export {
  byteStringContent,
  dataHashInput,
  readStatementEnvelope,
  statementEntryDigest,
} from "./statement-entry-digest.js";
export type { StatementEnvelope } from "./statement-entry-digest.js";
export { grantFieldsInnerHash } from "./grant-fields-inner-hash.js";
export {
  checkInclusionReceipt,
  includedPeak,
  verifyInclusionReceipt,
  verifyPeakReceipt,
  verifyReceiptSignature,
} from "./verify-inclusion-receipt.js";
export type { CheckedInclusionReceipt } from "./verify-inclusion-receipt.js";
export type { VerifiedInclusion } from "./verified-inclusion.js";
export {
  HEADER_RECEIPTS,
  verifyTransparentStatement,
} from "./verify-transparent-statement.js";
export type {
  TransparentStatementResult,
  VerifyTransparentStatementInput,
} from "./verify-transparent-statement.js";
export type {
  BuildReceiptOfflineInput,
  ComputedAccumulatorPeak,
  MassifNodeStore,
  ParsedCheckpoint,
} from "./build-receipt-offline.js";
export {
  assembleReceiptFromProof,
  buildReceiptOffline,
  computeAccumulatorPeak,
  openMassifNodeStore,
  parseCheckpoint,
} from "./build-receipt-offline.js";
/** Freshen a stale receipt to the latest sealed state, tile-free (FOR-418). */
export { freshenReceipt } from "./freshen-receipt.js";
export type {
  FreshenReceiptInput,
  FreshenReceiptResult,
} from "./freshen-receipt.js";
/**
 * MMR proof math now lives in @forestrie/merklelog (plan-2607-15 §4 hoist);
 * re-exported here to preserve the receipt-verify public surface.
 */
export { peakMMRIndexes } from "@forestrie/merklelog";
/**
 * `decodeTrustRootFromGenesis` keeps its origin/main signature and
 * behaviour (`Promise<RootVerifyKey>`, including a KS256 v2 bootstrap key
 * resolving without a throw) so pinned consumers (mcp-verify 1.0.0) are
 * unaffected. `decodeTrustRootDetailsFromGenesis` is the additive sibling
 * (plan-2609-07 L3) carrying `bootstrapKeyXy` alongside `key`.
 */
export {
  decodeTrustRootDetailsFromGenesis,
  decodeTrustRootFromGenesis,
} from "./decode-trust-root-from-genesis.js";
export type { DecodedTrustRoot } from "./decoded-trust-root.js";
/**
 * Genesis document label constants (plan-2609-07 L3): exported from the
 * package root so consumers stop redefining them locally (mcp-resolve's own
 * `genesis-binding.ts` did, before this).
 */
export {
  FOREST_GENESIS_LABEL_BOOTSTRAP_KEY,
  FOREST_GENESIS_LABEL_CHAIN_ID,
  FOREST_GENESIS_LABEL_GENESIS_ALG,
  FOREST_GENESIS_LABEL_GENESIS_VERSION,
  FOREST_GENESIS_LABEL_LOG_ID,
  FOREST_GENESIS_LABEL_UNIVOCITY_ADDR,
} from "./forest-genesis-labels.js";
/**
 * Genesis-bound chain binding (plan-2609-07 L3): mirrors mcp-resolve's own
 * `decodeChainBindingFromGenesis` so that consumer can delete its copy.
 */
export { decodeChainBindingFromGenesis } from "./decode-chain-binding-from-genesis.js";
export type { ChainBinding } from "./chain-binding.js";
export { verifyGrantReceiptOffline } from "./verify-grant-receipt-offline.js";
export { verifyReceiptOffline } from "./verify-grant-receipt-offline.js";
/**
 * Caller-supplied trust anchors (FOR-297 "known log key"): verify offline
 * under keys the caller trusts out of band instead of the genesis trust root.
 * See the trust-ladder notes on verifyReceiptOfflineWithKeys.
 */
export {
  verifyEntryReceiptOffline,
  verifyEntryReceiptOfflineWithKeys,
  verifyGrantReceiptOfflineWithKeys,
  verifyReceiptOfflineWithKeys,
} from "./verify-grant-receipt-offline.js";
export type {
  VerifyGrantReceiptOfflineWithKeysInput,
  VerifyReceiptOfflineWithKeysInput,
} from "./verify-grant-receipt-offline.js";
export {
  checkDelegationConstraints,
  idtimestampToUnixMs,
  idtimestampToUnixSeconds,
  resolveDelegatedVerifyKey,
} from "./resolve-delegated-verify-key.js";
export type {
  DelegatedResolution,
  DelegationConstraints,
} from "./resolve-delegated-verify-key.js";
/** Import a raw 64-byte x||y P-256 public key as an ES256 verify key. */
export { importEs256PublicKeyFromGrantDataXy64 } from "./decode-trust-root-cbor.js";
/**
 * KS256 roots in offline verification (plan-2610-03 D4–D6, protocol ADR-0045
 * amendment 2026-10-18). A KS256 root comes only from genesis, a caller-known
 * log key ({@link knownLogKeyFromBytes}: asserts, does not prove) or, for a
 * contract root, a caller-supplied ERC-1271 attestation; never from the
 * delegation coordinator. EOA roots verify by ecrecover; anything else needs
 * an attestation or fails with `ks256_root_not_recovered`.
 */
export { knownLogKeyFromBytes } from "./known-log-key.js";
export { ks256RootFromAddress } from "./decode-trust-root-cbor.js";
export type { ParsedKs256RootKey, RootVerifyKey } from "./root-verify-key.js";
export {
  ERC1271_MAGIC_VALUE,
  decodeKs256Attestation,
  encodeKs256Attestation,
  type Ks256Attestation,
} from "./ks256-attestation.js";
export {
  extractKs256DelegationDigest,
  verifyKs256DelegationCert,
} from "./verify-ks256-delegation.js";
export type { Ks256DelegationEvidence } from "./verify-ks256-delegation.js";
export type { Ks256CertificateDigest } from "@forestrie/delegation-cose";
/**
 * Passkey session-key endorsement v2 (ADR-0064 as amended by ADR-0065):
 * build, assemble, and verify the artifact chaining a passkey log root to the
 * plain-ES256 per-turn session key for a validity window. The endorsement
 * rides inside every endorsed leaf at unprotected label -65801
 * (`COSE_LABEL_SESSION_KEY_ENDORSEMENT`, @forestrie/encoding).
 */
export {
  assembleSessionKeyEndorsement,
  buildSessionKeyEndorsementTbs,
  checkEndorsementWindow,
  DEFAULT_ENDORSEMENT_WINDOW_MS,
  NOT_AFTER_PAYLOAD_KEY,
  NOT_BEFORE_PAYLOAD_KEY,
  SESSION_KEY_ENDORSEMENT_CONTENT_TYPE,
  SESSION_KEY_ENDORSEMENT_V1_CONTENT_TYPE,
  SESSION_KEY_PAYLOAD_KEY,
  verifySessionKeyEndorsement,
} from "./session-key-endorsement.js";
export type {
  EndorsementWindow,
  EndorsementWindowCheck,
  SessionKeyEndorsementFailureReason,
  SessionKeyEndorsementTbs,
  SessionKeyEndorsementVerifyResult,
  VerifySessionKeyEndorsementOptions,
} from "./session-key-endorsement.js";
/**
 * The single offline rung for a passkey-rooted log (ADR-0065 §5): root →
 * endorsement (inside the leaf) → session key → leaf → receipt + window.
 */
export {
  endorsementAdmissionReason,
  extractLeafEndorsement,
  verifyEndorsedLeaf,
} from "./verify-endorsed-leaf.js";
export type {
  EndorsementAdmissionReason,
  VerifyEndorsedLeafInput,
  VerifyEndorsedLeafOptions,
  VerifyEndorsedLeafResult,
  VerifyEndorsedLeafStage,
} from "./verify-endorsed-leaf.js";
export { decodeForestrieGrantCose } from "./decode-forestrie-grant-cose.js";
export { decodeGrantPayload, decodeGrantResponse } from "./grant-codec.js";

/** Deterministic receipt construction (plan-2607-12 Phase 2, FOR-353). */
export {
  HEADER_RECEIPT,
  attachReceiptAndIdtimestampToTransparentStatement,
} from "./attach-transparent-statement-receipt.js";
export { decodeEntryIdHex, entryIdHexToIdtimestampBe8 } from "./entry-id.js";
export type { DecodedEntryId } from "./entry-id.js";

/** Grant commitment hash (ContentHash) — the value the sequencer commits. */
export { grantCommitmentHashFromGrant } from "./grant-commitment.js";
/** Offline grant-leaf lookup from a local massif blob (FOR-344). */
export { findGrantLeafInMassif } from "./find-grant-leaf.js";
export type { LocatedLeaf } from "./find-grant-leaf.js";
/** Re-exported so callers of findGrantLeafInMassif can catch it (FOR-344). */
export { MissingIndexError } from "@forestrie/merklelog";
export {
  accumulatorPayload,
  checkpointConsistencyProof,
  computeCheckpointAccumulator,
  verifyCheckpointChain,
  CheckpointHighSSignatureError,
  CheckpointProtectedHeaderAlgError,
  CheckpointAlgUnsupportedError,
  CheckpointSignedSizeMismatchError,
  ConsistencyChainNotContiguousError,
  EmptyConsistencyProofsError,
  type CheckpointChainLink,
  type CheckpointChainResult,
  type CheckpointConsistencyProof,
} from "./checkpoint-chain.js";
/** One relayed consistency proof; `CheckpointConsistencyProof.proofs` holds
 * the chain of them a checkpoint carries (ADR-0066 D2). */
export type { DecodedConsistencyProof } from "./decode-checkpoint-consistency-proof.js";
/**
 * Known-accumulator snapshot (FOR-297 D5): verify a receipt against a
 * caller-supplied on-chain accumulator read, fully offline. Hoisted from
 * forestrie-cli (plan-2607-34 slice 02 Part B) — see known-accumulator.ts
 * for the trust model and what this package does NOT do (fetch the
 * snapshot over RPC, or proof-path-extend a stale one via massif nodes).
 */
export {
  assertSnapshotBinding,
  decodeKnownAccumulator,
  encodeKnownAccumulator,
  verifyReceiptOfflineAgainstKnownAccumulator,
  type KnownAccumulator,
} from "./known-accumulator.js";
/**
 * Checkpoint-chain trust root with per-link delegation limits and several
 * ERC-1271 attestations (owner ruling D8, receipt-verify 3.2.0): the one
 * shared copy mcp-verify and forestrie-cli use. The high-level verifier
 * folds, matches and judges expiry; the pieces serve callers that match
 * peaks their own way.
 */
export { verifyReceiptAgainstCheckpointChain } from "./verify-receipt-against-checkpoint-chain.js";
export type { VerifyReceiptAgainstCheckpointChainInput } from "./verify-receipt-against-checkpoint-chain.js";
export type {
  CheckpointChainReceiptOutcome,
  CheckpointChainReceiptStage,
} from "./checkpoint-chain-receipt-outcome.js";
export {
  checkCheckpointLinkExpiry,
  checkCheckpointLinkSizeBound,
  makeCheckpointLinkVerifier,
  type CheckpointLinkVerifier,
} from "./checkpoint-link-verifier.js";
export type {
  CheckpointLinkFailure,
  CheckpointLinkRecord,
  CheckpointLinkVerifiedBy,
} from "./checkpoint-link-record.js";
export { selectKs256Attestation } from "./select-ks256-attestation.js";
export {
  summarizeKs256AttestationUsage,
  type Ks256AttestationUnusedReason,
  type Ks256AttestationUsage,
} from "./ks256-attestation-usage.js";
