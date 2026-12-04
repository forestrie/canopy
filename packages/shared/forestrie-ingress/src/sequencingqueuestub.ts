import type { PullRequest } from "./pullrequest.js";
import type { PullResponse } from "./pullresponse.js";
import type { QueueStats } from "./queuestats.js";
import type { AckRequest, SequencingResult } from "./ack.js";

/**
 * Optional extra fields attached at enqueue (each ≤32 bytes on wire).
 * Used by canopy-api register paths when posting to SequencingQueue.
 */
export interface EnqueueExtras {
  /** Optional extra field 0 (≤32 bytes on wire). */
  extra0?: ArrayBuffer;
  /** Optional extra field 1 (≤32 bytes on wire). */
  extra1?: ArrayBuffer;
  /** Optional extra field 2 (≤32 bytes on wire). */
  extra2?: ArrayBuffer;
  /** Optional extra field 3 (≤32 bytes on wire). */
  extra3?: ArrayBuffer;
}

/**
 * SequencingQueue Durable Object RPC contract (canopy-api stub calls).
 *
 * Implementation: `packages/apps/canopy-api` durableobjects/sequencingqueue.
 * HTTP pull/ack for ranger uses the same shapes via `@canopy/forestrie-ingress`.
 */
export interface SequencingQueueStub {
  /**
   * Enqueue a new entry for sequencing, once per log.
   *
   * The content hash is the entry's entry-digest (protocol ADR-0072 D2, D3).
   * A (log, content hash) the queue already holds, pending or sequenced, is
   * the same entry: nothing is enqueued, and the held row's seq comes back
   * with `duplicate: true` (one entry per statement per log). The check
   * lasts while the queue retains the row.
   *
   * @param logId - Log identifier (16 bytes)
   * @param contentHash - SHA-256 entry-digest (32 bytes)
   * @param extras - Optional extra fields (each ≤32 bytes)
   * @returns The entry's sequence number, and whether it was already held
   */
  enqueue(
    logId: ArrayBuffer,
    contentHash: ArrayBuffer,
    extras?: EnqueueExtras,
  ): Promise<{ seq: number; duplicate: boolean }>;

  /**
   * Pull entries assigned to this poller.
   *
   * @param request - Pull parameters
   * @returns Grouped entries with lease expiry
   */
  pull(request: PullRequest): Promise<PullResponse>;

  /**
   * Acknowledge entries by marking them as sequenced.
   *
   * Updates the first N entries (by seq order) for the given log starting from
   * seqLo with their leaf indices. This is required because seq values are
   * allocated globally across all logs, making per-log seq values non-contiguous.
   *
   * See:
   * [ingress return path](https://github.com/forestrie/arbor/blob/main/docs/arc-cloudflare-do-ingress.md#312-return-path-unification)
   *
   * Acks only the rows the named pull leased (`seqLo`..`seqHi` under
   * `leaseExpiry`). Unless exactly `limit` of them are still pending under
   * that lease, nothing is marked and `acked` is 0 (FOR-655).
   *
   * @param ack - The batch to acknowledge; see {@link AckRequest}
   * @returns Count of entries marked as sequenced: `limit`, or 0 if refused
   */
  ackFirst(ack: AckRequest): Promise<{ acked: number }>;

  /**
   * Resolve a log's content hash to its sequencing result.
   *
   * Returns the leaf index if the entry has been sequenced in `logId`, or
   * null if still pending or unknown there. A queue serves several logs, so
   * the lookup is per log. Derive the massif with `massifIndexFromLeafIndex`
   * (@forestrie/merklelog).
   *
   * See:
   * [resolveContent RPC](https://github.com/forestrie/arbor/blob/main/docs/arc-cloudflare-do-ingress.md#3125-resolvecontent)
   *
   * @param logId - Log identifier (16 bytes), as enqueued
   * @param contentHash - SHA-256 entry-digest (32 bytes)
   * @returns Sequencing result or null if not yet sequenced in that log
   */
  resolveContent(
    logId: ArrayBuffer,
    contentHash: ArrayBuffer,
  ): Promise<SequencingResult | null>;

  /**
   * Get the current pending count.
   * Used by shard discovery endpoint to report per-shard depth.
   *
   * @returns Number of pending entries
   */
  getPendingCount(): Promise<number>;

  /**
   * Get queue statistics.
   *
   * @returns Current queue stats
   */
  stats(): Promise<QueueStats>;

  /**
   * Dev/ops only: wipe durable storage and re-init an empty queue schema.
   * Guarded by HTTP in forestrie-ingress; not exposed via canopy-api.
   */
  devResetStorage(): Promise<void>;
}
