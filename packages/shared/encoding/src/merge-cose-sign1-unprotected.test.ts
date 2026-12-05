/** Golden-vector tests: {@link mergeUnprotectedIntoCoseSign1}. */
import { describe, expect, it } from "vitest";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";
import { decodeCoseSign1 } from "./decode-cose-sign1.js";
import { encodeCoseSign1Raw } from "./encode-cose-sign1-raw.js";
import { intKeyedMap } from "./int-keyed-map.js";
import { mergeUnprotectedIntoCoseSign1 } from "./merge-cose-sign1-unprotected.js";

describe("encodeCoseSign1Raw + mergeUnprotectedIntoCoseSign1", () => {
  const protectedBstr = new Uint8Array([0xa1, 0x01, 0x38, 0x20]); // minimal fake protected
  const payload = new Uint8Array(32).fill(7);
  const signature = new Uint8Array(64).fill(8);
  const unprot = new Map<number, unknown>([
    [-65538, new Uint8Array([1, 2, 3])],
  ]);

  it("round-trips through decodeCoseSign1", () => {
    const bytes = encodeCoseSign1Raw(protectedBstr, unprot, payload, signature);
    const d = decodeCoseSign1(bytes);
    expect(d).not.toBeNull();
    expect(d!.protectedBstr).toEqual(protectedBstr);
    expect(d!.payloadBstr).toEqual(payload);
    expect(d!.signature).toEqual(signature);
    const u = intKeyedMap(d!.unprotected);
    expect(u.get(-65538)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("merge adds keys without altering protected, payload, signature", () => {
    const base = encodeCoseSign1Raw(
      protectedBstr,
      new Map<number, unknown>(),
      payload,
      signature,
    );
    const receipt = new Uint8Array([0xde, 0xad]);
    const idts = new Uint8Array(8).fill(3);
    const merged = mergeUnprotectedIntoCoseSign1(
      base,
      new Map<number, unknown>([
        [396, receipt],
        [-65537, idts],
      ]),
    );
    const d = decodeCoseSign1(merged);
    expect(d!.protectedBstr).toEqual(protectedBstr);
    expect(d!.payloadBstr).toEqual(payload);
    expect(d!.signature).toEqual(signature);
    const u = intKeyedMap(d!.unprotected);
    expect(u.get(396)).toEqual(receipt);
    expect(u.get(-65537)).toEqual(idts);
  });

  it("merge overwrites existing unprotected key", () => {
    const base = encodeCoseSign1Raw(
      protectedBstr,
      new Map<number, unknown>([[396, new Uint8Array([1])]]),
      payload,
      signature,
    );
    const merged = mergeUnprotectedIntoCoseSign1(
      base,
      new Map<number, unknown>([[396, new Uint8Array([2, 2])]]),
    );
    const u = intKeyedMap(decodeCoseSign1(merged)!.unprotected);
    expect(u.get(396)).toEqual(new Uint8Array([2, 2]));
  });

  // ADR-0072 D2 admits a text label in an unprotected header and D4 ignores
  // it, so a statement carrying one still takes a receipt.
  it("merge drops a text unprotected label instead of throwing", () => {
    const base = encodeCoseSign1Raw(
      protectedBstr,
      new Map<number | string, unknown>([
        ["x", 1],
        [-70000, 1],
      ]) as Map<number, unknown>,
      payload,
      signature,
    );
    const merged = mergeUnprotectedIntoCoseSign1(
      base,
      new Map<number, unknown>([[396, new Uint8Array([1])]]),
    );
    const u = decodeCoseSign1(merged)!.unprotected;
    expect([...u.keys()].sort((a, b) => Number(a) - Number(b))).toEqual([
      -70000, 396,
    ]);
  });

  // A nil payload is a detached one: the signature covers a payload that
  // travels separately, so the merge must not turn it into an empty bstr.
  it("merge keeps a detached payload nil", () => {
    const base = encodeCoseSign1Raw(
      protectedBstr,
      new Map<number, unknown>(),
      null,
      signature,
    );
    const merged = mergeUnprotectedIntoCoseSign1(
      base,
      new Map<number, unknown>([[396, new Uint8Array([1])]]),
    );
    expect(decodeCoseSign1(merged)!.detached).toBe(true);
  });

  it("throws on invalid Sign1 bytes", () => {
    expect(() =>
      mergeUnprotectedIntoCoseSign1(new Uint8Array([0xff]), new Map()),
    ).toThrow(/invalid COSE Sign1/);
  });
});
