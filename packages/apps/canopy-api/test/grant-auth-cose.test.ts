/**
 * Grant-auth COSE Sign1 encode/decode and signer match tests.
 *
 * Minimal reproduction of the sign/verify and encode/decode path used by
 * k6 (encodeCoseSign1WithKid) and the API (statementKid over
 * readStatementEnvelope, signerMatchesGrant). Ensures roundtrip and grant signer matching behave
 * as expected. Includes cryptographic verification (Plan 0003).
 */

import { signerMatchesGrant, statementKid } from "../src/scrapi/grant-auth";
import {
  ReceiptRefusal,
  readStatementEnvelope,
} from "@forestrie/receipt-verify";
import {
  encodeCoseSign1Statement,
  signCoseSign1Statement,
  verifyCoseSign1,
} from "@forestrie/encoding";
import {
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { describe, expect, it } from "vitest";
import { encodeCoseSign1WithKid } from "./cose-sign1-k6-encoder";

/** The statement's kid as register-statement reads it. */
function kidOf(sign1: Uint8Array): Uint8Array | null {
  return statementKid(readStatementEnvelope(sign1));
}

describe("COSE Sign1 with kid (k6-compatible encode / API decode)", () => {
  const signer32 = new Uint8Array(32);
  for (let i = 0; i < 32; i++) signer32[i] = i + 1;

  it("roundtrips: encoded kid equals decoded signer", () => {
    const payload = new TextEncoder().encode("test payload");
    const coseSign1 = encodeCoseSign1WithKid(payload, signer32);
    const decoded = kidOf(coseSign1);
    expect(decoded).not.toBeNull();
    expect(decoded!.length).toBe(32);
    expect(decoded!).toEqual(signer32);
  });

  it("signerMatchesGrant returns true when signer bytes match", () => {
    const payload = new Uint8Array(64);
    const coseSign1 = encodeCoseSign1WithKid(payload, signer32);
    const statementSigner = kidOf(coseSign1);
    expect(signerMatchesGrant(statementSigner, signer32)).toBe(true);
  });

  it("signerMatchesGrant returns false when signer bytes differ", () => {
    const otherSigner = new Uint8Array(32);
    otherSigner[0] = 0xff;
    const payload = new Uint8Array(64);
    const coseSign1 = encodeCoseSign1WithKid(payload, signer32);
    const statementSigner = kidOf(coseSign1);
    expect(signerMatchesGrant(statementSigner, otherSigner)).toBe(false);
  });

  it("signerMatchesGrant returns false when statement signer is null", () => {
    expect(signerMatchesGrant(null, signer32)).toBe(false);
  });

  it("signerMatchesGrant returns false when lengths differ", () => {
    const shortSigner = new Uint8Array(16);
    const coseSign1 = encodeCoseSign1WithKid(new Uint8Array(0), signer32);
    const statementSigner = kidOf(coseSign1);
    expect(signerMatchesGrant(statementSigner, shortSigner)).toBe(false);
  });

  it("refuses bytes that are not a COSE_Sign1", () => {
    expect(() => kidOf(new Uint8Array(0))).toThrow(ReceiptRefusal);
    expect(() => kidOf(new Uint8Array([0x01, 0x02, 0x03]))).toThrow(
      ReceiptRefusal,
    );
  });

  it.each([
    // F1: a fifth element is not signed; F2: tag 98 is COSE_Sign.
    ["an array of five", (hex: string) => `85${hex.slice(2)}00`],
    ["tag 98 (COSE_Sign)", (hex: string) => `d862${hex}`],
  ])("refuses %s", (_name, reencode) => {
    const hex = Buffer.from(
      encodeCoseSign1WithKid(new Uint8Array(0), signer32),
    ).toString("hex");
    expect(() =>
      kidOf(new Uint8Array(Buffer.from(reencode(hex), "hex"))),
    ).toThrow(ReceiptRefusal);
    expect(kidOf(new Uint8Array(Buffer.from(`d2${hex}`, "hex")))).toEqual(
      signer32,
    );
  });

  it("reads no kid from a protected header without label 4", () => {
    // [ protected=bstr({1: -7}), unprotected={}, payload=h'', signature=bstr(64) ]
    const noKid = new Uint8Array([
      0x84,
      0x43,
      0xa1,
      0x01,
      0x26,
      0xa0,
      0x40,
      0x58,
      0x40,
      ...new Array(64).fill(0),
    ]);
    expect(kidOf(noKid)).toBeNull();
  });

  it("roundtrips when COSE is built with the canonical encoder (API encoder compatibility)", () => {
    const payload = new Uint8Array(64);
    // COSE label 4 (kid) must be an integer map key. A JS object key `4` encodes
    // as the text string "4" and the canonical decoder returns a Map keyed by "4"
    // (cbor-x's mapsAsObjects hid this via object numeric-key coercion); build the
    // protected header from an integer-keyed Map so the kid
    // sits at integer label 4.
    const protectedMapBytes = encodeCborDeterministic(
      new Map<number, unknown>([[4, signer32]]),
    );
    const unprotected = {};
    const signature = new Uint8Array(64);
    const coseSign1 = encodeCborDeterministic([
      protectedMapBytes,
      unprotected,
      payload,
      signature,
    ]);
    const decoded = kidOf(new Uint8Array(coseSign1));
    expect(decoded).not.toBeNull();
    expect(decoded!).toEqual(signer32);
    expect(signerMatchesGrant(decoded, signer32)).toBe(true);
  });
});

describe("COSE Sign1 encoding: k6 vs canonical-encoder byte layout", () => {
  const signer32 = new Uint8Array(32);
  for (let i = 0; i < 32; i++) signer32[i] = i + 1;

  it("inspect k6-encoder protected header bytes vs canonical encoder", () => {
    const payload = new Uint8Array(0);
    const k6Cose = encodeCoseSign1WithKid(payload, signer32);
    expect(k6Cose.length).toBeGreaterThan(0);
    expect(k6Cose[0]).toBe(0x84);
    const k6ProtectedLen = k6Cose[1] === 0x58 ? k6Cose[2] : k6Cose[1] & 0x1f;
    const k6ProtectedStart = k6Cose[1] === 0x58 ? 3 : 2;
    const k6Protected = k6Cose.slice(
      k6ProtectedStart,
      k6ProtectedStart + k6ProtectedLen,
    );
    const decodedK6Protected = decodeCborDeterministic(k6Protected);
    expect(decodedK6Protected).toBeDefined();
    const kidFromK6 =
      decodedK6Protected instanceof Map
        ? decodedK6Protected.get(4)
        : (decodedK6Protected as Record<number, unknown>)[4];
    expect(kidFromK6).toBeDefined();
    expect(kidFromK6 instanceof Uint8Array && kidFromK6.length === 32).toBe(
      true,
    );
    if (kidFromK6 instanceof Uint8Array) {
      expect(kidFromK6).toEqual(signer32);
    }
  });

  it("the k6 COSE's first element is the protected bstr", () => {
    const payload = new Uint8Array(0);
    const k6Cose = encodeCoseSign1WithKid(payload, signer32);
    const arr = decodeCborDeterministic(k6Cose) as unknown[];
    expect(Array.isArray(arr) && arr.length >= 4).toBe(true);
    const first = arr[0];
    expect(first).toBeDefined();
    expect(first instanceof Uint8Array).toBe(true);
  });
});

describe("COSE Sign1 cryptographic verification", () => {
  it("verifyCoseSign1 returns false for placeholder signature", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const kid = new Uint8Array(32).fill(1);
    const payload = new TextEncoder().encode("test");
    const cosePlaceholder = encodeCoseSign1Statement(
      payload,
      kid,
      new Uint8Array(64),
    );
    const ok = await verifyCoseSign1(cosePlaceholder, keyPair.publicKey);
    expect(ok).toBe(false);
  });

  it("sign then verify returns true (ES256)", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const kid = new Uint8Array(32).fill(2);
    const payload = new TextEncoder().encode("statement payload");
    const coseSigned = await signCoseSign1Statement(
      payload,
      kid,
      keyPair.privateKey,
    );
    const ok = await verifyCoseSign1(coseSigned, keyPair.publicKey);
    expect(ok).toBe(true);
    const decodedKid = kidOf(coseSigned);
    expect(decodedKid).toEqual(kid);
  });
});
