/**
 * Delegated-receipt fixture (FOR-297): a checkpoint/receipt signed by a
 * DELEGATED key, carrying the root-signed delegation certificate at
 * unprotected label 1000 — the shape offline verify must chain through.
 */

import {
  base64UrlEncode,
  encodeCborDeterministic,
  encodeSigStructure,
  WEBAUTHN_ENVELOPE_LABEL,
} from "@forestrie/encoding";
import type { Grant } from "@forestrie/encoding";
import { grantCommitmentHashFromGrant } from "../../src/grant-commitment.js";
import {
  idtimestampBe8,
  signedInclusionReceipt,
  twoLeafLog,
} from "./inclusion-receipt-fixture.js";
import {
  buildGenesisCbor,
  generateP256KeyPair,
  grantWithData,
} from "./grant-receipt-fixture.js";

const DELEGATION_CERT_LABEL = 1000;

function cborBytes(value: unknown): Uint8Array {
  return encodeCborDeterministic(value);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

export async function coseKeyMapFor(
  pub: CryptoKey,
): Promise<Map<number, unknown>> {
  const raw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pub)) as ArrayBuffer,
  );
  return new Map<number, unknown>([
    [1, 2], // kty = EC2
    [-1, 1], // crv = P-256
    [-2, raw.slice(1, 33)], // x
    [-3, raw.slice(33, 65)], // y
  ]);
}

async function es256Sign(
  privateKey: CryptoKey,
  protectedBytes: Uint8Array,
  payload: Uint8Array,
): Promise<Uint8Array> {
  const sigStructure = encodeSigStructure(
    protectedBytes,
    new Uint8Array(0),
    payload,
  );
  return new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      toArrayBuffer(sigStructure),
    ),
  );
}

/** Root-signed delegation certificate (COSE_Sign1) binding `delegatedPub`. */
async function buildDelegationCert(opts: {
  root: CryptoKeyPair;
  delegatedPub: CryptoKey;
  mmrStart: number;
  mmrEnd: number;
  issuedAt: number;
  expiresAt: number;
  /** Sign as a WebAuthn assertion with the ADR-0063 envelope (alg -65800). */
  webauthn?: boolean;
  /** WebAuthn only: bind the challenge to other bytes (envelope unbound). */
  webauthnUnbound?: boolean;
  /** ES256 only: also carry a -65800 envelope unprotected (ADR-0063 §5). */
  strayEnvelope?: boolean;
  /** Add a text key "x" to the certificate payload or its COSE_Key. */
  textKeyIn?: "payload" | "cose_key";
}): Promise<Uint8Array> {
  const protectedBytes = cborBytes(
    new Map<number, unknown>([[1, opts.webauthn ? -65800 : -7]]),
  );
  const coseKey: Map<number | string, unknown> = await coseKeyMapFor(
    opts.delegatedPub,
  );
  if (opts.textKeyIn === "cose_key") coseKey.set("x", 1);
  const payloadMap = new Map<number | string, unknown>([
    [3, opts.mmrStart],
    [4, opts.mmrEnd],
    [5, coseKey],
    [8, opts.issuedAt],
    [9, opts.expiresAt],
    [10, new Uint8Array(16)],
  ]);
  if (opts.textKeyIn === "payload") payloadMap.set("x", 1);
  const payload = cborBytes(payloadMap);
  if (!opts.webauthn) {
    const sig = await es256Sign(opts.root.privateKey, protectedBytes, payload);
    const unprotected = new Map<number, unknown>(
      opts.strayEnvelope
        ? [[WEBAUTHN_ENVELOPE_LABEL, [new Uint8Array(37), new Uint8Array(2)]]]
        : [],
    );
    return cborBytes([protectedBytes, unprotected, payload, sig]);
  }

  // A passkey root signs `authenticatorData ‖ sha256(clientDataJSON)`, with
  // the certificate bound only via clientDataJSON.challenge (ADR-0063 §3).
  const sigStructure = encodeSigStructure(
    protectedBytes,
    new Uint8Array(0),
    payload,
  );
  const challengeSource = opts.webauthnUnbound
    ? new TextEncoder().encode("bytes-of-some-other-artifact")
    : sigStructure;
  const challenge = base64UrlEncode(await sha256Bytes(challengeSource));
  const clientDataJSON = new TextEncoder().encode(
    `{"type":"webauthn.get","challenge":"${challenge}","origin":"https://thinker.example","crossOrigin":false}`,
  );
  const authData = new Uint8Array(37);
  authData.fill(0xb2, 0, 32); // rpIdHash (unpinned offline)
  authData[32] = 0x01; // UP
  const cdjHash = await sha256Bytes(clientDataJSON);
  const signedBytes = new Uint8Array(authData.length + 32);
  signedBytes.set(authData, 0);
  signedBytes.set(cdjHash, authData.length);
  const sig = p256LowS(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        opts.root.privateKey,
        toArrayBuffer(signedBytes),
      ),
    ),
  );
  return cborBytes([
    protectedBytes,
    new Map<number, unknown>([
      [WEBAUTHN_ENVELOPE_LABEL, [authData, clientDataJSON]],
    ]),
    payload,
    sig,
  ]);
}

async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes)),
  );
}

/** Low-s normalize (the -65800 wire form; the verifier rejects high-s). */
function p256LowS(signature: Uint8Array): Uint8Array {
  const n = BigInt(
    "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
  );
  let s = 0n;
  for (let i = 32; i < 64; i++) {
    s = (s << 8n) | BigInt(signature[i]!);
  }
  if (s <= n >> 1n) return signature;
  s = n - s;
  const out = new Uint8Array(64);
  out.set(signature.subarray(0, 32), 0);
  for (let i = 0; i < 32; i++) {
    out[63 - i] = Number((s >> BigInt(8 * i)) & 0xffn);
  }
  return out;
}

/**
 * Independent snowflake idtimestamp → Unix seconds (mirrors the arbor
 * `snowflakeid` scheme the SUT ports; kept separate so tests do not derive the
 * expected value from the implementation under test).
 */
export function idtimestampBe8ToUnixSeconds(be8: Uint8Array): number {
  const view = new DataView(be8.buffer, be8.byteOffset, 8);
  const id = view.getBigUint64(0, false);
  const ms = 1n * ((1n << 40n) - 1n) + (id >> 24n);
  return Number(ms / 1000n);
}

/** A receipt of inclusion signed by `signer`, with a delegation cert at label 1000. */
export async function buildDelegatedPeakReceipt(opts: {
  signer: CryptoKeyPair;
  peak: Uint8Array;
  mmrIndex: bigint;
  path: Uint8Array[];
  idtimestamp: bigint;
  delegationCert: Uint8Array | null;
}): Promise<Uint8Array> {
  return signedInclusionReceipt({
    signer: opts.signer.privateKey,
    peak: opts.peak,
    mmrIndex: opts.mmrIndex,
    path: opts.path,
    idtimestamp: opts.idtimestamp,
    extras: opts.delegationCert
      ? new Map<number, unknown>([[DELEGATION_CERT_LABEL, opts.delegationCert]])
      : new Map(),
  });
}

export async function buildDelegatedGrantReceiptFixture(opts?: {
  /** Sign the cert with a DIFFERENT root than genesis (chain break). */
  wrongRoot?: boolean;
  /** Embed no delegation cert while still signing with the delegated key. */
  omitCert?: boolean;
  /** Cert coverage range excludes the verified leaf's mmrIndex (FOR-420). */
  nonCovering?: boolean;
  /** Sign a cert with `mmrStart > mmrEnd` (a malformed window). */
  invertedRange?: boolean;
  /** Cert expiresAt precedes the leaf's issuance time (FOR-420). */
  expiredAtIssuance?: boolean;
  /** Cert issuedAt follows the leaf's issuance time — valid (FOR-420). */
  leafBeforeIssued?: boolean;
  /** Root is a passkey: cert carries the ADR-0063 WebAuthn envelope. */
  webauthnRoot?: boolean;
  /** WebAuthn cert whose challenge binds other bytes (unbound envelope). */
  webauthnUnbound?: boolean;
  /** ES256 cert that also carries a -65800 envelope (ADR-0063 §5). */
  strayEnvelope?: boolean;
  /** Cert payload or COSE_Key carries a text key (V42 refuses it). */
  textKeyIn?: "payload" | "cose_key";
  /** Wrap the cert in tag 18, which a certificate may not carry. */
  taggedCert?: boolean;
}): Promise<{
  genesisCbor: Uint8Array;
  receiptCbor: Uint8Array;
  grant: Grant;
  idtimestamp: bigint;
  /** The log owner (cert issuer) public key, raw 64-byte x||y — the value a
   * caller would supply as a known log key (FOR-297 WithKeys entry). */
  ownerPublicKeyXy: Uint8Array;
}> {
  const rootKeyPair = await generateP256KeyPair();
  const delegatedKeyPair = await generateP256KeyPair();
  const rootRaw = new Uint8Array(
    (await crypto.subtle.exportKey(
      "raw",
      rootKeyPair.publicKey,
    )) as ArrayBuffer,
  );
  const bootstrapKey = rootRaw.slice(1);

  const logId = "660e8400-e29b-41d4-a716-446655440001";
  const grant = grantWithData(logId, bootstrapKey);
  const log = await twoLeafLog(await grantCommitmentHashFromGrant(grant));

  const certRoot = opts?.wrongRoot ? await generateP256KeyPair() : rootKeyPair;
  // Derive the cert's validity window from the leaf's own idtimestamp so the
  // positive case is self-consistent (expiry-at-issuance, not wall-clock).
  const leafTime = idtimestampBe8ToUnixSeconds(idtimestampBe8(log.idtimestamp));
  // Leaf is at mmrIndex 1. A non-covering cert sets mmrEnd below the leaf so the
  // leaf (a lower bound on the checkpoint's treeSize-1) is beyond the authorized
  // horizon; a covering cert is wide (mmrStart=0, the lane norm).
  const mmrStart = opts?.invertedRange ? 65536 : 0;
  const mmrEnd = opts?.nonCovering ? 0 : 65535;
  const issuedAt = opts?.leafBeforeIssued ? leafTime + 10 : leafTime - 3600;
  const expiresAt = opts?.expiredAtIssuance ? leafTime - 10 : leafTime + 3600;
  const cert = opts?.omitCert
    ? null
    : await buildDelegationCert({
        root: certRoot,
        delegatedPub: delegatedKeyPair.publicKey,
        mmrStart,
        mmrEnd,
        issuedAt,
        expiresAt,
        webauthn: opts?.webauthnRoot || opts?.webauthnUnbound,
        webauthnUnbound: opts?.webauthnUnbound,
        strayEnvelope: opts?.strayEnvelope,
        textKeyIn: opts?.textKeyIn,
      });
  const delegationCert =
    cert && opts?.taggedCert ? Uint8Array.from([0xd2, ...cert]) : cert;

  const receiptCbor = await buildDelegatedPeakReceipt({
    signer: delegatedKeyPair,
    peak: log.peak,
    mmrIndex: log.mmrIndex,
    path: log.path,
    idtimestamp: log.idtimestamp,
    delegationCert,
  });

  return {
    genesisCbor: buildGenesisCbor(bootstrapKey, logId),
    receiptCbor,
    grant,
    idtimestamp: log.idtimestamp,
    ownerPublicKeyXy: bootstrapKey,
  };
}
