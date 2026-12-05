/**
 * The one integer-keyed map normaliser (V42): integer keys only, a bigint
 * kept as a bigint; a text or float key refused in a payload map and
 * skipped in an unprotected header, which ADR-0072 D4 ignores.
 */
import { describe, expect, it } from "vitest";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";
import { hexToBytes } from "./hex-test.js";
import { intKeyedMap } from "./int-keyed-map.js";

const decode = (hex: string): unknown =>
  decodeCborDeterministic(hexToBytes(hex));

describe("intKeyedMap", () => {
  it("keeps integer keys and their values, in a new map", () => {
    // {1: "a", -1: h'01'}
    const raw = decode("a2016161204101");
    const got = intKeyedMap(raw);
    expect(got).toEqual(
      new Map<unknown, unknown>([
        [1, "a"],
        [-1, new Uint8Array([1])],
      ]),
    );
    expect(got).not.toBe(raw);
  });

  it.each([
    ["2^53 + 1", "a11b002000000000000101", 9007199254740993n],
    ["-2^53 - 2", "a13b002000000000000101", -9007199254740994n],
  ])("keeps the bigint key %s exact", (_name, hex, key) => {
    for (const otherKeys of ["refuse", "skip"] as const) {
      const got = intKeyedMap(decode(hex), otherKeys);
      expect([...got.keys()]).toEqual([key]);
      expect(got.get(key)).toBe(1);
    }
  });

  // F4: {1: "a", "1": "b"} is valid D6 (01 sorts before 61 31). A reader
  // that coerces "1" to 1 lets the text key overwrite the integer one.
  it.each([
    ["a text key that looks like an integer", "a201616161316162"],
    ["a text key", "a201616161786162"],
    ["a float key", "a2016161f93c006162"],
  ])("refuses %s, and skips it on request", (_name, hex) => {
    const raw = decode(hex);
    expect(() => intKeyedMap(raw)).toThrow(/not an integer/);
    expect(() => intKeyedMap(raw, "refuse")).toThrow(/not an integer/);
    expect(intKeyedMap(raw, "skip")).toEqual(new Map([[1, "a"]]));
  });

  it.each([
    ["an array", "80"],
    ["a byte string", "4101"],
    ["nil", "f6"],
  ])("throws on %s in either mode", (_name, hex) => {
    expect(() => intKeyedMap(decode(hex))).toThrow(/not a map/);
    expect(() => intKeyedMap(decode(hex), "skip")).toThrow(/not a map/);
  });
});
