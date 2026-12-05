/**
 * Grant registration holds one entry per (owner log, inner hash), the same
 * check statements use: the queue's `enqueue` answers a held entry as a
 * duplicate, and canopy returns the first registration's status URL.
 */

import { describe, expect, it } from "vitest";
import { enqueueGrantForSequencing } from "../src/scrapi/grant-sequencing.js";

function fakeQueue(held: Set<string>) {
  const calls: { logId: Uint8Array; contentHash: Uint8Array }[] = [];
  const stub = {
    async enqueue(logId: ArrayBuffer, contentHash: ArrayBuffer) {
      const l = new Uint8Array(logId);
      const c = new Uint8Array(contentHash);
      calls.push({ logId: l, contentHash: c });
      const key = `${l.join(",")}/${c.join(",")}`;
      const duplicate = held.has(key);
      held.add(key);
      return { seq: 1, duplicate };
    },
    async resolveContent() {
      throw new Error("grant registration must not poll the queue");
    },
  };
  const ns = {
    idFromName: () => ({}) as DurableObjectId,
    get: () => stub,
  } as unknown as DurableObjectNamespace;
  return { ns, calls };
}

describe("enqueueGrantForSequencing", () => {
  it("enqueues once per (owner log, inner) and answers a repeat with the same status URL", async () => {
    const { ns, calls } = fakeQueue(new Set());
    const owner = new Uint8Array(16).fill(0x42);
    const inner = new Uint8Array(32).fill(0x9c);
    const env = { sequencingQueue: ns, shardCountStr: "1" };
    const bootstrap = "00000000-0000-4000-8000-000000000001";

    const first = await enqueueGrantForSequencing(owner, inner, env, bootstrap);
    const again = await enqueueGrantForSequencing(owner, inner, env, bootstrap);

    expect(first.duplicate).toBe(false);
    expect(again.duplicate).toBe(true);
    expect(again.statusUrlPath).toBe(first.statusUrlPath);
    expect(first.statusUrlPath).toBe(
      `/logs/${bootstrap}/42424242-4242-4242-4242-424242424242/entries/${"9c".repeat(32)}`,
    );
    expect(calls).toEqual([
      { logId: owner, contentHash: inner },
      { logId: owner, contentHash: inner },
    ]);
  });
});
