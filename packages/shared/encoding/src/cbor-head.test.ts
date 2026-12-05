import { describe, expect, it } from "vitest";
import {
  appendCborBstr,
  appendCborText,
  appendHead,
  concatBytes,
  encodeCborBstr,
  encodeCborDeterministic,
  encodeHead,
} from "./index.js";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";

const UINT64_MAX = (1n << 64n) - 1n;

const hex = (b: Uint8Array | number[]): string =>
  Buffer.from(b).toString("hex");

function emit(major: number, v: bigint | number): string {
  const out: number[] = [];
  appendHead(out, major, v);
  return hex(out);
}

describe("appendHead and encodeHead", () => {
  // Shortest-form major type 0, written out by hand (RFC 8949 §3.1).
  it.each([
    [0n, "00"],
    [23n, "17"],
    [24n, "1818"],
    [255n, "18ff"],
    [256n, "190100"],
    [65535n, "19ffff"],
    [65536n, "1a00010000"],
    [0xffffffffn, "1affffffff"],
    [1n << 32n, "1b0000000100000000"],
    [(1n << 53n) + 1n, "1b0020000000000001"],
    [UINT64_MAX, "1bffffffffffffffff"],
  ])("writes %s as %s", (v, expected) => {
    expect(emit(0, v)).toBe(expected);
    expect(hex(encodeHead(0, v))).toBe(expected);
    if (v <= BigInt(Number.MAX_SAFE_INTEGER)) {
      expect(emit(0, Number(v))).toBe(expected);
    }
  });

  it.each([
    [1, 24, "3818"],
    [2, 256, "590100"],
    [3, 65536, "7a00010000"],
    [4, 1n << 32n, "9b0000000100000000"],
    [5, 23, "b7"],
    [6, 18, "d2"],
    [7, 20, "f4"],
  ])("puts major type %s in the top three bits (%s as %s)", (m, v, want) => {
    expect(emit(m, v)).toBe(want);
    expect(hex(encodeHead(m, v))).toBe(want);
  });

  it("agrees with encodeCborDeterministic and round-trips through the decoder", () => {
    for (const v of [0n, 24n, 0x10000n, 1n << 32n, UINT64_MAX]) {
      const h = emit(0, v);
      expect(h).toBe(hex(encodeCborDeterministic(v)));
      expect(
        BigInt(
          decodeCborDeterministic(Buffer.from(h, "hex")) as number | bigint,
        ),
      ).toBe(v);
    }
  });

  // An integer number is exact, so 2^60 as a number is fine; 2^64 is not.
  it("writes an integer number above 2^53 exactly", () => {
    expect(emit(0, 2 ** 60)).toBe("1b1000000000000000");
  });

  it.each([-1, -1n, 1.5, Number.NaN, Infinity, 2 ** 64, UINT64_MAX + 1n])(
    "rejects argument %s and appends nothing",
    (v) => {
      const out: number[] = [];
      expect(() => appendHead(out, 0, v)).toThrow(/CBOR head argument/);
      expect(out).toEqual([]);
      expect(() => encodeHead(0, v)).toThrow(/CBOR head argument/);
    },
  );

  it.each([-1, 8, 1.5])("rejects major type %s", (m) => {
    expect(() => encodeHead(m, 0)).toThrow(/CBOR major type/);
  });
});

/**
 * The 4-byte and 8-byte heads that the text and integer writers lacked
 * before they routed through the one head writer.
 */
describe("writers that route through the head writer", () => {
  it("writes a text of 65,536 bytes with a 4-byte length head", () => {
    const s = "a".repeat(65536);
    const out: number[] = [];
    appendCborText(out, s);
    expect(hex(out.slice(0, 5))).toBe("7a00010000");
    expect(out.length).toBe(5 + 65536);
    expect(hex(encodeCborDeterministic(s).subarray(0, 5))).toBe("7a00010000");
    expect(decodeCborDeterministic(new Uint8Array(out))).toBe(s);
  });

  it("writes a byte string of 65,536 bytes with a 4-byte length head", () => {
    const b = new Uint8Array(65536).fill(0xab);
    const out: number[] = [];
    appendCborBstr(out, b);
    expect(hex(out.slice(0, 5))).toBe("5a00010000");
    expect(hex(encodeCborBstr(b))).toBe(hex(new Uint8Array(out)));
  });

  it("writes the int -4294967297 with an 8-byte argument", () => {
    // Major type 1 carries -1 - n, so -4294967297 is n = 2^32.
    expect(emit(1, 1n << 32n)).toBe("3b0000000100000000");
    expect(hex(encodeCborDeterministic(-4294967297))).toBe(
      "3b0000000100000000",
    );
    expect(hex(encodeCborDeterministic(-4294967297n))).toBe(
      "3b0000000100000000",
    );
    expect(
      decodeCborDeterministic(Buffer.from("3b0000000100000000", "hex")),
    ).toBe(-4294967297);
  });
});

describe("concatBytes", () => {
  it("joins byte arrays in order, empty ones included", () => {
    const got = concatBytes(
      new Uint8Array([1, 2]),
      new Uint8Array(0),
      new Uint8Array([3]),
    );
    expect(hex(got)).toBe("010203");
    expect(concatBytes().length).toBe(0);
  });
});
