/**
 * {@link decodeProtectedHeader} beyond the shared vectors, which
 * checkpoint-receipt-kat39.test.ts drives through readProtectedTreeSize2:
 * what the walk returns, and `crit` with a reader's own labels.
 */
import { describe, expect, it } from "vitest";
import { CborTag } from "./decode-cbor-deterministic.js";
import { decodeProtectedHeader } from "./decode-protected-header.js";
import { encodeCborDeterministic } from "./encode-cbor-deterministic.js";

const fromHex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

describe("decodeProtectedHeader (ADR-0072 D6, ADR-0075)", () => {
  it("returns every label, unread ones included, with its decoded value", () => {
    // {1: -7, 7: 1([1, {"a": h'01'}]), 395: 3, "x": null}
    const header = decodeProtectedHeader(
      fromHex("a40126" + "07c18201a1616141" + "01" + "19018b03" + "6178f6"),
      [1, 395],
    );
    expect([...header.keys()]).toEqual([1, 7, 395, "x"]);
    expect(header.get(1)).toBe(-7);
    expect(header.get(7)).toBeInstanceOf(CborTag);
    expect(header.get("x")).toBeNull();
  });

  it("refuses a text string in crit unread, even one the header carries", () => {
    // {1: -7, 2: ["typ-ext"], "typ-ext": 1} (ADR-0075 D3)
    const bytes = encodeCborDeterministic(
      new Map<number | string, unknown>([
        [1, -7],
        [2, ["typ-ext"]],
        ["typ-ext", 1],
      ]),
    );
    expect(() => decodeProtectedHeader(bytes, [1, "typ-ext"])).toThrow(
      expect.objectContaining({ reason: "crit_unsupported" }),
    );
  });

  it("reads h'' as the empty map", () => {
    expect(decodeProtectedHeader(new Uint8Array(0), [1]).size).toBe(0);
  });

  it("steps over an unread value without checking its form (ADR-0075 D1)", () => {
    // {1: -7, 7: _ {_ 1 non-shortest, "bad utf-8": 2 repeated}, 395: 3}
    const header = decodeProtectedHeader(
      fromHex(
        "a3" +
          "0126" +
          "07bf1801" +
          "00" +
          "61ff" +
          "02" +
          "61ff03ff" +
          "19018b03",
      ),
      [1, 395],
    );
    expect(header.get(395)).toBe(3);
    expect(header.get(7)).toBeInstanceOf(Map);
  });

  it("steps over an indefinite string of 200k chunks, past a spread's limit", () => {
    // {1: -7, 7: h'5f 40 x200000 ff', 395: 3}
    const chunks = 200_000;
    const head = fromHex("a3" + "0126" + "075f");
    const tail = fromHex("ff" + "19018b03");
    const bytes = new Uint8Array(head.length + chunks + tail.length);
    bytes.set(head);
    bytes.fill(0x40, head.length, head.length + chunks);
    bytes.set(tail, head.length + chunks);
    const header = decodeProtectedHeader(bytes, [1, 395]);
    expect(header.get(395)).toBe(3);
    expect(header.get(7)).toEqual(new Uint8Array(0));
  });

  it("checks that a crit label is present before that it is implemented", () => {
    // {1: -7, 2: [7], 395: 3, -65933: 8}: label 7 is absent from the header
    // and not one the reader implements; spec 1.3 gives crit_invalid.
    expect(() =>
      decodeProtectedHeader(
        fromHex("a4012602810719018b033a0001018c08"),
        [1, 395, -65933],
      ),
    ).toThrow(expect.objectContaining({ reason: "crit_invalid" }));
    // {1: -7, 2: [7, 9], 7: 1}: 7 is present but unimplemented, 9 is absent.
    // Presence is checked for the whole list before support for any label.
    expect(() =>
      decodeProtectedHeader(fromHex("a301260282070907" + "01"), [1, 395]),
    ).toThrow(expect.objectContaining({ reason: "crit_invalid" }));
  });

  it("keeps a text label's byte order mark, so two distinct labels stay two", () => {
    // "a" (`61 61`) and "\uFEFFa" (`64 efbbbf 61`), in bytewise order.
    const header = decodeProtectedHeader(fromHex("a2616101" + "64efbbbf6102"), [
      "a",
    ]);
    expect(header.size).toBe(2);
    expect(header.get("a")).toBe(1);
    expect(header.get("\uFEFFa")).toBe(2);
  });

  it.each([
    ["malformed", "b9ffff" + "0126" + "021c"],
    ["nesting_too_deep", "b9ffff" + "0126" + "07" + "81".repeat(17) + "00"],
    ["label_type", "b9ffff" + "0126" + "40"],
    ["duplicate_key", "b9ffff" + "0126" + "0126"],
  ])(
    "gives the first defect's reason, not truncated, when the map head over-declares (%s)",
    (reason, hex) => {
      expect(() => decodeProtectedHeader(fromHex(hex), [1])).toThrow(
        expect.objectContaining({ reason }),
      );
    },
  );

  it.each([
    ["array", "8a"],
    ["map", "a9"],
  ])(
    "gives the defect's reason, not truncated, after an over-declared nested %s",
    (_kind, head) => {
      // {1: -7, 7: <head> 00 02 1c}: the container declares more items than
      // remain, and its third item, 1c, is malformed.
      expect(() =>
        decodeProtectedHeader(fromHex("a3" + "0126" + "07" + head + "00021c"), [
          1,
        ]),
      ).toThrow(expect.objectContaining({ reason: "malformed" }));
    },
  );

  it.each([
    ["definite", "a1", ""],
    ["indefinite", "bf", "ff"],
  ])("counts a %s map's key one level below the map", (_form, head, tail) => {
    // Label 7's value is at depth 0, so the map is at depth 15 and its key at 16.
    const header = (key: string) =>
      "a2" + "0126" + "07" + "81".repeat(15) + head + key + "01" + tail;
    expect(() => decodeProtectedHeader(fromHex(header("8100")), [1])).toThrow(
      expect.objectContaining({ reason: "nesting_too_deep" }),
    );
    expect(decodeProtectedHeader(fromHex(header("80")), [1]).size).toBe(2);
  });

  it("refuses a header that is not a map", () => {
    expect(() => decodeProtectedHeader(fromHex("820126"), [1])).toThrow(
      expect.objectContaining({ reason: "malformed" }),
    );
  });
});
