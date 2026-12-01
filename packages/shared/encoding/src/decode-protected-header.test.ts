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

describe("decodeProtectedHeader (ADR-0072 D6)", () => {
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

  it("honours crit naming a text label the reader implements", () => {
    const bytes = encodeCborDeterministic(
      new Map<number | string, unknown>([
        [1, -7],
        [2, ["typ-ext"]],
        ["typ-ext", 1],
      ]),
    );
    expect(decodeProtectedHeader(bytes, [1, "typ-ext"]).get("typ-ext")).toBe(1);
    expect(() => decodeProtectedHeader(bytes, [1])).toThrow(
      expect.objectContaining({ reason: "crit_unsupported" }),
    );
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

  it("refuses a header that is not a map", () => {
    expect(() => decodeProtectedHeader(fromHex("820126"), [1])).toThrow(
      expect.objectContaining({ reason: "malformed" }),
    );
  });
});
