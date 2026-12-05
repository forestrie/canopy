/**
 * Deterministic receipt create/attach helpers (FOR-353). Golden vectors for
 * receipt construction/verification are tracked by FOR-289.
 */
import { describe, expect, it } from "vitest";
import {
  decodeCoseSign1,
  encodeCoseSign1Raw,
  intKeyedMap,
} from "@forestrie/encoding";
import {
  HEADER_RECEIPTS,
  attachReceiptsToTransparentStatement,
  decodeEntryIdHex,
  statementEntryDigest,
  entryIdHexToIdtimestampBe8,
} from "../src/index.js";

describe("attachReceiptsToTransparentStatement (ADR-0072 D5)", () => {
  const protectedBstr = new Uint8Array([0xa1, 0x01, 0x26]);
  const payload = new Uint8Array(32).fill(7);
  const signature = new Uint8Array(64).fill(8);
  const statement = encodeCoseSign1Raw(
    protectedBstr,
    new Map<number, unknown>([[-70000, 1]]),
    payload,
    signature,
  );

  it("attaches the receipts at 394 as an array without altering signed bytes", () => {
    const receipts = [
      new Uint8Array([0xd2, 0x84, 0x01]),
      new Uint8Array([0xd2, 0x84, 0x02]),
    ];
    const completed = attachReceiptsToTransparentStatement(statement, receipts);
    const decoded = decodeCoseSign1(completed);
    expect(decoded!.protectedBstr).toEqual(protectedBstr);
    expect(decoded!.payloadBstr).toEqual(payload);
    expect(decoded!.signature).toEqual(signature);
    const unprotected = intKeyedMap(decoded!.unprotected);
    expect(HEADER_RECEIPTS).toBe(394);
    expect(unprotected.get(394)).toEqual(receipts);
    expect(unprotected.get(-70000)).toBe(1);
    // -65537 is gone (D5): the idtimestamp rides in the receipt.
    expect(unprotected.has(-65537)).toBe(false);
  });

  it("drops a text unprotected label instead of throwing (D2, D4)", () => {
    const withText = encodeCoseSign1Raw(
      protectedBstr,
      new Map<number | string, unknown>([
        ["x", 1],
        [-70000, 1],
      ]) as Map<number, unknown>,
      payload,
      signature,
    );
    const completed = attachReceiptsToTransparentStatement(withText, [
      new Uint8Array([1]),
    ]);
    const unprotected = intKeyedMap(decodeCoseSign1(completed)!.unprotected);
    expect([...unprotected.keys()].sort()).toEqual([-70000, 394]);
  });

  it("replaces the receipts a statement already carries", () => {
    const once = attachReceiptsToTransparentStatement(statement, [
      new Uint8Array([1]),
    ]);
    const twice = attachReceiptsToTransparentStatement(once, [
      new Uint8Array([2]),
    ]);
    const unprotected = intKeyedMap(decodeCoseSign1(twice)!.unprotected);
    expect(unprotected.get(394)).toEqual([new Uint8Array([2])]);
  });

  it.each([
    [
      "a nil (detached) payload",
      encodeCoseSign1Raw(
        protectedBstr,
        new Map<number, unknown>([[-70000, 1]]),
        null as unknown as Uint8Array,
        signature,
      ),
    ],
    ["a tagged input", Uint8Array.from([0xd2, ...statement])],
  ])("leaves the entry-digest unchanged for %s", async (_name, input) => {
    const completed = attachReceiptsToTransparentStatement(input, [
      new Uint8Array([1]),
    ]);
    expect(await statementEntryDigest(completed)).toEqual(
      await statementEntryDigest(input),
    );
  });

  it("refuses no receipts", () => {
    expect(() => attachReceiptsToTransparentStatement(statement, [])).toThrow(
      /at least one receipt/,
    );
  });
});

describe("entryId decoding", () => {
  it("splits entryId into idtimestamp and mmrIndex", () => {
    const entryIdHex = "00000000000004d2000000000000162e";
    const { idtimestamp, mmrIndex } = decodeEntryIdHex(entryIdHex);
    expect(idtimestamp).toBe(1234n);
    expect(mmrIndex).toBe(5678n);
  });

  it("entryIdHexToIdtimestampBe8 returns the first 8 bytes big-endian", () => {
    const entryIdHex = "0102030405060708000000000000162e";
    expect(entryIdHexToIdtimestampBe8(entryIdHex)).toEqual(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    );
  });

  it("rejects a malformed entryId", () => {
    expect(() => decodeEntryIdHex("not-hex")).toThrow(
      /entryId must be 32 lowercase hex chars/,
    );
  });
});
