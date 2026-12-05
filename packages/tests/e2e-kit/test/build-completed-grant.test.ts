/**
 * The completed grant the system specs present to canopy-api, in the -01
 * form (protocol ADR-0072 D5): the one receipt in the array at 394, and no
 * -65537; the receipt carries the idtimestamp.
 */
import { describe, expect, it } from "vitest";
import {
  coseUnprotectedToMap,
  decodeCoseSign1,
  encodeCoseSign1Raw,
} from "@forestrie/encoding";
import {
  base64ToBytes,
  bytesToForestrieGrantBase64,
} from "@forestrie/grant-builder";
import { buildCompletedGrantBase64 } from "../src/bootstrap-grant-flow.js";

describe("buildCompletedGrantBase64", () => {
  it("attaches the one receipt at 394, signed bytes unchanged", () => {
    const protectedBstr = new Uint8Array([0xa1, 0x01, 0x26]);
    const payload = new Uint8Array(32).fill(7);
    const signature = new Uint8Array(64).fill(8);
    const grant = encodeCoseSign1Raw(
      protectedBstr,
      new Map(),
      payload,
      signature,
    );
    const receipt = new Uint8Array([0xd2, 0x84, 0x01]);
    const completed = base64ToBytes(
      buildCompletedGrantBase64(bytesToForestrieGrantBase64(grant), receipt),
    );
    const decoded = decodeCoseSign1(completed)!;
    expect(decoded.protectedBstr).toEqual(protectedBstr);
    expect(decoded.payloadBstr).toEqual(payload);
    expect(decoded.signature).toEqual(signature);
    const unprotected = coseUnprotectedToMap(decoded.unprotected);
    expect([...unprotected.keys()]).toEqual([394]);
    expect(unprotected.get(394)).toEqual([receipt]);
  });
});
