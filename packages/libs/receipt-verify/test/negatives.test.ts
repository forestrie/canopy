import { describe, expect, it } from "vitest";
import { encodeCborDeterministic as encodeCbor } from "@forestrie/encoding";
import { verifyGrantReceiptOffline } from "../src/verify-grant-receipt-offline.js";
import {
  decodeInclusionReceipt,
  encodeInclusionReceipt,
  encodeTsLeafData,
} from "../src/inclusion-receipt.js";
import { RECEIPT_PROTECTED_HEADER } from "./helpers/inclusion-receipt-fixture.js";
import {
  buildGrantReceiptFixture,
  generateP256KeyPair,
} from "./helpers/grant-receipt-fixture.js";
import {
  FOREST_GENESIS_LABEL_BOOTSTRAP_KEY,
  FOREST_GENESIS_LABEL_GENESIS_ALG,
  FOREST_GENESIS_LABEL_GENESIS_VERSION,
  FOREST_GENESIS_SCHEMA_V2,
} from "../src/forest-genesis-labels.js";
import { COSE_ALG_ES256 } from "../src/cose-key.js";

describe("verifyGrantReceiptOffline negatives", () => {
  it("rejects_tampered_receipt", async () => {
    const fx = await buildGrantReceiptFixture();
    const tampered = new Uint8Array(fx.receiptCbor);
    tampered[tampered.length - 1] ^= 0xff;
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: tampered,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
  });

  it("rejects_wrong_genesis_key", async () => {
    const fx = await buildGrantReceiptFixture();
    const other = await generateP256KeyPair();
    const otherRaw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", other.publicKey)) as ArrayBuffer,
    );
    const wrongGenesis = new Uint8Array(
      encodeCbor(
        new Map<number, unknown>([
          [FOREST_GENESIS_LABEL_GENESIS_VERSION, FOREST_GENESIS_SCHEMA_V2],
          [FOREST_GENESIS_LABEL_GENESIS_ALG, COSE_ALG_ES256],
          [FOREST_GENESIS_LABEL_BOOTSTRAP_KEY, otherRaw.slice(1)],
        ]),
      ),
    );
    const result = await verifyGrantReceiptOffline({
      genesisCbor: wrongGenesis,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result).toMatchObject({
      ok: false,
      stage: "signature",
      reason: "signature_invalid",
    });
  });

  it("rejects_wrong_idtimestamp", async () => {
    // The idtimestamp rides in the receipt's ts-leaf-data (ADR-0072 D1), and
    // the leaf commits it: another one rebuilds another peak.
    const fx = await buildGrantReceiptFixture();
    const receipt = decodeInclusionReceipt(fx.receiptCbor);
    receipt.proofs[0]!.tsLeafData = encodeTsLeafData(0x9999999999999999n);
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: encodeInclusionReceipt(receipt),
      grant: fx.grant,
    });
    expect(result).toMatchObject({
      ok: false,
      stage: "signature",
      reason: "signature_invalid",
    });
  });

  it("rejects_truncated_proof_396", async () => {
    const fx = await buildGrantReceiptFixture();
    // No label 396: the receipt decodes (V37) but carries no proof.
    const badReceipt = encodeInclusionReceipt({
      protectedHeader: RECEIPT_PROTECTED_HEADER,
      extras: new Map(),
      proofs: [],
      signature: new Uint8Array(64).fill(1),
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: badReceipt,
      grant: fx.grant,
    });
    expect(result).toMatchObject({
      ok: false,
      stage: "parse",
      reason: "receipt_malformed",
    });
  });

  it("rejects_wrong_grant_commitment", async () => {
    const fx = await buildGrantReceiptFixture();
    const wrongGrant = {
      ...fx.grant,
      grantData: new Uint8Array(64).fill(0xfe),
    };
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: wrongGrant,
    });
    expect(result).toMatchObject({
      ok: false,
      stage: "signature",
      reason: "signature_invalid",
    });
  });

  it("detached_peak_sig_failure_not_inclusion_ok", async () => {
    const fx = await buildGrantReceiptFixture();
    const other = await generateP256KeyPair();
    const otherRaw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", other.publicKey)) as ArrayBuffer,
    );
    const wrongGenesis = new Uint8Array(
      encodeCbor(
        new Map<number, unknown>([
          [FOREST_GENESIS_LABEL_GENESIS_VERSION, FOREST_GENESIS_SCHEMA_V2],
          [FOREST_GENESIS_LABEL_GENESIS_ALG, COSE_ALG_ES256],
          [FOREST_GENESIS_LABEL_BOOTSTRAP_KEY, otherRaw.slice(1)],
        ]),
      ),
    );
    const result = await verifyGrantReceiptOffline({
      genesisCbor: wrongGenesis,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result).toMatchObject({
      ok: false,
      stage: "signature",
      reason: "signature_invalid",
    });
  });
});
