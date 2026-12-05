import { describe, expect, it } from "vitest";
import { e2eReceiptBootstrapRootLogId } from "../src/e2e-env-guards.js";
import { rootLogIdFromInstanceAddress } from "../src/instance-root-log-id.js";

/**
 * Vectors: the first from univocity-tools
 * `packages/deployer/test/genesis-log-id.test.ts`, the second from the
 * `RootLogIdNotDerived` revert on canopy main's System tests (6870dd3).
 */
const VECTORS: Array<[string, string, string]> = [
  [
    "checksummed",
    "0x1528b86fF561f617602356efdbD05908a07AA788",
    "1528b86f-f561-f617-6023-56efdbd05908",
  ],
  [
    "lower-case",
    "0x1528b86ff561f617602356efdbd05908a07aa788",
    "1528b86f-f561-f617-6023-56efdbd05908",
  ],
  [
    "checksummed, expected by the contract",
    "0x27Fec2bf956BECD60a12374317197AEecdF74637",
    "27fec2bf-956b-ecd6-0a12-374317197aee",
  ],
  [
    "lower-case, expected by the contract",
    "0x27fec2bf956becd60a12374317197aeecdf74637",
    "27fec2bf-956b-ecd6-0a12-374317197aee",
  ],
];

describe("rootLogIdFromInstanceAddress", () => {
  it.each(VECTORS)("derives from a %s address", (_name, address, expected) => {
    expect(rootLogIdFromInstanceAddress(address)).toBe(expected);
  });

  it.each([
    "not-an-address",
    "",
    "0x1234",
    "0x27fec2bf956becd60a12374317197aeecdf7463",
    "0xZZfec2bf956becd60a12374317197aeecdf74637",
  ])("refuses %j", (input) => {
    expect(() => rootLogIdFromInstanceAddress(input)).toThrow(
      /expected 20-byte address/,
    );
  });
});

describe("e2eReceiptBootstrapRootLogId", () => {
  it("returns the id derived from the claimed contract address", () => {
    expect(
      e2eReceiptBootstrapRootLogId(
        "0x27Fec2bf956BECD60a12374317197AEecdF74637",
      ),
    ).toBe("27fec2bf-956b-ecd6-0a12-374317197aee");
  });
});
