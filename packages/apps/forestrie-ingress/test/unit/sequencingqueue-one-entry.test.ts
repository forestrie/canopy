/**
 * One entry per statement per log (plan decision V22): the queue refuses a
 * (log, entry-digest) it already holds, pending or sequenced, and
 * resolveContent answers per log, because one queue shard serves several
 * logs. canopy enqueues the entry-digest as the content hash (protocol
 * ADR-0072 D2), so a statement resubmitted in another wrapping is the same
 * entry.
 */

import { describe, expect, it } from "vitest";
import { getStub } from "./sequencingqueue-fixture";
import { ackOf, batchFor, pullBatch, pullBatches } from "../pulledbatch";

const log = (b: number) => new Uint8Array(16).fill(b).buffer;
const digest = (b: number) => new Uint8Array(32).fill(b).buffer;

describe("SequencingQueue: one entry per statement per log", () => {
  it("answers a pending (log, entry-digest) with its first seq and enqueues nothing", async () => {
    const stub = getStub("one-entry-pending");
    const first = await stub.enqueue(log(0x01), digest(0xa1));
    const again = await stub.enqueue(log(0x01), digest(0xa1));

    expect(first).toEqual({ seq: first.seq, duplicate: false });
    expect(again).toEqual({ seq: first.seq, duplicate: true });
    expect((await stub.stats()).pending).toBe(1);
  });

  it("answers a sequenced (log, entry-digest) as a duplicate too", async () => {
    const stub = getStub("one-entry-sequenced");
    const first = await stub.enqueue(log(0x02), digest(0xa2));
    await stub.ackFirst(ackOf(await pullBatch(stub, log(0x02)), 5n));

    const again = await stub.enqueue(log(0x02), digest(0xa2));
    expect(again).toEqual({ seq: first.seq, duplicate: true });
    expect((await stub.stats()).pending).toBe(0);
    expect(await stub.resolveContent(log(0x02), digest(0xa2))).toEqual({
      leafIndex: 5n,
    });
  });

  it("holds one statement in two logs on one queue, and resolves it per log", async () => {
    const stub = getStub("one-entry-two-logs");
    const a = await stub.enqueue(log(0x0a), digest(0xb0));
    const b = await stub.enqueue(log(0x0b), digest(0xb0));
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(false);
    expect(b.seq).not.toBe(a.seq);

    const batches = await pullBatches(stub);
    await stub.ackFirst(ackOf(batchFor(batches, log(0x0a)), 3n));
    expect(await stub.resolveContent(log(0x0a), digest(0xb0))).toEqual({
      leafIndex: 3n,
    });
    // Sequenced in log A only: log B's entry is still pending.
    expect(await stub.resolveContent(log(0x0b), digest(0xb0))).toBeNull();

    await stub.ackFirst(ackOf(batchFor(batches, log(0x0b)), 9n));
    expect(await stub.resolveContent(log(0x0b), digest(0xb0))).toEqual({
      leafIndex: 9n,
    });
    expect(await stub.resolveContent(log(0x0a), digest(0xb0))).toEqual({
      leafIndex: 3n,
    });
  });
});
