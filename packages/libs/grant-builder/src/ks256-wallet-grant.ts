/**
 * Sign a Forestrie-Grant v0 payload with a KS256 (Ethereum EOA) private key,
 * matching arbor univocity `verifyCoseSign1KS256`. Browser-safe (noble curves
 * and hashes only).
 */

import {
  bytesEqual,
  encodeCoseProtectedMapBytes,
  encodeCoseSign1Raw,
  encodeCoseSign1Statement,
  encodeGrantPayload,
  encodeSigStructure,
  readCoseSign1,
  uuidToBytes,
  type DecodedCoseSign1,
  type Grant,
} from "@forestrie/encoding";
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
import { authLogBootstrapShapedFlags } from "./grant-flags.js";
import { bytesToForestrieGrantBase64 } from "./grant-base64.js";
import { grantPayloadInnerHash } from "./grant-inner-hash.js";
import { HEADER_FORESTRIE_GRANT_V0 } from "./transparent-statement.js";

/** COSE protected header `{1: -65799}` (KS256), canonical wire bytes. */
export const KS256_PROTECTED_HEADER = new Uint8Array([
  0xa1, 0x01, 0x3a, 0x00, 0x01, 0x01, 0x06,
]);

const KS256_EOA_SIG_BYTES = 65;

function parsePrivateKeyHex(raw: string): Uint8Array {
  const hex = raw.trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      "KS256 bootstrap private key must be 32-byte hex (64 chars)",
    );
  }
  return hexToBytes(hex);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function addressFromUncompressedPubkey(uncompressed: Uint8Array): Uint8Array {
  const hash = keccak_256(uncompressed.slice(1));
  return hash.slice(-20);
}

/** 20-byte Ethereum address from a secp256k1 private key. */
export function ks256AddressFromPrivateKeyHex(
  privateKeyHex: string,
): Uint8Array {
  const sk = parsePrivateKeyHex(privateKeyHex);
  const pub = secp256k1.getPublicKey(sk, false);
  return addressFromUncompressedPubkey(pub);
}

function signKeccak256Ethereum(
  hash: Uint8Array,
  privateKeyHex: string,
  expectedAddress20: Uint8Array,
): Uint8Array {
  const sk = parsePrivateKeyHex(privateKeyHex);
  const sigObj = secp256k1.sign(hash, sk, { lowS: true });
  const compact = sigObj.toCompactRawBytes();
  const preferred = sigObj.recovery ?? 0;

  const tryRecovery = (recovery: number): Uint8Array | null => {
    if (recovery < 0 || recovery > 3) return null;
    try {
      const sig =
        secp256k1.Signature.fromCompact(compact).addRecoveryBit(recovery);
      const pub = sig.recoverPublicKey(hash);
      const addr = addressFromUncompressedPubkey(pub.toRawBytes(false));
      if (!bytesEqual(addr, expectedAddress20)) return null;
      const signature = new Uint8Array(KS256_EOA_SIG_BYTES);
      signature.set(compact, 0);
      signature[64] = recovery;
      return signature;
    } catch {
      return null;
    }
  };

  const primary = tryRecovery(preferred);
  if (primary) return primary;
  for (let recovery = 0; recovery < 4; recovery++) {
    if (recovery === preferred) continue;
    const candidate = tryRecovery(recovery);
    if (candidate) return candidate;
  }
  throw new Error(
    "KS256 grant signature: no recovery id matches bootstrap address",
  );
}

/** Sign a register-statement COSE Sign1 with KS256 (kid = 20-byte address). */
export function signKs256RootStatement(
  payload: Uint8Array,
  privateKeyHex: string,
): Uint8Array {
  const address = ks256AddressFromPrivateKeyHex(privateKeyHex);
  const protectedMapBytes = encodeCoseProtectedMapBytes(address);
  const sigStructure = encodeSigStructure(
    protectedMapBytes,
    new Uint8Array(0),
    payload,
  );
  const hash = keccak_256(sigStructure);
  const signature = signKeccak256Ethereum(hash, privateKeyHex, address);
  const sign1 = encodeCoseSign1Statement(payload, address, signature);
  if (!verifyKs256GrantStatement(sign1, address)) {
    throw new Error(
      "KS256 statement COSE Sign1 failed local ecrecover verification",
    );
  }
  return sign1;
}

/** Ephemeral KS256 private key hex (32 bytes) for negative-path e2e. */
export function randomKs256PrivateKeyHex(): string {
  const sk = secp256k1.utils.randomPrivateKey();
  return Array.from(sk, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Sign grant v0 CBOR with KS256 EOA key; returns COSE Sign1 wire bytes. The
 * payload is the inner hash of the grant's fields (protocol ADR-0072 D3) and
 * the unprotected header holds only -65538 (-65537 is retired, D5).
 */
export function signGrantPayloadWithKs256Wallet(
  grantPayloadBytes: Uint8Array,
  privateKeyHex: string,
): Uint8Array {
  const expectedAddress = ks256AddressFromPrivateKeyHex(privateKeyHex);
  const payloadDigest = grantPayloadInnerHash(grantPayloadBytes);
  const sigStructure = encodeSigStructure(
    KS256_PROTECTED_HEADER,
    new Uint8Array(0),
    payloadDigest,
  );
  const hash = keccak_256(sigStructure);
  const signature = signKeccak256Ethereum(hash, privateKeyHex, expectedAddress);
  return encodeCoseSign1Raw(
    KS256_PROTECTED_HEADER,
    new Map([[HEADER_FORESTRIE_GRANT_V0, grantPayloadBytes]]),
    payloadDigest,
    signature,
  );
}

/**
 * Verify KS256 grant COSE Sign1 recovers the expected bootstrap address. The
 * Sign1 is the untagged array this package writes; anything else is false.
 */
export function verifyKs256GrantStatement(
  sign1Bytes: Uint8Array,
  expectedAddress20: Uint8Array,
): boolean {
  if (expectedAddress20.length !== 20) {
    throw new Error("KS256 bootstrap address must be 20 bytes");
  }
  let sign1: DecodedCoseSign1;
  try {
    sign1 = readCoseSign1(sign1Bytes, { tag: "forbidden" });
  } catch {
    return false;
  }
  const signature = sign1.signature;
  if (signature.length !== KS256_EOA_SIG_BYTES) return false;

  const sigStructure = encodeSigStructure(
    sign1.protectedBstr,
    new Uint8Array(0),
    sign1.payloadBstr,
  );
  const hash = keccak_256(sigStructure);
  const r = signature.slice(0, 32);
  const s = signature.slice(32, 64);
  let v = signature[64]!;
  if (v >= 27) v -= 27;
  const recovery = v;
  if (recovery > 3) return false;
  try {
    const compact = secp256k1.Signature.fromCompact(
      new Uint8Array([...r, ...s]),
    );
    // A recovered KS256 signature must be low-s, as canopy (delegation-cose
    // recoverKs256Signer) and arbor require, and univocity's verifyKS256Raw
    // from the contract release that adds the bound.
    if (compact.hasHighS()) return false;
    const pub = compact.addRecoveryBit(recovery).recoverPublicKey(hash);
    const recovered = addressFromUncompressedPubkey(pub.toRawBytes(false));
    return bytesEqual(recovered, expectedAddress20);
  } catch {
    return false;
  }
}

/** Build + sign KS256 root creation grant for `rootLogId`. */
export function mintKs256RootGrantWithWalletKey(opts: {
  rootLogId: string;
  bootstrapAddress20: Uint8Array;
  ks256PrivateKeyHex: string;
}): { grantBase64: string; grantData: Uint8Array } {
  if (opts.bootstrapAddress20.length !== 20) {
    throw new Error("KS256 bootstrap address must be 20 bytes");
  }
  const derived = ks256AddressFromPrivateKeyHex(opts.ks256PrivateKeyHex);
  if (!bytesEqual(derived, opts.bootstrapAddress20)) {
    throw new Error(
      "KS256 bootstrap private key does not match on-chain bootstrapConfig() address",
    );
  }

  const id16 = uuidToBytes(opts.rootLogId);
  const grant: Grant = {
    logId: id16,
    ownerLogId: id16,
    grant: authLogBootstrapShapedFlags(),
    maxHeight: 0,
    minGrowth: 0,
    grantData: opts.bootstrapAddress20,
  };

  const payloadBytes = encodeGrantPayload(grant);
  const sign1 = signGrantPayloadWithKs256Wallet(
    payloadBytes,
    opts.ks256PrivateKeyHex,
  );
  if (!verifyKs256GrantStatement(sign1, opts.bootstrapAddress20)) {
    throw new Error(
      "KS256 root grant COSE Sign1 failed local ecrecover verification",
    );
  }
  return {
    grantBase64: bytesToForestrieGrantBase64(sign1),
    grantData: opts.bootstrapAddress20,
  };
}

/** Sign an arbitrary grant with the KS256 contract bootstrap wallet. */
export function signGrantWithKs256WalletKey(
  grant: Grant,
  ks256PrivateKeyHex: string,
): string {
  const payloadBytes = encodeGrantPayload(grant);
  const sign1 = signGrantPayloadWithKs256Wallet(
    payloadBytes,
    ks256PrivateKeyHex,
  );
  const addr = ks256AddressFromPrivateKeyHex(ks256PrivateKeyHex);
  if (!verifyKs256GrantStatement(sign1, addr)) {
    throw new Error(
      "KS256 grant COSE Sign1 failed local ecrecover verification",
    );
  }
  return bytesToForestrieGrantBase64(sign1);
}
