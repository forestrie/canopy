/**
 * A grant's receipt of inclusion, verified in the shared -01 order
 * (`@forestrie/receipt-verify`'s `checkInclusionReceipt`, then the
 * signature over the peak it reaches): the leaf is rebuilt from the
 * grant's entry-digest, the inner hash of its fields (protocol ADR-0072
 * D3), and the receipt's own ts-leaf-data (D1), never from anything the
 * request carries beside it. The grant's idtimestamp is the receipt's.
 *
 * The verify keys come from {@link ReceiptAuthorityResolver}: the owner
 * log's trust root, or the key a label-1000 delegation certificate on the
 * receipt chains to it. KS256 roots verify delegation certificates only, so
 * only ES256 keys reach the receipt's signature.
 */

import {
  ReceiptRefusal,
  checkInclusionReceipt,
  verifyReceiptSignature,
  type CheckedInclusionReceipt,
} from "@forestrie/receipt-verify";
import type { ParsedEcPublicKey } from "@forestrie/encoding";
import type { RootVerifyKey } from "../env/trust-root-client.js";
import { es256ReceiptVerifyKeys } from "../env/decode-trust-root-cbor.js";

/** Outcome of {@link verifyGrantReceipt}. */
export type GrantReceiptVerifyOutcome =
  | "ok"
  | "no-verify-keys"
  | "signature-failed"
  | "inclusion-failed";

export interface GrantReceiptVerdict {
  outcome: GrantReceiptVerifyOutcome;
  /** The receipt-verify refusal reason, when there is one. */
  reason?: string;
  /** When ok: the grant's idtimestamp, from the receipt's ts-leaf-data. */
  idtimestamp?: bigint;
  /** When ok: the grant's leaf index in the owner log's MMR. */
  mmrIndex?: bigint;
}

/**
 * Verify `receiptCbor` as the receipt of the grant whose entry-digest is
 * `entryDigest`, under `receiptVerifyKeys`.
 */
export async function verifyGrantReceipt(
  entryDigest: Uint8Array,
  receiptCbor: Uint8Array,
  receiptVerifyKeys: RootVerifyKey[],
): Promise<GrantReceiptVerdict> {
  let checked: CheckedInclusionReceipt;
  try {
    checked = await checkInclusionReceipt(receiptCbor, entryDigest);
  } catch (err) {
    if (!(err instanceof ReceiptRefusal)) throw err;
    return {
      outcome: err.reason.startsWith("signature_")
        ? "signature-failed"
        : "inclusion-failed",
      reason: err.reason,
    };
  }
  const keys = await es256CryptoKeys(receiptVerifyKeys);
  if (keys.length === 0) return { outcome: "no-verify-keys" };
  if (
    !(await verifyReceiptSignature(
      checked.receipt,
      checked.inclusion.peak,
      keys,
    ))
  ) {
    return { outcome: "signature-failed", reason: "signature_invalid" };
  }
  return {
    outcome: "ok",
    idtimestamp: checked.inclusion.idtimestamp,
    mmrIndex: checked.inclusion.mmrIndex,
  };
}

/** The ES256 keys among `keys`, each as a WebCrypto verify key. */
async function es256CryptoKeys(keys: RootVerifyKey[]): Promise<CryptoKey[]> {
  const out: CryptoKey[] = [];
  for (const key of es256ReceiptVerifyKeys(keys)) {
    if (isParsedEcPublicKey(key)) {
      const raw = new Uint8Array(65);
      raw[0] = 0x04;
      raw.set(key.x, 1);
      raw.set(key.y, 33);
      out.push(
        await crypto.subtle.importKey(
          "raw",
          raw,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        ),
      );
    } else {
      out.push(key);
    }
  }
  return out;
}

function isParsedEcPublicKey(key: unknown): key is ParsedEcPublicKey {
  return (
    typeof key === "object" &&
    key !== null &&
    (key as ParsedEcPublicKey).curve === "P-256" &&
    (key as ParsedEcPublicKey).x instanceof Uint8Array
  );
}
