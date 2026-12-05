/**
 * Unit tests for delegation certificate extraction (no Workers pool).
 */

import {
  COSE_ALG_ES256,
  COSE_ALG_KS256,
  WEBAUTHN_ENVELOPE_LABEL,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
} from "@forestrie/encoding";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { describe, expect, it } from "vitest";

import type { ParsedKs256RootKey } from "../src/grant/parsed-ks256-root-key.js";
import {
  DELEGATION_CERT_LABEL,
  extractDelegationCertBytes,
  verifyDelegationCert,
} from "../src/grant/delegation-verify.js";

describe("extractDelegationCertBytes", () => {
  it("returns cert bytes from unprotected header label 1000", () => {
    const cert = new Uint8Array([1, 2, 3, 4]);
    const unprotected = new Map<number, unknown>([
      [DELEGATION_CERT_LABEL, cert],
    ]);
    expect(extractDelegationCertBytes(unprotected)).toEqual(cert);
  });

  it("returns null when label 1000 is absent", () => {
    expect(extractDelegationCertBytes(new Map())).toBeNull();
    expect(extractDelegationCertBytes(undefined)).toBeNull();
  });

  // CBOR maps decode to Map; a plain object is no unprotected header, and a
  // text label "1000" is a different label (RFC 9052 §3.1).
  it.each([
    ["a plain object", { [DELEGATION_CERT_LABEL]: new Uint8Array([9]) }],
    [
      "the text label",
      new Map([[String(DELEGATION_CERT_LABEL), new Uint8Array([9])]]),
    ],
  ])("returns null for %s", (_name, unprotected) => {
    expect(extractDelegationCertBytes(unprotected)).toBeNull();
  });
});

describe("verifyDelegationCert", () => {
  /** An ES256 certificate from `root`, delegating to a fresh P-256 key. */
  async function es256Cert(
    root: CryptoKeyPair,
    unprotected: Map<number, unknown>,
    textKeyIn?: "payload" | "cose_key",
  ): Promise<Uint8Array> {
    const delegated = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey(
        "raw",
        delegated.publicKey,
      )) as ArrayBuffer,
    );
    const protectedBstr = encodeCborDeterministic(
      new Map<number, unknown>([[1, COSE_ALG_ES256]]),
    );
    const coseKey = new Map<number | string, unknown>([
      [1, 2],
      [-1, 1],
      [-2, raw.slice(1, 33)],
      [-3, raw.slice(33, 65)],
    ]);
    if (textKeyIn === "cose_key") coseKey.set("x", 1);
    const payloadMap = new Map<number | string, unknown>([[5, coseKey]]);
    if (textKeyIn === "payload") payloadMap.set("x", 1);
    const payload = encodeCborDeterministic(payloadMap);
    const signature = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        root.privateKey,
        new Uint8Array(
          encodeSigStructure(protectedBstr, new Uint8Array(0), payload),
        ),
      ),
    );
    return encodeCoseSign1Raw(protectedBstr, unprotected, payload, signature);
  }

  // A certificate is an untagged COSE_Sign1, as delegation-cose and arbor
  // read it (review finding 1.7).
  it("refuses an ES256 certificate under tag 18", async () => {
    const root = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const cert = await es256Cert(root, new Map());
    expect(await verifyDelegationCert(cert, root.publicKey)).not.toBeNull();
    const tagged = Uint8Array.from([0xd2, ...cert]);
    expect(await verifyDelegationCert(tagged, root.publicKey)).toBeNull();
  });

  // A certificate refuses an unprotected -65800 under another alg, as
  // on-chain UnexpectedDelegationAlgData does (devdocs ADR-0063 §5); an
  // entry ignores it (protocol ADR-0072 D4).
  it.each<[string, Map<number, unknown>, boolean]>([
    ["accepts an ES256 certificate", new Map(), true],
    [
      "refuses an ES256 certificate carrying a -65800 envelope (ADR-0063 §5)",
      new Map<number, unknown>([
        [WEBAUTHN_ENVELOPE_LABEL, [new Uint8Array(37), new Uint8Array(2)]],
      ]),
      false,
    ],
  ])("%s", async (_name, unprotected, accepted) => {
    const root = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const cert = await es256Cert(root, unprotected);
    const got = await verifyDelegationCert(cert, root.publicKey);
    expect(got !== null).toBe(accepted);
  });

  // intKeyedMap refuses a text key in a payload map, COSE_Key included (V42).
  it.each<["payload" | "cose_key"]>([["payload"], ["cose_key"]])(
    "refuses a certificate with a text key in its %s",
    async (textKeyIn) => {
      const root = (await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      )) as CryptoKeyPair;
      const cert = await es256Cert(root, new Map(), textKeyIn);
      expect(await verifyDelegationCert(cert, root.publicKey)).toBeNull();
    },
  );
});

/**
 * The online KS256 certificate check reads a certificate as offline
 * verification does (delegation-cose's decodeKs256Certificate, review
 * finding 1.3): protected alg KS256, no unprotected -65800 envelope,
 * untagged.
 */
describe("verifyDelegationCert: a KS256 root", () => {
  const sk = new Uint8Array(32).fill(0x11);
  const address = keccak_256(secp256k1.getPublicKey(sk, false).slice(1)).slice(
    -20,
  );
  const root: ParsedKs256RootKey = {
    kind: "KS256",
    alg: COSE_ALG_KS256,
    address,
  };

  async function ks256Cert(opts: {
    alg?: number;
    unprotected?: Map<number, unknown>;
  }): Promise<Uint8Array> {
    const delegated = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey(
        "raw",
        delegated.publicKey,
      )) as ArrayBuffer,
    );
    const protectedBstr = encodeCborDeterministic(
      new Map<number, unknown>([[1, opts.alg ?? COSE_ALG_KS256]]),
    );
    const payload = encodeCborDeterministic(
      new Map<number, unknown>([
        [
          5,
          new Map<number, unknown>([
            [1, 2],
            [-1, 1],
            [-2, raw.slice(1, 33)],
            [-3, raw.slice(33, 65)],
          ]),
        ],
      ]),
    );
    const hash = keccak_256(
      encodeSigStructure(protectedBstr, new Uint8Array(0), payload),
    );
    const sig = secp256k1.sign(hash, sk, { lowS: true });
    const signature = Uint8Array.from([
      ...sig.toCompactRawBytes(),
      sig.recovery,
    ]);
    return encodeCoseSign1Raw(
      protectedBstr,
      opts.unprotected ?? new Map(),
      payload,
      signature,
    );
  }

  it("accepts a KS256 certificate from the root", async () => {
    const got = await verifyDelegationCert(await ks256Cert({}), root);
    expect(got?.signatureVerified).toBe(true);
  });

  it.each<[string, () => Promise<Uint8Array>]>([
    [
      "a protected alg other than KS256",
      () => ks256Cert({ alg: COSE_ALG_ES256 }),
    ],
    [
      "an unprotected -65800 envelope",
      () =>
        ks256Cert({
          unprotected: new Map<number, unknown>([
            [WEBAUTHN_ENVELOPE_LABEL, [new Uint8Array(37), new Uint8Array(2)]],
          ]),
        }),
    ],
    ["tag 18", async () => Uint8Array.from([0xd2, ...(await ks256Cert({}))])],
  ])("refuses a KS256 certificate with %s", async (_name, build) => {
    expect(await verifyDelegationCert(await build(), root)).toBeNull();
  });
});
