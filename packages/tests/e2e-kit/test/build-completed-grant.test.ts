/**
 * The completed grant the system specs present to canopy-api: the receipt
 * at 396 and the idtimestamp (the entry id's first half) at -65537, the
 * labels canopy-api's grant admission reads until it adopts -01.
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
  it("attaches the receipt at 396 and the idtimestamp at -65537, signed bytes unchanged", () => {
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
      buildCompletedGrantBase64(
        bytesToForestrieGrantBase64(grant),
        receipt,
        "0102030405060708000000000000162e",
      ),
    );
    const decoded = decodeCoseSign1(completed)!;
    expect(decoded.protectedBstr).toEqual(protectedBstr);
    expect(decoded.payloadBstr).toEqual(payload);
    expect(decoded.signature).toEqual(signature);
    const unprotected = coseUnprotectedToMap(decoded.unprotected);
    expect(unprotected.get(396)).toEqual(receipt);
    expect(unprotected.get(-65537)).toEqual(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    );
  });
});
