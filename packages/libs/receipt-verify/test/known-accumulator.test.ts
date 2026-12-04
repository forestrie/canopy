import { describe, expect, it } from "vitest";
import { COSE_LABEL_VDS, encodeCborDeterministic } from "@forestrie/encoding";
import { grantCommitmentHashFromGrant } from "../src/grant-commitment.js";
import {
  decodeInclusionReceipt,
  encodeInclusionProof,
  encodeInclusionReceipt,
  encodeTsLeafData,
} from "../src/inclusion-receipt.js";
import {
  assertSnapshotBinding,
  decodeKnownAccumulator,
  encodeKnownAccumulator,
  verifyReceiptOfflineAgainstKnownAccumulator,
  type KnownAccumulator,
} from "../src/known-accumulator.js";
import { buildGrantReceiptFixture } from "./helpers/grant-receipt-fixture.js";
import {
  leafAt,
  peakOf,
  signedInclusionReceipt,
} from "./helpers/inclusion-receipt-fixture.js";

/** `receiptCbor` with `peak` attached in place of the nil payload. */
function attachPeak(receiptCbor: Uint8Array, peak: Uint8Array): Uint8Array {
  const r = decodeInclusionReceipt(receiptCbor);
  const body = encodeCborDeterministic([
    r.protectedHeader,
    new Map<number, unknown>([
      [
        396,
        new Map<number, unknown>([[-1, r.proofs.map(encodeInclusionProof)]]),
      ],
    ]),
    peak,
    r.signature,
  ]);
  return new Uint8Array([0xd2, ...body]);
}

/** The grant fixture, its entry-digest (D3), and the peak its receipt reaches. */
async function anchoredFixture() {
  const fx = await buildGrantReceiptFixture();
  const entryDigest = await grantCommitmentHashFromGrant(fx.grant);
  const { proofs } = decodeInclusionReceipt(fx.receiptCbor);
  const peak = await peakOf(
    1n,
    await leafAt(1n, fx.idtimestamp, entryDigest),
    proofs[0]!.path,
  );
  return { fx, entryDigest, peak };
}

describe("verifyReceiptOfflineAgainstKnownAccumulator", () => {
  it("verifies when the recomputed peak is in the known accumulator", async () => {
    const { fx, entryDigest, peak } = await anchoredFixture();
    const result = await verifyReceiptOfflineAgainstKnownAccumulator({
      receiptCbor: fx.receiptCbor,
      entryDigest,
      accumulator: [peak],
      // The fixture's leaf 1 sits under the size-3 MMR's single peak (node 2).
      size: 3n,
    });
    expect(result).toEqual({
      ok: true,
      stage: "binding",
      inclusion: { mmrIndex: 1n, idtimestamp: fx.idtimestamp, peak },
    });
  });

  it("fails closed when the receipt leaf postdates the known accumulator size", async () => {
    const { fx, entryDigest } = await anchoredFixture();
    const result = await verifyReceiptOfflineAgainstKnownAccumulator({
      receiptCbor: fx.receiptCbor,
      entryDigest,
      accumulator: [],
      size: 1n, // receipt leaf is mmrIndex 1n; 1n is not > 1n, so this is "postdates or equals"
    });
    expect(result).toEqual({
      ok: false,
      stage: "signature",
      reason: "receipt_newer_than_known_accumulator",
    });
  });

  it.each([
    ["another entry", "entry"],
    ["another idtimestamp", "idtimestamp"],
    ["a garbage inclusion path", "path"],
    ["no anchored peak", "accumulator"],
  ] as const)("rejects %s", async (_what, tamper) => {
    const { fx, entryDigest, peak } = await anchoredFixture();
    const receipt = decodeInclusionReceipt(fx.receiptCbor);
    if (tamper === "idtimestamp") {
      receipt.proofs[0]!.tsLeafData = encodeTsLeafData(0x7e7e7e7e7e7e7e7en);
    }
    if (tamper === "path") {
      receipt.proofs[0]!.path = [new Uint8Array(32).fill(0x99)];
    }
    const result = await verifyReceiptOfflineAgainstKnownAccumulator({
      receiptCbor: encodeInclusionReceipt(receipt),
      entryDigest:
        tamper === "entry" ? new Uint8Array(32).fill(0x11) : entryDigest,
      accumulator:
        tamper === "accumulator" ? [new Uint8Array(32).fill(0xee)] : [peak],
      size: 3n,
    });
    expect(result).toEqual({
      ok: false,
      stage: "signature",
      reason: "peak_not_in_known_accumulator",
    });
  });

  it.each([
    ["vds 2 differs from the trusted 3", 2, "vds_mismatch"],
    ["vds absent", undefined, "vds_unsupported"],
  ] as const)(
    "rejects a receipt whose %s, at the parse stage (D7)",
    async (_what, vds, reason) => {
      const { fx, entryDigest, peak } = await anchoredFixture();
      const receipt = decodeInclusionReceipt(fx.receiptCbor);
      receipt.protectedHeader = encodeCborDeterministic(
        new Map<number, unknown>([
          [1, -7],
          ...(vds === undefined
            ? []
            : ([[COSE_LABEL_VDS, vds]] as [number, unknown][])),
        ]),
      );
      const result = await verifyReceiptOfflineAgainstKnownAccumulator({
        receiptCbor: encodeInclusionReceipt(receipt),
        entryDigest,
        accumulator: [peak],
        size: 3n,
      });
      expect(result).toEqual({ ok: false, stage: "parse", reason });
    },
  );

  it("rejects a malformed receipt at the parse stage", async () => {
    const result = await verifyReceiptOfflineAgainstKnownAccumulator({
      receiptCbor: new Uint8Array([0x00]),
      entryDigest: new Uint8Array(32),
      accumulator: [],
      size: 10n,
    });
    expect(result).toEqual({
      ok: false,
      stage: "parse",
      reason: "receipt_malformed",
    });
  });

  it("refuses an attached peak (ADR-0072 D10.2)", async () => {
    const { fx, entryDigest, peak } = await anchoredFixture();
    const result = await verifyReceiptOfflineAgainstKnownAccumulator({
      receiptCbor: attachPeak(fx.receiptCbor, peak),
      entryDigest,
      accumulator: [peak],
      size: 3n,
    });
    expect(result).toEqual({
      ok: false,
      stage: "parse",
      reason: "receipt_malformed",
    });
  });
});

describe("known accumulator snapshot artifact", () => {
  const sample: KnownAccumulator = {
    version: 1,
    chainId: 84532n,
    univocity: new Uint8Array(20).fill(0xab),
    logId: new Uint8Array(32).fill(0xcd),
    size: 42n,
    accumulator: [new Uint8Array(32).fill(0x01), new Uint8Array(32).fill(0x02)],
    blockNumber: 123456n,
    blockHash: new Uint8Array(32).fill(0xef),
  };

  it("round-trips through canonical CBOR", () => {
    const decoded = decodeKnownAccumulator(encodeKnownAccumulator(sample));
    expect(decoded).toEqual(sample);
  });

  it("rejects a non-canonical / malformed snapshot", () => {
    expect(() => decodeKnownAccumulator(new Uint8Array([0xff]))).toThrow(
      /not canonical CBOR/,
    );
  });

  it("assertSnapshotBinding passes for the matching univocity/logId", () => {
    expect(() =>
      assertSnapshotBinding(sample, {
        univocity: "0x" + "ab".repeat(20),
        logId: "cd".repeat(32),
      }),
    ).not.toThrow();
  });

  it("assertSnapshotBinding rejects a mismatched univocity", () => {
    expect(() =>
      assertSnapshotBinding(sample, { univocity: "0x" + "11".repeat(20) }),
    ).toThrow(/bound to univocity/);
  });

  it("assertSnapshotBinding rejects a mismatched logId", () => {
    expect(() =>
      assertSnapshotBinding(sample, { logId: "11".repeat(32) }),
    ).toThrow(/bound to log/);
  });
});

describe("verifyReceiptOfflineAgainstKnownAccumulator: peak position (V35)", () => {
  it("a height-0 peak binds its position: a forged mmrIndex does not match", async () => {
    // Size 4: peaks at nodes 2 and 3; node 3 is a leaf, so its receipt has
    // an EMPTY path. The -01 leaf commits its index, so the same entry
    // claimed at index 0 rebuilds another value.
    const idtimestamp = 0x0303030303030303n;
    const entryDigest = new Uint8Array(32).fill(0x33);
    const leaf3 = await leafAt(3n, idtimestamp, entryDigest);
    const accumulator = [new Uint8Array(32).fill(0x22), leaf3];
    const signer = (
      (await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign", "verify"],
      )) as CryptoKeyPair
    ).privateKey;
    const verify = async (mmrIndex: bigint) =>
      verifyReceiptOfflineAgainstKnownAccumulator({
        receiptCbor: await signedInclusionReceipt({
          signer,
          peak: leaf3,
          mmrIndex,
          path: [],
          idtimestamp,
        }),
        entryDigest,
        accumulator,
        size: 4n,
      });
    expect(await verify(3n)).toMatchObject({ ok: true, stage: "binding" });
    expect(await verify(0n)).toEqual({
      ok: false,
      stage: "signature",
      reason: "peak_not_in_known_accumulator",
    });
  });
});
