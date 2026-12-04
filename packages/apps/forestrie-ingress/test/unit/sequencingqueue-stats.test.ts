/**
 * SequencingQueue stats() tests.
 */

import { describe, expect, it } from "vitest";
import { ackOf, pullBatch } from "../pulledbatch";
import { getStub } from "./sequencingqueue-fixture";

describe("SequencingQueue stats", () => {
  it("returns empty stats on fresh instance", async () => {
    const stub = getStub("stats-test");
    const stats = await stub.stats();

    expect(stats).toEqual({
      pending: 0,
      deadLetters: 0,
      oldestEntryAgeMs: null,
      activePollers: 0,
      pollerLimitReached: false,
    });
  });

  it("reflects counts after enqueue and ack operations", async () => {
    const stub = getStub("stats-operations-test");
    const logId = new Uint8Array(16).fill(0x08).buffer;
    const hash = (b: number) => new Uint8Array(32).fill(b).buffer;

    // Initially empty
    let stats = await stub.stats();
    expect(stats.pending).toBe(0);
    expect(stats.deadLetters).toBe(0);
    expect(stats.oldestEntryAgeMs).toBeNull();

    // Enqueue entries
    await stub.enqueue(logId, hash(0xf1));
    await stub.enqueue(logId, hash(0xf2));
    await stub.enqueue(logId, hash(0xf3));

    stats = await stub.stats();
    expect(stats.pending).toBe(3);
    expect(stats.oldestEntryAgeMs).toBeGreaterThanOrEqual(0);

    // Pull two and ack them
    const batch = await pullBatch(stub, logId, { batchSize: 2 });
    await stub.ackFirst(ackOf(batch, 0n));

    stats = await stub.stats();
    expect(stats.pending).toBe(1);
  });

  it("devResetStorage clears pending and dead letters", async () => {
    const stub = getStub("dev-reset-storage-test");
    const logId = new Uint8Array(16).fill(0x0a).buffer;
    const contentHash = new Uint8Array(32).fill(0xab).buffer;

    await stub.enqueue(logId, contentHash);
    let stats = await stub.stats();
    expect(stats.pending).toBe(1);

    await stub.devResetStorage();

    stats = await stub.stats();
    expect(stats.pending).toBe(0);
    expect(stats.deadLetters).toBe(0);
    expect(stats.oldestEntryAgeMs).toBeNull();
  });
});
