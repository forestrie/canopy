/**
 * decodeBodyAsIntKeyMap: a request or genesis body's integer-keyed map, or
 * `null` (V42: a text or float key is refused in a payload map).
 */
import { decodeCborDeterministic } from "@forestrie/encoding";
import { describe, expect, it } from "vitest";
import { decodeBodyAsIntKeyMap } from "../src/cbor-api/cbor-map-utils";

const decode = (hex: string): unknown =>
  decodeCborDeterministic(new Uint8Array(Buffer.from(hex, "hex")));

describe("decodeBodyAsIntKeyMap", () => {
  it("keeps integer keys, a bigint key exact", () => {
    // {1: "a", 2^53 + 1: 1}
    expect(
      decodeBodyAsIntKeyMap(decode("a20161611b002000000000000101")),
    ).toEqual(
      new Map<unknown, unknown>([
        [1, "a"],
        [9007199254740993n, 1],
      ]),
    );
  });

  it.each([
    // F4: {1: "a", "1": "b"}; coercing "1" to 1 let "b" overwrite "a".
    ["a text key spelling an integer", "a201616161316162"],
    ["a text key", "a201616161786162"],
    ["an array", "820102"],
  ])("refuses %s", (_name, hex) => {
    expect(decodeBodyAsIntKeyMap(decode(hex))).toBeNull();
  });

  it("refuses a plain object: CBOR maps decode to Map", () => {
    expect(decodeBodyAsIntKeyMap({ 1: "a" })).toBeNull();
  });
});
