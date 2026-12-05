/**
 * A Forestrie-Grant in the -01 form (protocol ADR-0072 D3, D5): its fields
 * at -65538 hash to the payload, and its receipts ride at 394.
 */
import { describe, expect, it } from "vitest";
import {
  decodeCborDeterministic,
  decodeGrantPayload,
  encodeCborDeterministic,
  encodeGrantPayload,
  readCoseSign1,
} from "@forestrie/encoding";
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

/**
 * One grant codec (protocol ADR-0076): the verifier's read of -65538 and
 * the codec every caller decodes with agree on a log id's wire form.
 */
describe("grant log ids: one verdict, one encoding", () => {
  const statement = hex(
    row("accept/grant-one-receipt").transparent_statement_hex,
  );
  const sign1 = readCoseSign1(statement);
  const fields = sign1.unprotected.get(-65538) as Uint8Array;

  /** The statement with -65538's key 1 replaced, its signature kept. */
  function withLogId(logId: Uint8Array): {
    statement: Uint8Array;
    fields: Uint8Array;
  } {
    const grantMap = new Map(
      decodeCborDeterministic(fields) as Map<number, unknown>,
    );
    grantMap.set(1, logId);
    const edited = encodeCborDeterministic(grantMap);
    const unprotected = new Map(sign1.unprotected);
    unprotected.set(-65538, edited);
    const body = encodeCborDeterministic([
      sign1.protectedBstr,
      unprotected,
      sign1.payloadBstr,
      sign1.signature,
    ]);
    return {
      statement: new Uint8Array([0xd2, ...body]),
      fields: edited,
    };
  }

  it("refuses a 20-byte log id on both decode paths", async () => {
    const bad = withLogId(new Uint8Array(20).fill(0x11));
    await expect(decodeForestrieGrantCose(bad.statement)).rejects.toThrow(
      /grant_payload_mismatch/,
    );
    expect(() => decodeGrantPayload(bad.fields)).toThrow(/log id/);
  });

  it("encodes the decoded grant's 32-byte log ids as the vector does", async () => {
    const { grant } = await decodeForestrieGrantCose(statement);
    expect(encodeGrantPayload(grant)).toEqual(fields);
  });
});
