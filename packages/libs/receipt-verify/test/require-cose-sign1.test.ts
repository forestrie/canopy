/** {@link requireCoseSign1}: a checkpoint's unprotected header (ADR-0072 D4). */
import { describe, expect, it } from "vitest";
import { encodeCoseSign1Raw } from "@forestrie/encoding";
import { requireCoseSign1 } from "../src/cose-sign1.js";

describe("requireCoseSign1", () => {
  it("drops a text unprotected label instead of throwing", () => {
    const bytes = encodeCoseSign1Raw(
      new Uint8Array([0xa1, 0x01, 0x26]),
      new Map<number | string, unknown>([
        ["x", 1],
        [-70000, 1],
      ]) as Map<number, unknown>,
      new Uint8Array(32).fill(7),
      new Uint8Array(64).fill(8),
    );
    const [, unprotected] = requireCoseSign1(bytes);
    expect([...unprotected.keys()]).toEqual([-70000]);
  });
});
