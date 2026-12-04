/**
 * A Forestrie-Grant in the -01 form (protocol ADR-0072 D3, D5): its fields
 * at -65538 hash to the payload, and its receipts ride at 394.
 */
import { describe, expect, it } from "vitest";
import { decodeForestrieGrantCose } from "../src/index.js";
import {
  grantFromVector,
  hex,
  loadProfile01,
} from "./helpers/profile-01-vectors.js";

const v = loadProfile01();
const row = (name: string) =>
  v.transparent_statements.find((r) => r.name === name)!;

describe("decodeForestrieGrantCose", () => {
  it("decodes the grant's fields and its receipts", async () => {
    const decoded = await decodeForestrieGrantCose(
      hex(row("accept/grant-one-receipt").transparent_statement_hex),
    );
    const entry = v.log.entries.find((e) => e.kind === "grant")!;
    if (entry.kind !== "grant") throw new Error("no grant entry");
    const want = grantFromVector(entry.grant);
    expect(decoded.grant.maxHeight).toBe(want.maxHeight);
    expect(decoded.grant.minGrowth).toBe(want.minGrowth);
    expect(decoded.grant.grant).toEqual(want.grant);
    expect(decoded.grant.grantData).toEqual(want.grantData);
    expect(decoded.receipts).toHaveLength(1);
  });

  it.each([
    "reject/grant-fields-substituted",
    "reject/grant-payload-not-inner-hash",
    "reject/grant-65538-absent",
    "reject/grant-65538-keys-out-of-order",
  ])("refuses %s", async (name) => {
    await expect(
      decodeForestrieGrantCose(hex(row(name).transparent_statement_hex)),
    ).rejects.toThrow(/grant_payload_mismatch/);
  });
});
