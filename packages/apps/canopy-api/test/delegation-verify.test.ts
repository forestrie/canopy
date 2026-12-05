/**
 * Unit tests for delegation certificate extraction (no Workers pool).
 */

import { describe, expect, it } from "vitest";

import {
  DELEGATION_CERT_LABEL,
  extractDelegationCertBytes,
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
