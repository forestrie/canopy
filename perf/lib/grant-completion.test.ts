/**
 * Unit tests for grant-completion helpers (no network).
 */

import { describe, expect, it } from "vitest";
import { encodeCborDeterministic } from "@forestrie/encoding";
import { decodeCborDeterministic } from "@forestrie/encoding";
import {
  buildCompletedGrant,
  grantFieldsFromGrant,
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
  signerHexFromGrantPayload,
} from "./grant-completion.js";

describe("signerHexFromGrantPayload", () => {
  it("returns first 32 bytes of key 6 grantData as hex", () => {
    const gd = new Uint8Array(40);
    for (let i = 0; i < 32; i++) gd[i] = i;
    const payload = new Uint8Array(encodeCborDeterministic(new Map([[6, gd]])));
    expect(signerHexFromGrantPayload(payload)).toBe(
      "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    );
  });

  it("uses first 32 bytes when grantData is 64 bytes (ES256 x||y)", () => {
    const gd = new Uint8Array(64);
    gd.fill(0xab);
    gd[0] = 0;
    gd[31] = 0xff;
    const payload = new Uint8Array(encodeCborDeterministic(new Map([[6, gd]])));
    const hex = signerHexFromGrantPayload(payload);
    expect(hex.length).toBe(64);
    expect(hex.slice(0, 2)).toBe("00");
    expect(hex.slice(-2)).toBe("ff");
  });

  it("throws when key 6 missing or empty", () => {
    const empty = new Uint8Array(encodeCborDeterministic(new Map()));
    expect(() => signerHexFromGrantPayload(empty)).toThrow("grantData (key 6)");
  });
});

describe("buildCompletedGrant", () => {
  it("adds the one receipt at 394 beside the grant's own headers, no -65537", () => {
    const receiptBytes = new Uint8Array([0xca, 0xfe]);
    const fields = new Uint8Array([0xa0]);
    const protectedHeader = new Uint8Array(encodeCborDeterministic(new Map([[1, -7]])));
    const payload = new Uint8Array(32).fill(3);
    const signature = new Uint8Array(64);
    const originalCose = [
      protectedHeader,
      new Map([[HEADER_FORESTRIE_GRANT_V0, fields]]),
      payload,
      signature,
    ];
    const originalBytes = new Uint8Array(encodeCborDeterministic(originalCose));
    const originalBase64 = btoa(String.fromCharCode(...originalBytes));

    const completedBase64 = buildCompletedGrant(originalBase64, receiptBytes);

    const completedBytes = Uint8Array.from(atob(completedBase64), (c) => c.charCodeAt(0));
    const completed = decodeCborDeterministic(completedBytes) as unknown[];
    expect(completed).toHaveLength(4);
    expect(completed[2]).toEqual(payload);
    const unprotected = completed[1] as Map<number, unknown>;
    expect(unprotected).toBeInstanceOf(Map);
    expect([...unprotected.keys()].sort()).toEqual([-65538, 394].sort());
    expect(unprotected.get(HEADER_FORESTRIE_GRANT_V0)).toEqual(fields);
    expect(unprotected.get(HEADER_RECEIPTS)).toEqual([receiptBytes]);
  });

  it("throws for invalid grant (not 4-element COSE)", () => {
    const bad = btoa("x");
    expect(() => buildCompletedGrant(bad, new Uint8Array(0))).toThrow();
  });
});

describe("grantFieldsFromGrant", () => {
  const fields = new Uint8Array(encodeCborDeterministic(new Map([[6, new Uint8Array(20).fill(9)]])));
  const sign1 = (unprotected: Map<number, unknown>) =>
    new Uint8Array(
      encodeCborDeterministic([
        new Uint8Array([0xa1, 0x01, 0x26]),
        unprotected,
        new Uint8Array(32).fill(3),
        new Uint8Array(64),
      ]),
    );

  it("reads the fields at -65538, not the payload (their inner hash)", () => {
    const grant = sign1(new Map([[HEADER_FORESTRIE_GRANT_V0, fields]]));
    expect(grantFieldsFromGrant(grant)).toEqual(fields);
    expect(signerHexFromGrantPayload(grantFieldsFromGrant(grant))).toBe("09".repeat(20));
  });

  it("throws when the grant carries no fields", () => {
    expect(() => grantFieldsFromGrant(sign1(new Map()))).toThrow("-65538");
  });
});
