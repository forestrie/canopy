import { describe, expect, it } from "vitest";
import { bytesEqual } from "./bytes-equal.js";

describe("bytesEqual", () => {
  it.each<[string, number[], number[], boolean]>([
    ["two empty arrays", [], [], true],
    ["the same bytes", [1, 2, 3], [1, 2, 3], true],
    ["a differing last byte", [1, 2, 3], [1, 2, 4], false],
    ["a differing first byte", [0, 2, 3], [1, 2, 3], false],
    ["a shorter second array", [1, 2, 3], [1, 2], false],
    ["a longer second array", [1, 2], [1, 2, 3], false],
  ])("compares %s", (_name, a, b, want) => {
    expect(bytesEqual(Uint8Array.from(a), Uint8Array.from(b))).toBe(want);
  });

  it("compares a subarray by its own bytes", () => {
    const backing = Uint8Array.from([9, 1, 2, 3, 9]);
    expect(bytesEqual(backing.subarray(1, 4), Uint8Array.from([1, 2, 3]))).toBe(
      true,
    );
  });
});
