/**
 * Review finding O3: the checkpoint's sealed size used to be read under a
 * bare `catch` that returned `null`, the same value as a checkpoint that
 * simply carries no consistency proof yet. That made a sealer emitting a
 * header canopy rejects indistinguishable, in the API's own logs, from
 * routine "not sealed yet".
 *
 * A D9 conformance failure is a throw: `buildReceiptForEntry` rejects with
 * the specific reason, where a checkpoint with no proof answers `missing`.
 * The route's outer `catch` logs the throw and answers the generic 404
 * (scrapi-flow.test.ts drives that end to end).
 */
import { encodeCborDeterministic } from "@forestrie/encoding";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { buildReceiptForEntry } from "../src/scrapi/resolve-receipt.js";
import {
  mmrsCheckpointKey,
  placeholderPeakReceipt,
} from "./helpers/mmrs-r2-fixture.js";

const MASSIF_HEIGHT = 3;
const LOG_ID = "b2222222-2222-4222-8222-222222222222";

function proveEnvHasMMRSBucket(e: unknown): asserts e is { R2_MMRS: R2Bucket } {
  if (!e || typeof e !== "object" || !("R2_MMRS" in e)) {
    throw new Error("test env missing R2_MMRS binding");
  }
}

describe("buildReceiptForEntry — D9 protected-header conformance (review finding O3)", () => {
  it("rejects with the specific reason for a non-canonical protected header, not missing", async () => {
    proveEnvHasMMRSBucket(env);

    const placeholderPeak = placeholderPeakReceipt();

    // The sealer's canonical header is `{1: -7, 395: 3, -65933: 8}`
    // (`a3012619018b033a0001018c08`). This vector carries the identical
    // three pairs in REVERSE key order — out of canonical order, which
    // RFC 8949 §4.2 / ADR-0066 D9 reject. Shared with the
    // "reject/keys-reversed" row of the KAT-39 vector,
    // packages/shared/encoding/src/testdata/checkpoint-receipt-kat39.json.
    const malformedProtected = Uint8Array.from(
      Buffer.from("a33a0001018c0819018b030126", "hex"),
    );
    const consistencyProof = encodeCborDeterministic([0n, 8n, [], []]);
    const checkpointUnprotected = new Map<number, unknown>([
      [396, new Map<number, unknown>([[-2, consistencyProof]])],
      [-65931, [placeholderPeak]],
    ]);
    const checkpointBytes = encodeCborDeterministic([
      malformedProtected,
      checkpointUnprotected,
      null,
      new Uint8Array(),
    ]) as Uint8Array;

    await env.R2_MMRS.put(
      mmrsCheckpointKey(LOG_ID, MASSIF_HEIGHT, 0n),
      checkpointBytes,
    );
    // No massif object is written: `buildReceiptForEntry` reads and decodes
    // the checkpoint before it ever looks at the massif, so the malformed
    // header is reached (and throws) first.

    await expect(
      buildReceiptForEntry(LOG_ID, MASSIF_HEIGHT, 1n, env.R2_MMRS),
    ).rejects.toThrow(/out of canonical order/);
  });
});
