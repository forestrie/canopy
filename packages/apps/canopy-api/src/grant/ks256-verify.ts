/**
 * KS256 COSE Sign1 verification: Keccak-256 Sig_structure + ecrecover / ERC-1271.
 * Follows univocity `verifyKS256Raw` / `verifyDelegationProofKS256` with two
 * differences: the contract always sends a root with code to ERC-1271, canopy
 * only when RPC is configured; and only the contract release that bounds `s`
 * refuses high-s, earlier instances accept it. EOA
 * recovery, with its low-s bound, is delegation-cose's
 * {@link recoverKs256Signer}, which canopy's other KS256 verifiers share
 * except grant-builder's, which applies the same bound inline.
 */

import { keccak_256 } from "@noble/hashes/sha3";
import { recoverKs256Signer } from "@forestrie/delegation-cose";
import {
  COSE_ALG_KS256,
  decodeCoseSign1,
  encodeSigStructure,
} from "@forestrie/encoding";
import {
  createErc1271VerifyHooks,
  Erc1271UnavailableError,
} from "@forestrie/chain-rpc";
import {
  ReceiptRefusal,
  byteStringContent,
  readStatementEnvelope,
} from "@forestrie/receipt-verify";
import type { ParsedKs256RootKey } from "./parsed-ks256-root-key.js";

export interface Ks256VerifyOptions {
  /** Preference-ordered JSON-RPC URLs for ERC-1271 `eth_call` and `eth_getCode`. */
  rpcUrls?: string[];
  logFailures?: boolean;
  logPrefix?: string;
  /**
   * Rethrow {@link Erc1271UnavailableError} (after logging) instead of
   * collapsing it to `false`, so the boundary can answer 503 instead of a
   * verification verdict (plan-2607-09 R1). Default false: every existing
   * chain (delegation-verify, receipt resolution, child-log prepare) keeps
   * logged fail-closed `false`.
   */
  throwOnUnavailable?: boolean;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Verify a COSE Sign1 with KS256 (Keccak Sig_structure + 65-byte eth sig).
 * An EOA root's signature must be low-s. With `opts.rpcUrls` set, a root that
 * holds code has its signature checked by ERC-1271 unchanged; without RPC
 * every root goes to recovery, where a contract root's signature fails.
 */
export async function verifyKs256CoseSign1(
  coseSign1Bytes: Uint8Array,
  root: ParsedKs256RootKey,
  opts?: Ks256VerifyOptions,
): Promise<boolean> {
  const decoded = decodeCoseSign1(coseSign1Bytes);
  if (!decoded) {
    logKs256Failure(opts, { reason: "decode_failed" });
    return false;
  }
  return verifyKs256Signature(
    decoded.protectedBstr,
    decoded.payloadBstr,
    decoded.signature,
    root,
    opts,
  );
}

/**
 * Verify a Signed Statement with KS256 as admission reads it (protocol
 * ADR-0072 D2): tag 18 or none under the strict envelope, the protected
 * header and payload as submitted, the unprotected header never decoded.
 * A detached (nil) payload cannot be checked here and fails.
 */
export async function verifyKs256Statement(
  statementBytes: Uint8Array,
  root: ParsedKs256RootKey,
  opts?: Ks256VerifyOptions,
): Promise<boolean> {
  let envelope;
  try {
    envelope = readStatementEnvelope(statementBytes);
  } catch (err) {
    if (!(err instanceof ReceiptRefusal)) throw err;
    logKs256Failure(opts, { reason: err.reason });
    return false;
  }
  const payload = byteStringContent(envelope.payloadItem);
  const signature = byteStringContent(envelope.signatureItem);
  if (payload === null || signature === null) {
    logKs256Failure(opts, { reason: "payload_detached" });
    return false;
  }
  return verifyKs256Signature(
    envelope.protectedHeader,
    payload,
    signature,
    root,
    opts,
  );
}

function logKs256Failure(
  opts: Ks256VerifyOptions | undefined,
  fields: Record<string, unknown>,
): void {
  if (!opts?.logFailures) return;
  console.warn(
    JSON.stringify({
      tag: "verifyKs256Failure",
      prefix: opts.logPrefix ?? "",
      ...fields,
    }),
  );
}

/** keccak256 of the Sig_structure, then ERC-1271 or low-s recovery. */
async function verifyKs256Signature(
  protectedHeader: Uint8Array,
  payload: Uint8Array,
  signature: Uint8Array,
  root: ParsedKs256RootKey,
  opts?: Ks256VerifyOptions,
): Promise<boolean> {
  const sigStructure = encodeSigStructure(
    protectedHeader,
    new Uint8Array(0),
    payload,
  );
  const hash = keccak_256(sigStructure);

  const rpcUrls = opts?.rpcUrls?.filter((u) => u.trim().length > 0) ?? [];
  if (rpcUrls.length > 0) {
    const hooks = createErc1271VerifyHooks(rpcUrls);
    try {
      if (await hooks.hasContractCode(root.address)) {
        return await hooks.isValidSignature(root.address, hash, signature);
      }
    } catch (e) {
      logKs256Failure(opts, {
        reason: "erc1271_rpc_failed",
        error: e instanceof Error ? e.message : String(e),
      });
      if (opts?.throwOnUnavailable && e instanceof Erc1271UnavailableError) {
        throw e;
      }
      return false;
    }
  }

  if (signature.length !== 65) {
    logKs256Failure(opts, {
      reason: "signature_wrong_length",
      signatureLen: signature.length,
    });
    return false;
  }

  const recovered = recoverKs256Signer(hash, signature);
  const ok = recovered.ok && bytesEqual(recovered.address, root.address);
  if (!ok) {
    logKs256Failure(opts, {
      reason:
        !recovered.ok && recovered.reason === "signature_high_s"
          ? "signature_high_s"
          : "ecrecover_mismatch",
    });
  }
  return ok;
}

/** Verify a delegation certificate COSE Sign1 signed by a KS256 root address. */
export async function verifyKs256DelegationCert(
  delegationCertBytes: Uint8Array,
  root: ParsedKs256RootKey,
  opts?: Ks256VerifyOptions,
): Promise<boolean> {
  return verifyKs256CoseSign1(delegationCertBytes, root, {
    ...opts,
    logPrefix: opts?.logPrefix ?? "delegation-cert-ks256",
  });
}

export { COSE_ALG_KS256 };
