import type { Grant } from "@forestrie/encoding";
import { grantCommitmentHashFromGrant } from "./grant-commitment.js";
import { decodeTrustRootFromGenesis } from "./decode-trust-root-from-genesis.js";
import { decodeChainBindingFromGenesis } from "./decode-chain-binding-from-genesis.js";
import type { Ks256Attestation } from "./ks256-attestation.js";
import { isParsedKs256RootKey, type RootVerifyKey } from "./root-verify-key.js";
import { checkDelegationConstraints } from "./resolve-delegated-verify-key.js";
import type { ReceiptVerifyResult } from "./receipt-verify-result.js";
import { resolveWithKs256Attestations } from "./select-ks256-attestation.js";
import { ReceiptRefusal } from "./receipt-refusal.js";
import { statementEntryDigest } from "./statement-entry-digest.js";
import {
  checkInclusionReceipt,
  refusalResult,
  verifyReceiptSignature,
  type CheckedInclusionReceipt,
} from "./verify-inclusion-receipt.js";

/**
 * A grant's receipt verified offline. The grant's entry-digest is its inner
 * hash (protocol ADR-0072 D3); the idtimestamp is read from the receipt's
 * ts-leaf-data (D1), never supplied.
 */
export type VerifyGrantReceiptOfflineInput = {
  genesisCbor: Uint8Array;
  receiptCbor: Uint8Array;
  grant: Grant;
  /** See {@link VerifyReceiptOfflineInput.ks256Attestation}. */
  ks256Attestation?: Ks256Attestation;
  /** See {@link VerifyReceiptOfflineInput.ks256Attestations}. */
  ks256Attestations?: readonly Ks256Attestation[];
};

/**
 * Offline grant receipt verify (layers A–C, ADR-0045). Pure over bytes; no network.
 */
export async function verifyGrantReceiptOffline(
  input: VerifyGrantReceiptOfflineInput,
): Promise<ReceiptVerifyResult> {
  // A grant leaf's entry-digest is the grant's inner hash (D3).
  let entryDigest: Uint8Array;
  try {
    entryDigest = await grantCommitmentHashFromGrant(input.grant);
  } catch {
    return { ok: false, stage: "binding", reason: "grant_invalid" };
  }
  return verifyEntryReceiptOffline({
    genesisCbor: input.genesisCbor,
    receiptCbor: input.receiptCbor,
    entryDigest,
    ks256Attestations: attestationCandidates(input),
  });
}

export type VerifyGrantReceiptOfflineWithKeysInput = Omit<
  VerifyGrantReceiptOfflineInput,
  "genesisCbor"
> &
  Pick<VerifyReceiptOfflineWithKeysInput, "trustKeys" | "forestGenesisCbor">;

/**
 * {@link verifyGrantReceiptOffline} under caller-supplied trust keys instead of
 * the genesis trust root — see {@link verifyReceiptOfflineWithKeys} for the
 * trust model this buys (and what it does not).
 */
export async function verifyGrantReceiptOfflineWithKeys(
  input: VerifyGrantReceiptOfflineWithKeysInput,
): Promise<ReceiptVerifyResult> {
  let entryDigest: Uint8Array;
  try {
    entryDigest = await grantCommitmentHashFromGrant(input.grant);
  } catch {
    return { ok: false, stage: "binding", reason: "grant_invalid" };
  }
  return verifyEntryReceiptOfflineWithKeys({
    receiptCbor: input.receiptCbor,
    entryDigest,
    trustKeys: input.trustKeys,
    ks256Attestations: attestationCandidates(input),
    forestGenesisCbor: input.forestGenesisCbor,
  });
}

export type VerifyReceiptOfflineInput = {
  genesisCbor: Uint8Array;
  receiptCbor: Uint8Array;
  /**
   * The Signed Statement as registered, tagged or not: its entry-digest is
   * D2's data-hash, which replaces the unprotected header (ADR-0072 D2), so
   * a statement carrying receipts or other unprotected labels gives the
   * same digest.
   */
  statement: Uint8Array;
  /**
   * ERC-1271 attestation for a KS256 contract root (plan-2610-03 D4). Used
   * only when ecrecover doesn't match the root, and accepted only when it
   * binds the root address, the certificate digest and the genesis chain id.
   */
  ks256Attestation?: Ks256Attestation;
  /**
   * Several attestations (owner ruling D8): the one whose digest and
   * signature hash match the receipt's certificate is used
   * ({@link selectKs256Attestation}). Combined with
   * {@link ks256Attestation} when both are given. When none matches, one
   * still reaches the KS256 check only to name the mismatch: it can never
   * verify the certificate.
   */
  ks256Attestations?: readonly Ks256Attestation[];
};

/**
 * Offline verify of a receipt of inclusion for a Signed Statement: its
 * entry-digest (D2), the genesis trust root, FOR-297 delegation
 * resolution, then the receipt in the -01 verify order.
 */
export async function verifyReceiptOffline(
  input: VerifyReceiptOfflineInput,
): Promise<ReceiptVerifyResult> {
  let entryDigest: Uint8Array;
  try {
    entryDigest = await statementEntryDigest(input.statement);
  } catch (err) {
    return entryRefusal(err);
  }
  return verifyEntryReceiptOffline({
    genesisCbor: input.genesisCbor,
    receiptCbor: input.receiptCbor,
    entryDigest,
    ks256Attestations: attestationCandidates(input),
  });
}

export type VerifyReceiptOfflineWithKeysInput = Omit<
  VerifyReceiptOfflineInput,
  "genesisCbor"
> & {
  /**
   * Caller-known trust keys, tried in order: ES256 `CryptoKey`s or KS256
   * 20-byte addresses ({@link knownLogKeyFromBytes}). For a child-log receipt
   * this is the log OWNER's key (the delegation-cert issuer), NOT the sealer
   * key — the label-1000 cert is verified under these keys and the delegated
   * sealer key is extracted from it, so the anchor survives sealer rotation.
   */
  trustKeys: RootVerifyKey[];
  /**
   * The forest's genesis, read only for the chain id a `ks256Attestation`
   * must match (D6); it supplies no trust keys. Without it an attestation is
   * refused with `ks256_attestation_chain_unbound`.
   */
  forestGenesisCbor?: Uint8Array;
};

/**
 * {@link verifyReceiptOffline} under caller-supplied trust keys instead of the
 * genesis trust root (FOR-297 "known log key"). Standard SCITT relying-party
 * posture: the caller obtained the log owner's key out of band and trusts it.
 *
 * Trust ladder — what this rung gives up relative to its neighbours:
 * - Known log key (this entry): fully offline, but the "key K owns log L"
 *   binding is ASSERTED by the caller's key provenance, not proven; no grant
 *   lifecycle/expiry visibility; no split-view protection.
 * - Grant-chain walk (approach A, open): derives the binding from
 *   `genesis.cbor` + public tiles and adds lifecycle visibility.
 * - Chain-anchored (live or cached accumulator): adds split-view protection —
 *   the contract-enforced on-chain accumulator is the strongest anchor.
 *
 * Do NOT fetch the trust key from the log operator's API or tile store — that
 * silently reintroduces the operator trust this entry exists to remove.
 */
export async function verifyReceiptOfflineWithKeys(
  input: VerifyReceiptOfflineWithKeysInput,
): Promise<ReceiptVerifyResult> {
  let entryDigest: Uint8Array;
  try {
    entryDigest = await statementEntryDigest(input.statement);
  } catch (err) {
    return entryRefusal(err);
  }
  return verifyEntryReceiptOfflineWithKeys({
    receiptCbor: input.receiptCbor,
    entryDigest,
    trustKeys: input.trustKeys,
    ks256Attestations: attestationCandidates(input),
    forestGenesisCbor: input.forestGenesisCbor,
  });
}

/** An entry that cannot give an entry-digest, refused at stage `binding`. */
function entryRefusal(err: unknown): ReceiptVerifyResult {
  if (err instanceof ReceiptRefusal) {
    return { ok: false, stage: "binding", reason: err.reason };
  }
  throw err;
}

/**
 * Every attestation the caller supplied: the list, then the singular field
 * (kept for 3.1.0 callers).
 */
function attestationCandidates(input: {
  ks256Attestation?: Ks256Attestation | undefined;
  ks256Attestations?: readonly Ks256Attestation[] | undefined;
}): Ks256Attestation[] {
  return [
    ...(input.ks256Attestations ?? []),
    ...(input.ks256Attestation ? [input.ks256Attestation] : []),
  ];
}

/**
 * The forest's chain id from its genesis chain binding, or `undefined` when
 * the genesis carries none (an attestation then can't be bound, D6).
 */
function genesisChainIdOrUndefined(
  genesisCbor: Uint8Array,
): bigint | undefined {
  try {
    return BigInt(decodeChainBindingFromGenesis(genesisCbor).chainId);
  } catch {
    return undefined;
  }
}

/**
 * A receipt of inclusion for an entry-digest the caller computed from the
 * entry it holds (D10.5), under the genesis trust root.
 */
export async function verifyEntryReceiptOffline(input: {
  genesisCbor: Uint8Array;
  receiptCbor: Uint8Array;
  entryDigest: Uint8Array;
  ks256Attestations?: readonly Ks256Attestation[];
}): Promise<ReceiptVerifyResult> {
  let trustRoot: RootVerifyKey;
  try {
    trustRoot = await decodeTrustRootFromGenesis(input.genesisCbor);
  } catch {
    return { ok: false, stage: "parse", reason: "genesis_invalid" };
  }
  return verifyEntryReceiptOfflineWithKeys({
    receiptCbor: input.receiptCbor,
    entryDigest: input.entryDigest,
    trustKeys: [trustRoot],
    ks256Attestations: input.ks256Attestations,
    forestGenesisCbor: input.genesisCbor,
  });
}

/**
 * The trust-key core every offline path runs: the receipt's own checks in
 * the -01 order up to the signature ({@link checkInclusionReceipt}), then
 * the (possibly delegated, FOR-297) verify key resolved against
 * `trustKeys`, the delegation's coverage and validity windows, and the
 * signature over the peak. Receipts are always ES256, so a KS256 trust key
 * only ever verifies the delegation certificate.
 */
export async function verifyEntryReceiptOfflineWithKeys(input: {
  receiptCbor: Uint8Array;
  entryDigest: Uint8Array;
  trustKeys: RootVerifyKey[];
  ks256Attestations?: readonly Ks256Attestation[];
  /** The forest genesis, read only for the chain id an attestation binds. */
  forestGenesisCbor?: Uint8Array;
}): Promise<ReceiptVerifyResult> {
  let checked: CheckedInclusionReceipt;
  try {
    checked = await checkInclusionReceipt(input.receiptCbor, input.entryDigest);
  } catch (err) {
    return refusalResult(err);
  }

  if (!input.trustKeys.length) {
    return { ok: false, stage: "signature", reason: "no_es256_trust_key" };
  }

  // FOR-297: when the receipt was signed by a DELEGATED key, verify the
  // label-1000 delegation certificate under the trust keys and try the
  // delegated key first. A cert present but not chaining to a trust key is a
  // hard failure — do not silently fall back to the trust key (which cannot
  // verify a delegated-signed receipt anyway).
  // D8: the attestations made for THIS receipt's certificate (digest and
  // signature hash), tried in order; none matching, a stand-in only names
  // the mismatch.
  const { resolution: delegation } = await resolveWithKs256Attestations(
    input.receiptCbor,
    input.trustKeys,
    [...(input.ks256Attestations ?? [])],
    input.forestGenesisCbor
      ? genesisChainIdOrUndefined(input.forestGenesisCbor)
      : undefined,
  );
  if (delegation.kind === "broken") {
    return {
      ok: false,
      stage: "signature",
      reason: delegation.reason ?? "delegation_invalid",
    };
  }
  const es256TrustKeys = input.trustKeys.filter(
    (k): k is CryptoKey => !isParsedKs256RootKey(k),
  );
  if (delegation.kind === "root-only" && !es256TrustKeys.length) {
    // A KS256 root never signs a receipt; without a certificate there is no
    // ES256 key to check it with.
    return {
      ok: false,
      stage: "signature",
      reason: "ks256_root_requires_delegation",
    };
  }
  const verifyKeys =
    delegation.kind === "resolved"
      ? [delegation.delegatedKey, ...es256TrustKeys]
      : es256TrustKeys;

  // FOR-420: a resolved delegation cert authorizes its key only within an MMR
  // coverage window and validity window, checked against the leaf's index
  // and the idtimestamp its ts-leaf-data carries.
  if (delegation.kind === "resolved" && delegation.constraints) {
    const check = checkDelegationConstraints(
      delegation.constraints,
      checked.inclusion.mmrIndex,
      checked.inclusion.idtimestamp,
    );
    if (!check.ok) {
      return { ok: false, stage: "signature", reason: check.reason };
    }
  }

  if (
    !(await verifyReceiptSignature(
      checked.receipt,
      checked.inclusion.peak,
      verifyKeys,
    ))
  ) {
    return { ok: false, stage: "signature", reason: "signature_invalid" };
  }
  return { ok: true, stage: "binding", inclusion: checked.inclusion };
}
