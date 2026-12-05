/**
 * Unit tests for delegation certificate extraction (no Workers pool).
 */

import {
  COSE_ALG_ES256,
  WEBAUTHN_ENVELOPE_LABEL,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
} from "@forestrie/encoding";
import { describe, expect, it } from "vitest";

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
