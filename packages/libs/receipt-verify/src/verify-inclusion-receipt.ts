/**
 * Verifying a -01 receipt of inclusion, in the order every Forestrie
 * verifier applies (protocol `scripts/check-vectors.py` `verify_inclusion`,
 * go-merklelog `VerifyInclusionReceipt`):
 *
 * 1. decode (`receipt_malformed`);
 * 2. the protected header walk under ADR-0072 D6 as ADR-0075 amends it
 *    (`@forestrie/encoding`'s reasons);
 * 3. vds, the supported value 3 (`vds_unsupported`, D7), then crit with
 *    its implemented labels {1, 4, 395}, in that order of verdicts;
 * 4. a detached payload (`receipt_malformed`, D10.2);
 * 5. exactly one proof (`receipt_malformed`, D10.3);
 * 6. no ts-leaf-data on an interior node's proof (`receipt_malformed`,
 *    D10.1);
 * 7. the leaf's ts-leaf-data (`ts_leaf_data_unsupported`, D1);
 * 8. the leaf from the caller's entry-digest and the checked walk
 *    (`path_too_long`, `receipt_malformed`, D10.4); no check of where the
 *    path ends, since every -01 node value commits its position (V35);
 * 9. low-s whatever the alg (`signature_malleable`);
 * 10. alg the integer -7, and the signature over the peak
 *    (`signature_invalid`).
 *
 * The entry-digest comes from the entry the caller holds, never from the
 * receipt (D10.5). The alg rule is the receipt's, so it lives here, not in
 * `@forestrie/encoding`'s generic COSE verifier.
 */
import {
  COSE_ALG_ES256,
  CborDecodeError,
  CborFloat,
  COSE_LABEL_VDS,
  VDS_MMR_CONSISTENCY,
  checkProtectedHeaderCrit,
  walkProtectedHeader,
  encodeSigStructure,
  isLowS,
  type CoseLabel,
} from "@forestrie/encoding";
import {
  includedRootChecked,
  indexHeight,
  InclusionPathError,
  LeafIndexOverflow,
  leafValue,
} from "@forestrie/merklelog";
import {
  decodeInclusionReceipt,
  readTsLeafData,
  type InclusionReceipt,
} from "./inclusion-receipt.js";
import { ReceiptRefusal } from "./receipt-refusal.js";
import type {
  ReceiptVerifyResult,
  ReceiptVerifyStage,
} from "./receipt-verify-result.js";
import { SubtleHasher } from "./subtle-hasher.js";
import type { VerifiedInclusion } from "./verified-inclusion.js";

const COSE_LABEL_ALG = 1;
const COSE_LABEL_KID = 4;
/** The labels a receipt of inclusion's crit may list. */
const INCLUSION_HEADER_LABELS: readonly CoseLabel[] = [
  COSE_LABEL_ALG,
  COSE_LABEL_KID,
  COSE_LABEL_VDS,
];
const MAX_UINT64 = (1n << 64n) - 1n;

/** A receipt that passed steps 1 to 10 except the signature. */
export type CheckedInclusionReceipt = {
  receipt: InclusionReceipt;
  inclusion: VerifiedInclusion;
};

/**
 * Steps 1 to 9 and the alg half of step 10: everything but the signature,
 * which needs the caller's keys.
 *
 * @throws {ReceiptRefusal} with the step's reason
 */
export async function checkInclusionReceipt(
  receiptCbor: Uint8Array,
  entryDigest: Uint8Array,
): Promise<CheckedInclusionReceipt> {
  const receipt = decodeInclusionReceipt(receiptCbor);
  const header = readReceiptHeader(receipt.protectedHeader);
  const inclusion = await includedPeak(receipt, entryDigest);
  refuseHighS(receipt.signature);
  requireEs256(header);
  return { receipt, inclusion };
}

/**
 * Steps 4 to 8, which need no key: the one proof, its ts-leaf-data, and the
 * peak the entry's leaf reaches. A verifier anchored elsewhere than the
 * receipt's signature (an on-chain accumulator, a checkpoint chain) matches
 * this peak, and needs no check of its position: every -01 node value
 * commits its own (V35).
 *
 * @throws {ReceiptRefusal} with the step's reason
 */
export async function includedPeak(
  receipt: InclusionReceipt,
  entryDigest: Uint8Array,
): Promise<VerifiedInclusion> {
  if (receipt.payload !== null) {
    throw new ReceiptRefusal(
      "receipt_malformed",
      "an attached payload; the peak is always detached (D10.2)",
    );
  }
  if (receipt.proofs.length !== 1) {
    throw new ReceiptRefusal(
      "receipt_malformed",
      `a Forestrie receipt carries exactly one inclusion proof, got ${receipt.proofs.length} (D10.3)`,
    );
  }
  const { mmrIndex, path, tsLeafData } = receipt.proofs[0]!;
  refuseInteriorTsLeafData(mmrIndex, tsLeafData);
  // An entry is a leaf, so its check reads ts-leaf-data whatever the index:
  // absent at an interior index is ts_leaf_data_unsupported.
  const idtimestamp = readTsLeafData(tsLeafData);
  const hasher = new SubtleHasher();
  let leaf: Uint8Array;
  try {
    leaf = await leafValue(hasher, mmrIndex, tsLeafData!, entryDigest);
  } catch (err) {
    if (err instanceof LeafIndexOverflow) {
      // The same refusal the checked walk makes for this index.
      throw new ReceiptRefusal("path_too_long", err.message);
    }
    throw err;
  }
  const peak = await walk(hasher, mmrIndex, leaf, path);
  return { mmrIndex, idtimestamp, peak };
}

/**
 * Verify a receipt of inclusion for an entry under ES256 keys the caller
 * holds directly (no delegation certificate is read; see
 * `verifyReceiptOfflineWithKeys` for the trust-root path).
 */
export async function verifyInclusionReceipt(input: {
  receiptCbor: Uint8Array;
  entryDigest: Uint8Array;
  verifyKeys: readonly CryptoKey[];
}): Promise<ReceiptVerifyResult> {
  let checked: CheckedInclusionReceipt;
  try {
    checked = await checkInclusionReceipt(input.receiptCbor, input.entryDigest);
  } catch (err) {
    return refusalResult(err);
  }
  if (
    !(await verifyReceiptSignature(
      checked.receipt,
      checked.inclusion.peak,
      input.verifyKeys,
    ))
  ) {
    return { ok: false, stage: "signature", reason: "signature_invalid" };
  }
  return { ok: true, stage: "binding", inclusion: checked.inclusion };
}

/**
 * Verify a peak receipt (D9): a complete receipt of inclusion with an empty
 * path, its node value the peak. A leaf peak carries the leaf's
 * ts-leaf-data, held to the leaf rule, and, given the leaf's entry-digest,
 * must rebuild the peak. Follows `verify_peak_receipt`, and is deliberately
 * stricter in one respect: the reference checks only vds on the header,
 * while a peak receipt is a receipt of inclusion, so spec section 1.3's
 * header rules (the crit walk, alg the integer -7) apply as they do to
 * every receipt. A divergence on a crafted header is a vector to add in
 * protocol, not a rule to drop here.
 */
export async function verifyPeakReceipt(input: {
  receiptCbor: Uint8Array;
  peak: Uint8Array;
  verifyKeys: readonly CryptoKey[];
  leafEntryDigest?: Uint8Array;
}): Promise<ReceiptVerifyResult & { mmrIndex?: bigint }> {
  try {
    const receipt = decodeInclusionReceipt(input.receiptCbor);
    const header = readReceiptHeader(receipt.protectedHeader);
    if (receipt.payload !== null) {
      throw new ReceiptRefusal("receipt_malformed", "an attached payload");
    }
    if (receipt.proofs.length !== 1) {
      throw new ReceiptRefusal(
        "receipt_malformed",
        "a peak receipt carries exactly one proof",
      );
    }
    const { mmrIndex, path, tsLeafData } = receipt.proofs[0]!;
    if (path.length !== 0) {
      throw new ReceiptRefusal(
        "receipt_malformed",
        "a peak receipt has an empty path",
      );
    }
    if (mmrIndex === MAX_UINT64) {
      // An empty path never reaches the checked walk, so refuse it here (V35).
      throw new ReceiptRefusal(
        "path_too_long",
        "an index whose position does not fit 8 bytes",
      );
    }
    refuseInteriorTsLeafData(mmrIndex, tsLeafData);
    if (indexHeight(mmrIndex) === 0) {
      readTsLeafData(tsLeafData); // a leaf peak is held to the leaf rule (D1)
    }
    if (input.leafEntryDigest !== undefined && tsLeafData !== null) {
      const leaf = await leafValue(
        new SubtleHasher(),
        mmrIndex,
        tsLeafData,
        input.leafEntryDigest,
      );
      if (!bytesEqual(leaf, input.peak)) {
        throw new ReceiptRefusal(
          "signature_invalid",
          "the ts-leaf-data does not rebuild the peak from the leaf's entry-digest",
        );
      }
    }
    refuseHighS(receipt.signature);
    requireEs256(header);
    if (
      !(await verifyReceiptSignature(receipt, input.peak, input.verifyKeys))
    ) {
      throw new ReceiptRefusal("signature_invalid");
    }
    return { ok: true, stage: "binding", mmrIndex };
  } catch (err) {
    return refusalResult(err);
  }
}

/**
 * The receipt's ES256 signature over `peak` (its Sig_structure with the
 * peak as the detached payload) verifies under one of `keys`.
 */
export async function verifyReceiptSignature(
  receipt: InclusionReceipt,
  peak: Uint8Array,
  keys: readonly CryptoKey[],
): Promise<boolean> {
  if (receipt.signature.length !== 64) return false;
  const signed = encodeSigStructure(
    receipt.protectedHeader,
    new Uint8Array(0),
    peak,
  );
  for (const key of keys) {
    try {
      if (
        await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          receipt.signature as BufferSource,
          signed as BufferSource,
        )
      ) {
        return true;
      }
    } catch {
      // a key of another kind does not verify
    }
  }
  return false;
}

/** The failure result for a refusal, with its stage. */
export function refusalResult(err: unknown): ReceiptVerifyResult {
  if (err instanceof ReceiptRefusal) {
    return { ok: false, stage: stageOf(err.reason), reason: err.reason };
  }
  throw err;
}

function stageOf(reason: string): ReceiptVerifyStage {
  switch (reason) {
    case "signature_invalid":
    case "signature_malleable":
      return "signature";
    default:
      return "parse";
  }
}

/**
 * Steps 2 and 3: the header walk, then vds (D7), then crit. Without `trustedVds` a
 * supported value is required (`vds_unsupported`); with one, as an
 * inclusion check against a trusted accumulator holds, the value must equal
 * it (`vds_mismatch`), and an absent or non-uint vds is `vds_unsupported`
 * either way (spec section 1.2, item 5).
 *
 * @throws {ReceiptRefusal} with the step's reason
 */
export function readReceiptHeader(
  protectedHeader: Uint8Array,
  trustedVds?: number,
): Map<CoseLabel, unknown> {
  let header: Map<CoseLabel, unknown>;
  try {
    header = walkProtectedHeader(protectedHeader);
  } catch (err) {
    if (err instanceof CborDecodeError) {
      throw new ReceiptRefusal(err.reason, err.message);
    }
    throw err;
  }
  const vds = header.get(COSE_LABEL_VDS);
  if (
    !isInteger(vds) ||
    BigInt(vds) < 0n ||
    (trustedVds === undefined && BigInt(vds) !== BigInt(VDS_MMR_CONSISTENCY))
  ) {
    throw new ReceiptRefusal(
      "vds_unsupported",
      `vds is absent, not an unsigned integer, or not the supported value ${VDS_MMR_CONSISTENCY} (D7)`,
    );
  }
  if (trustedVds !== undefined && BigInt(vds) !== BigInt(trustedVds)) {
    throw new ReceiptRefusal(
      "vds_mismatch",
      `vds ${vds} is not the trusted value ${trustedVds} (D7)`,
    );
  }
  try {
    checkProtectedHeaderCrit(header, INCLUSION_HEADER_LABELS);
  } catch (err) {
    if (err instanceof CborDecodeError) {
      throw new ReceiptRefusal(err.reason, err.message);
    }
    throw err;
  }
  return header;
}

/**
 * D10.1: ts-leaf-data is present exactly for a leaf, so on an interior node
 * it is malformed, whatever its shape. 2^64-1 is exempt: its position wraps,
 * and the walk refuses it as path_too_long (V35).
 */
function refuseInteriorTsLeafData(
  mmrIndex: bigint,
  tsLeafData: Uint8Array | null,
): void {
  if (
    tsLeafData !== null &&
    mmrIndex < MAX_UINT64 &&
    indexHeight(mmrIndex) > 0
  ) {
    throw new ReceiptRefusal(
      "receipt_malformed",
      `ts-leaf-data on interior mmr index ${mmrIndex} (D10.1)`,
    );
  }
}

async function walk(
  hasher: SubtleHasher,
  mmrIndex: bigint,
  node: Uint8Array,
  path: Uint8Array[],
): Promise<Uint8Array> {
  try {
    return await includedRootChecked(hasher, mmrIndex, node, path);
  } catch (err) {
    if (err instanceof InclusionPathError) {
      throw new ReceiptRefusal(err.reason, err.message);
    }
    throw err;
  }
}

/** A receipt's signature is low-s whatever its alg. */
function refuseHighS(signature: Uint8Array): void {
  if (signature.length === 64 && !isLowS(signature)) {
    throw new ReceiptRefusal("signature_malleable", "a high-s ES256 signature");
  }
}

/** alg is the integer -7 (ADR-0075 D3): a float equal to -7 is not ES256. */
function requireEs256(header: Map<CoseLabel, unknown>): void {
  const alg = header.get(COSE_LABEL_ALG);
  if (!isInteger(alg) || BigInt(alg) !== BigInt(COSE_ALG_ES256)) {
    throw new ReceiptRefusal(
      "signature_invalid",
      "a receipt of inclusion is signed with ES256 (alg -7)",
    );
  }
}

function isInteger(v: unknown): v is number | bigint {
  if (v instanceof CborFloat) return false;
  return (
    (typeof v === "number" && Number.isInteger(v)) || typeof v === "bigint"
  );
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a[i]! ^ b[i]!;
  return x === 0;
}
