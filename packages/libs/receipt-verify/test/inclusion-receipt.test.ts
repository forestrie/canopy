/**
 * Decoding receipts of inclusion in the -01 form (protocol ADR-0072 D1,
 * D10.1, D10.3; V37, V38), against the shared vectors and hand-built forms.
 */
import { describe, expect, it } from "vitest";
import { COSE_LABEL_VDP, encodeCborDeterministic } from "@forestrie/encoding";
import {
  decodeInclusionReceipt,
  encodeInclusionReceipt,
  encodeTsLeafData,
  readTsLeafData,
  ReceiptRefusal,
  type InclusionProof,
} from "../src/index.js";
import {
  PROFILE_01_SHA256,
  hex,
  loadProfile01,
  loadProfile01Raw,
  sha256Hex,
  toHex,
} from "./helpers/profile-01-vectors.js";

const v = loadProfile01();

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof ReceiptRefusal) return err.reason;
    throw err;
  }
  throw new Error("expected a refusal");
}

/** A tag-18 receipt with the given unprotected header and payload. */
function receiptWith(
  unprotected: Map<number, unknown>,
  payload: unknown = null,
) {
  const body = encodeCborDeterministic([
    new Uint8Array([0xa1, 0x01, 0x26]),
    unprotected,
    payload,
    new Uint8Array(64),
  ]);
  return new Uint8Array([0xd2, ...body]);
}

const proofsAt396 = (...proofs: Uint8Array[]) =>
  new Map<number, unknown>([
    [COSE_LABEL_VDP, new Map<number, unknown>([[-1, proofs]])],
  ]);

const proof = (fields: unknown[]) => encodeCborDeterministic(fields);

describe("vendored mmr-profile-01.json", () => {
  it("matches the protocol SHA256SUMS pin", () => {
    expect(sha256Hex(loadProfile01Raw())).toBe(PROFILE_01_SHA256);
  });
});

describe("ts-leaf-data (ADR-0072 D1)", () => {
  it.each(v.ts_leaf_data.map((r) => [r.name, r] as const))("%s", (_n, row) => {
    const ts = hex(row.ts_leaf_data_hex);
    if (row.expect.result === "accept") {
      const id = readTsLeafData(ts);
      expect(id.toString(16).padStart(16, "0")).toBe(
        row.expect.idtimestamp_hex,
      );
      expect(toHex(encodeTsLeafData(id))).toBe(row.ts_leaf_data_hex);
      return;
    }
    expect(refusal(() => readTsLeafData(ts))).toBe(row.expect.reason);
  });

  it("refuses an absent ts-leaf-data", () => {
    expect(refusal(() => readTsLeafData(null))).toBe(
      "ts_leaf_data_unsupported",
    );
  });
});

describe("decodeInclusionReceipt", () => {
  it("decodes and re-encodes every peak receipt byte for byte", () => {
    for (const row of v.peak_receipts) {
      const r = decodeInclusionReceipt(hex(row.receipt_hex));
      expect(r.proofs).toHaveLength(1);
      expect(r.proofs[0]!.mmrIndex).toBe(BigInt(row.peak_index));
      expect(r.proofs[0]!.path).toEqual([]);
      expect(r.payload).toBeNull();
      expect(toHex(encodeInclusionReceipt(r))).toBe(row.receipt_hex);
    }
  });

  it("carries a leaf peak's ts-leaf-data and an interior peak's absence", () => {
    const byIndex = new Map(
      v.peak_receipts.map((r) => [
        r.peak_index,
        decodeInclusionReceipt(hex(r.receipt_hex)),
      ]),
    );
    expect(byIndex.get(6)!.proofs[0]!.tsLeafData).toBeNull();
    expect(toHex(byIndex.get(10)!.proofs[0]!.tsLeafData!)).toBe(
      v.log.entries.find((e) => e.mmr_index === 10)!.ts_leaf_data_hex,
    );
  });

  it("decodes no proofs when 396 is absent, and re-encodes without it (V37)", () => {
    const bytes = receiptWith(new Map());
    const r = decodeInclusionReceipt(bytes);
    expect(r.proofs).toEqual([]);
    expect(encodeInclusionReceipt(r)).toEqual(bytes);
  });

  it("decodes several proofs in increasing order (V37)", () => {
    const bytes = receiptWith(
      proofsAt396(proof([3, []]), proof([4, [new Uint8Array(32)]])),
    );
    const r = decodeInclusionReceipt(bytes);
    expect(r.proofs.map((p: InclusionProof) => p.mmrIndex)).toEqual([3n, 4n]);
    expect(encodeInclusionReceipt(r)).toEqual(bytes);
  });

  it("carries an attached payload for the verifier to refuse", () => {
    const r = decodeInclusionReceipt(
      receiptWith(proofsAt396(proof([3, []])), new Uint8Array(32)),
    );
    expect(r.payload).toHaveLength(32);
  });

  it.each([
    ["proofs out of order", proofsAt396(proof([4, []]), proof([3, []]))],
    ["a repeated index", proofsAt396(proof([3, []]), proof([3, []]))],
    ["396 -> {-1: []}", proofsAt396()],
    ["396 not a map", new Map<number, unknown>([[COSE_LABEL_VDP, [1]]])],
    [
      "the -00 map form",
      proofsAt396(
        proof([
          new Map<number, unknown>([
            [1, 3],
            [2, []],
          ]),
        ]),
      ),
    ],
    [
      "a map-form proof item",
      new Map<number, unknown>([
        [COSE_LABEL_VDP, new Map<number, unknown>([[-1, [new Map([[1, 3]])]]])],
      ]),
    ],
    [
      "an empty ts-leaf-data (V38)",
      proofsAt396(proof([3, [], new Uint8Array()])),
    ],
    ["a path that is a map", proofsAt396(proof([3, new Map()]))],
    ["a negative index", proofsAt396(proof([-1, []]))],
    ["four fields", proofsAt396(proof([3, [], hex("01"), hex("01")]))],
  ])("refuses %s", (_name, unprotected) => {
    expect(
      refusal(() => decodeInclusionReceipt(receiptWith(unprotected))),
    ).toBe("receipt_malformed");
  });

  it("refuses an untagged receipt and an integer payload", () => {
    const tagged = receiptWith(proofsAt396(proof([3, []])));
    expect(refusal(() => decodeInclusionReceipt(tagged.subarray(1)))).toBe(
      "receipt_malformed",
    );
    expect(
      refusal(() =>
        decodeInclusionReceipt(receiptWith(proofsAt396(proof([3, []])), 22)),
      ),
    ).toBe("receipt_malformed");
  });

  it("refuses an encoding of proofs out of order", () => {
    expect(
      refusal(() =>
        encodeInclusionReceipt({
          protectedHeader: new Uint8Array(),
          extras: new Map(),
          proofs: [
            { mmrIndex: 4n, path: [], tsLeafData: null },
            { mmrIndex: 3n, path: [], tsLeafData: null },
          ],
          signature: new Uint8Array(64),
        }),
      ),
    ).toBe("receipt_malformed");
  });
});
