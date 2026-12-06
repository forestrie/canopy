/**
 * FOR-297: offline verification of a DELEGATED-key-signed grant receipt via the
 * label-1000 delegation certificate chained to the genesis root.
 */

import { describe, expect, it } from "vitest";
import { verifyGrantReceiptOffline } from "../src/verify-grant-receipt-offline.js";
import { buildDelegatedGrantReceiptFixture } from "./helpers/delegated-receipt-fixture.js";

describe("verifyGrantReceiptOffline — delegated (FOR-297)", () => {
  it("verifies a delegated-key-signed receipt via the label-1000 cert", async () => {
    const fx = await buildDelegatedGrantReceiptFixture();
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result).toMatchObject({ ok: true, stage: "binding" });
  });

  it("rejects a delegation cert signed by a non-genesis root", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({ wrongRoot: true });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_invalid");
  });

  it("rejects a delegated-signed receipt with no delegation cert", async () => {
    // No cert → the verifier only has the root key, which cannot verify a
    // delegated signature: signature_invalid (not delegation_invalid).
    const fx = await buildDelegatedGrantReceiptFixture({ omitCert: true });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("signature_invalid");
  });

  // FOR-420: the cert's coverage/validity window is enforced against the
  // verified leaf, at stage `signature`, before inclusion is reported ok.
  it("rejects a cert whose coverage range excludes the verified leaf", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({ nonCovering: true });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_out_of_range");
  });

  it("rejects a cert expired at the leaf's issuance time", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({
      expiredAtIssuance: true,
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_expired");
  });

  // An inverted window is malformed: the chain is broken, not unbounded.
  it("rejects a cert whose mmrStart exceeds its mmrEnd", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({ invertedRange: true });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_range_malformed");
  });

  // V42: a text key in a certificate payload map is refused, COSE_Key
  // included, not read as absent (which would drop the coverage window).
  it.each(["payload", "cose_key"] as const)(
    "rejects a cert with a text key in its %s",
    async (textKeyIn) => {
      const fx = await buildDelegatedGrantReceiptFixture({ textKeyIn });
      const result = await verifyGrantReceiptOffline({
        genesisCbor: fx.genesisCbor,
        receiptCbor: fx.receiptCbor,
        grant: fx.grant,
      });
      expect(result.ok).toBe(false);
      expect(result.stage).toBe("signature");
      expect(result.reason).toBe("delegation_invalid");
    },
  );

  // NB: the `issuedAt` lower bound is intentionally NOT enforced — on live
  // lanes the cert is signed a few seconds AFTER the leaf is sequenced, so a
  // cert with `issuedAt > leafTime` is valid (verified on lane A). A receipt
  // whose leaf predates the cert's issuedAt therefore still verifies.
  it("accepts a receipt whose leaf time precedes the cert issuedAt", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({
      leafBeforeIssued: true,
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result).toMatchObject({ ok: true, stage: "binding" });
  });

  // plan-2608-13 1.4 (devdocs ADR-0063): a passkey-rooted log's delegation
  // cert carries a WebAuthn envelope; the offline chain walks through it.
  it("verifies a cert signed by a WebAuthn (passkey) root via its envelope", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({ webauthnRoot: true });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result).toMatchObject({ ok: true, stage: "binding" });
  });

  it("rejects a WebAuthn cert whose challenge binds other bytes", async () => {
    // Key possession proven, THIS certificate not bound — the delegation
    // chain is invalid, exactly as a bad plain signature would be.
    const fx = await buildDelegatedGrantReceiptFixture({
      webauthnUnbound: true,
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_invalid");
  });

  // A certificate is where the envelope may ride, so -65800 under ES256 is
  // refused, as on-chain UnexpectedDelegationAlgData (devdocs ADR-0063 §5).
  it("rejects an ES256 cert that also carries a -65800 envelope", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({
      strayEnvelope: true,
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_invalid");
  });

  // A certificate is an untagged COSE_Sign1, as delegation-cose and arbor
  // read it (review finding 1.7); tag 18 is refused, not unwrapped.
  it("rejects an ES256 cert under tag 18", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({ taggedCert: true });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_invalid");
  });

  it("rejects a WebAuthn cert signed by a non-genesis root", async () => {
    const fx = await buildDelegatedGrantReceiptFixture({
      webauthnRoot: true,
      wrongRoot: true,
    });
    const result = await verifyGrantReceiptOffline({
      genesisCbor: fx.genesisCbor,
      receiptCbor: fx.receiptCbor,
      grant: fx.grant,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("signature");
    expect(result.reason).toBe("delegation_invalid");
  });
});
