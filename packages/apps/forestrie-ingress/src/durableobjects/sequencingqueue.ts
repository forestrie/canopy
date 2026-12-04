/**
 * SequencingQueue Durable Object
 *
 * A domain-aware sequencing queue that replaces the R2_LEAVES buffer and
 * Cloudflare Queue for ingress processing. Entries are enqueued by canopy-api
 * and pulled by ranger instances via HTTP.
 *
 * See: arbor/docs/arc-cloudflare-do-ingress.md
 */

import { DurableObject } from "cloudflare:workers";
import {
  QueueFullError,
  type PullRequest,
  type PullResponse,
  type LogGroup,
  type Entry,
  type QueueStats,
  type EnqueueExtras,
  type AckRequest,
} from "@canopy/forestrie-ingress-types";
import { decodeUint64Be8, encodeUint64Be8 } from "@forestrie/encoding";
import type { Env } from "../env.js";
import { retainedEntryCount } from "./retention.js";

/** Maximum pending entries before backpressure kicks in */
const MAX_PENDING = 100_000;

/** Maximum size for extra fields in bytes */
const MAX_EXTRA_SIZE = 32;

/** Content hashes are sha256 digests; ranger rejects any other length. */
const CONTENT_HASH_SIZE = 32;

/** Poller is considered inactive after this many ms without a pull */
const POLLER_TIMEOUT_MS = 4000;

/** Maximum delivery attempts before moving to dead letters */
const MAX_ATTEMPTS = 5;

/**
 * Maximum number of active pollers before rejecting new ones.
 * See: arbor/docs/adr-0007-cf-do-ingress-poller-limits.md
 */
const MAX_POLLERS = 50;

/** Poller state tracked in memory */
interface PollerState {
  lastSeen: number;
}

/**
 * Simple hash function (djb2) for consistent hashing.
 * Returns a non-negative 32-bit integer.
 *
 * This is intentionally a non-cryptographic hash. It's used only for load
 * distribution across pollers, which is not security-sensitive.
 * See: arbor/docs/adr-0006-cf-do-ingress-hash-function.md
 *
 * @internal Exported for testing
 */
export function djb2Hash(data: Uint8Array): number {
  let hash = 5381;
  for (let i = 0; i < data.length; i++) {
    hash = ((hash << 5) + hash + data[i]) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Assign a log to a poller using consistent hashing.
 * Given a sorted list of poller IDs, returns the assigned poller ID.
 * @internal Exported for testing
 */
export function assignLog(logId: ArrayBuffer, pollerIds: string[]): string {
  if (pollerIds.length === 0) {
    throw new Error("No active pollers");
  }
  const sorted = [...pollerIds].sort();
  const hash = djb2Hash(new Uint8Array(logId));
  return sorted[hash % sorted.length];
}

/**
 * SequencingQueue Durable Object class.
 *
 * Uses SQLite storage for durability with in-memory caches for performance.
 */
export class SequencingQueue extends DurableObject<Env> {
  private initialized = false;

  /** In-memory count of pending entries (not yet acked) */
  private pendingCount = 0;

  /** Next sequence number to assign */
  private nextSeq = 1;

  /** Active pollers tracked in memory */
  private pollers: Map<string, PollerState> = new Map();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  /**
   * Update poller state and expire stale pollers.
   * Returns the list of active poller IDs, or null if the poller limit has
   * been reached and this is a new poller (existing pollers are always updated).
   *
   * See: arbor/docs/adr-0007-cf-do-ingress-poller-limits.md
   */
  private updatePollers(pollerId: string): string[] | null {
    const now = Date.now();

    // Expire stale pollers first
    const cutoff = now - POLLER_TIMEOUT_MS;
    for (const [id, state] of this.pollers) {
      if (state.lastSeen < cutoff) {
        this.pollers.delete(id);
      }
    }

    // Check if this is a new poller and we're at capacity
    const isNewPoller = !this.pollers.has(pollerId);
    if (isNewPoller && this.pollers.size >= MAX_POLLERS) {
      // Don't add new poller, return null to signal empty response
      return null;
    }

    // Update/add the poller
    this.pollers.set(pollerId, { lastSeen: now });
    return Array.from(this.pollers.keys());
  }

  /**
   * Ensure the SQLite schema is created.
   * Called lazily on first operation.
   *
   * `leaf_index` is a uint64 stored as an 8-byte big-endian BLOB
   * (`encodeUint64Be8` in `@forestrie/encoding`): SQLite `INTEGER` is signed,
   * and memcmp order on be8 is numeric order, so the `(log_id, leaf_index)`
   * index and range comparisons stay correct. Every value and parameter must
   * go through the codec; triggers reject anything else, because SQLite sorts
   * every INTEGER below every BLOB. No massif index is stored: readers derive
   * it from leaf_index (FOR-620).
   */
  private ensureSchema(): void {
    if (this.initialized) return;

    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS queue_entries (
        seq INTEGER PRIMARY KEY,
        log_id BLOB NOT NULL,
        content_hash BLOB NOT NULL,
        extra0 BLOB CHECK (extra0 IS NULL OR length(extra0) <= 32),
        extra1 BLOB CHECK (extra1 IS NULL OR length(extra1) <= 32),
        extra2 BLOB CHECK (extra2 IS NULL OR length(extra2) <= 32),
        extra3 BLOB CHECK (extra3 IS NULL OR length(extra3) <= 32),
        visible_after INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        enqueued_at INTEGER NOT NULL,
        -- Sequencing result (NULL until sequenced): uint64 be8
        leaf_index BLOB DEFAULT NULL,
        acked_at INTEGER DEFAULT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_log_visible
        ON queue_entries (log_id, visible_after);

      CREATE INDEX IF NOT EXISTS idx_visible
        ON queue_entries (visible_after);

      CREATE INDEX IF NOT EXISTS idx_attempts
        ON queue_entries (attempts);

      -- One entry per statement per log: enqueue and resolveContent look
      -- a content hash up within its log (plan decision V22).
      CREATE INDEX IF NOT EXISTS idx_log_content
        ON queue_entries (log_id, content_hash);

      CREATE INDEX IF NOT EXISTS idx_log_leaf
        ON queue_entries (log_id, leaf_index);

      -- One row: the last leaseExpiry handed out. Each pull's lease is
      -- strictly greater, so a lease value names exactly one pull (FOR-655).
      CREATE TABLE IF NOT EXISTS lease_clock (
        id INTEGER PRIMARY KEY CHECK (id = 0),
        last_lease INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dead_letters (
        seq INTEGER PRIMARY KEY,
        log_id BLOB NOT NULL,
        content_hash BLOB NOT NULL,
        extra0 BLOB,
        extra1 BLOB,
        extra2 BLOB,
        extra3 BLOB,
        attempts INTEGER NOT NULL,
        enqueued_at INTEGER NOT NULL,
        dead_at INTEGER NOT NULL,
        reason TEXT
      );
    `);

    this.assertUint64LeafIndexSchema();
    this.installLeafIndexTriggers();

    this.initialized = true;

    // Initialize in-memory state from SQLite
    this.initializeFromStorage();
  }

  /**
   * Refuse storage created before leaf indices were uint64 be8 BLOBs.
   *
   * `CREATE TABLE IF NOT EXISTS` leaves an older table's INTEGER column in
   * place, and INTEGER rows would mis-compare against be8 parameters. There
   * is no migration: the queue holds only transient state, so the deploy
   * resets it (`devResetStorage`, see docs/agents/gotchas.md).
   */
  private assertUint64LeafIndexSchema(): void {
    const columns = this.ctx.storage.sql
      .exec<{ name: string; type: string }>("PRAGMA table_info(queue_entries)")
      .toArray();
    const col = columns.find((c) => c.name === "leaf_index");
    if (col?.type.toUpperCase() !== "BLOB") {
      throw new Error(
        `SequencingQueue storage predates uint64 leaf indices ` +
          `(leaf_index is ${col?.type ?? "missing"}); reset this queue`,
      );
    }
  }

  /**
   * `BEFORE INSERT` / `BEFORE UPDATE` triggers that abort any write leaving
   * `leaf_index` neither NULL nor an 8-byte BLOB.
   */
  private installLeafIndexTriggers(): void {
    const valid =
      "(NEW.leaf_index IS NULL OR " +
      "(typeof(NEW.leaf_index) = 'blob' AND length(NEW.leaf_index) = 8))";
    for (const op of ["INSERT", "UPDATE"]) {
      this.ctx.storage.sql.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_queue_entries_leaf_index_${op.toLowerCase()}
        BEFORE ${op} ON queue_entries
        WHEN NOT ${valid}
        BEGIN
          SELECT RAISE(ABORT, 'queue_entries: leaf_index must be NULL or an 8-byte big-endian BLOB');
        END
      `);
    }
  }

  /**
   * Initialize in-memory counters from SQLite state.
   * Called once after schema creation.
   */
  private initializeFromStorage(): void {
    // Get pending count (only entries not yet sequenced)
    const countResult = this.ctx.storage.sql
      .exec<{
        cnt: number;
      }>("SELECT COUNT(*) as cnt FROM queue_entries WHERE leaf_index IS NULL")
      .toArray();
    this.pendingCount = countResult[0]?.cnt ?? 0;

    // Next seq must exceed both queue_entries and dead_letters. Rows moved to
    // dead_letters keep their seq (PRIMARY KEY there); if we only looked at
    // queue_entries, after hibernation we could assign a recycled seq and
    // movePoisonToDeadLetters would INSERT duplicate dead_letters.seq
    // (SQLITE_CONSTRAINT_PRIMARYKEY on dead_letters.seq).
    const maxSeqResult = this.ctx.storage.sql
      .exec<{
        max_seq: number | null;
      }>(
        `SELECT MAX(seq) AS max_seq FROM (
           SELECT seq FROM queue_entries
           UNION ALL
           SELECT seq FROM dead_letters
         )`,
      )
      .toArray();
    const maxSeq = maxSeqResult[0]?.max_seq ?? 0;
    this.nextSeq = (maxSeq ?? 0) + 1;
  }

  /**
   * Validate that an ArrayBuffer is within the allowed size for extra fields.
   */
  private validateExtraSize(
    extra: ArrayBuffer | undefined,
    name: string,
  ): void {
    if (extra && extra.byteLength > MAX_EXTRA_SIZE) {
      throw new Error(
        `${name} exceeds maximum size: ${extra.byteLength} > ${MAX_EXTRA_SIZE} bytes`,
      );
    }
  }

  /**
   * Enqueue a new entry for sequencing, once per log.
   *
   * The content hash is the entry-digest canopy computed (protocol
   * ADR-0072 D2 for a statement, D3 for a grant), so a (log, content hash)
   * this queue already holds, pending or sequenced, is the same entry: it
   * is answered with that row's seq and `duplicate: true`, and nothing is
   * enqueued (plan decision V22). The check lasts while the row is
   * retained ({@link retainedEntryCount}); a resubmission after that is a
   * new entry. A dead-lettered row is neither pending nor sequenced, so
   * its statement may be enqueued again.
   */
  async enqueue(
    logId: ArrayBuffer,
    contentHash: ArrayBuffer,
    extras?: EnqueueExtras,
  ): Promise<{ seq: number; duplicate: boolean }> {
    this.ensureSchema();

    // ranger hashes the content hash into a sha256 leaf and fails the whole
    // batch on a bad one, so a wrong-length hash would block its log and,
    // after MAX_ATTEMPTS, dead-letter the good entries pulled with it
    // (FOR-653). Reject it here instead.
    if (contentHash.byteLength !== CONTENT_HASH_SIZE) {
      throw new Error(
        `contentHash must be ${CONTENT_HASH_SIZE} bytes, got ${contentHash.byteLength}`,
      );
    }

    // Validate extra field sizes
    if (extras) {
      this.validateExtraSize(extras.extra0, "extra0");
      this.validateExtraSize(extras.extra1, "extra1");
      this.validateExtraSize(extras.extra2, "extra2");
      this.validateExtraSize(extras.extra3, "extra3");
    }

    // Before backpressure: a duplicate enqueues nothing, so a full queue
    // does not refuse it. The lookup and the insert below run with no
    // await between them, so two concurrent submissions cannot both insert.
    const held = this.ctx.storage.sql
      .exec<{ seq: number }>(
        `SELECT seq FROM queue_entries
         WHERE log_id = ? AND content_hash = ?
         ORDER BY seq ASC
         LIMIT 1`,
        logId,
        contentHash,
      )
      .toArray()[0];
    if (held) {
      return { seq: held.seq, duplicate: true };
    }

    // Check backpressure - throw QueueFullError for proper 503 handling
    if (this.pendingCount >= MAX_PENDING) {
      throw new QueueFullError(this.pendingCount, MAX_PENDING);
    }

    const seq = this.nextSeq++;
    const now = Date.now();

    this.ctx.storage.sql.exec(
      `INSERT INTO queue_entries
       (seq, log_id, content_hash, extra0, extra1, extra2, extra3, visible_after, enqueued_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      seq,
      logId,
      contentHash,
      extras?.extra0 ?? null,
      extras?.extra1 ?? null,
      extras?.extra2 ?? null,
      extras?.extra3 ?? null,
      now,
    );

    this.pendingCount++;

    return { seq, duplicate: false };
  }

  /**
   * Pull entries assigned to this poller.
   */
  async pull(request: PullRequest): Promise<PullResponse> {
    this.ensureSchema();

    const now = Date.now();

    // Update poller state and get active pollers
    const activePollerIds = this.updatePollers(request.pollerId);

    // If poller limit reached and this is a new poller, return empty response
    if (activePollerIds === null) {
      return {
        version: 1,
        leaseExpiry: now + request.visibilityMs,
        logGroups: [],
      };
    }

    const leaseExpiry = this.allocateLeaseExpiry(now + request.visibilityMs);

    // First, move poison messages to dead letters
    this.movePoisonToDeadLetters(now);

    // Find logs with visible pending entries (not yet sequenced)
    const visibleLogs = this.ctx.storage.sql
      .exec<{ log_id: ArrayBuffer }>(
        `SELECT DISTINCT log_id FROM queue_entries
         WHERE leaf_index IS NULL
           AND (visible_after IS NULL OR visible_after <= ?)`,
        now,
      )
      .toArray();

    // Filter to logs assigned to this poller
    const assignedLogIds: ArrayBuffer[] = [];
    for (const row of visibleLogs) {
      const assignedPoller = assignLog(row.log_id, activePollerIds);
      if (assignedPoller === request.pollerId) {
        assignedLogIds.push(row.log_id);
      }
    }

    // Build grouped response
    const logGroups: LogGroup[] = [];
    let totalEntries = 0;

    for (const logId of assignedLogIds) {
      if (totalEntries >= request.batchSize) break;

      const remaining = request.batchSize - totalEntries;
      const { entries, seqLo, seqHi } = this.pullEntriesForLog(
        logId,
        remaining,
        leaseExpiry,
        now,
      );

      if (entries.length > 0) {
        logGroups.push({
          logId,
          seqLo,
          seqHi,
          entries,
        });

        totalEntries += entries.length;
      }
    }

    return {
      version: 1,
      leaseExpiry,
      logGroups,
    };
  }

  /**
   * Pull entries for a single log, update visibility, and increment attempts.
   * Only pulls pending entries (leaf_index IS NULL).
   */
  private pullEntriesForLog(
    logId: ArrayBuffer,
    limit: number,
    leaseExpiry: number,
    now: number,
  ): { entries: Entry[]; seqLo: number; seqHi: number } {
    // Query visible pending entries for this log (not yet sequenced)
    const rows = this.ctx.storage.sql
      .exec<{
        seq: number;
        content_hash: ArrayBuffer;
        extra0: ArrayBuffer | null;
        extra1: ArrayBuffer | null;
        extra2: ArrayBuffer | null;
        extra3: ArrayBuffer | null;
      }>(
        `SELECT seq, content_hash, extra0, extra1, extra2, extra3
         FROM queue_entries
         WHERE log_id = ? AND leaf_index IS NULL
           AND (visible_after IS NULL OR visible_after <= ?)
         ORDER BY seq ASC
         LIMIT ?`,
        logId,
        now,
        limit,
      )
      .toArray();

    if (rows.length === 0) return { entries: [], seqLo: 0, seqHi: 0 };

    // Lease exactly the rows returned: the same predicate as the SELECT,
    // within its seq range. Rows in the range that another poller holds
    // (or that are sequenced) keep their lease and attempts (FOR-655).
    const seqLo = rows[0].seq;
    const seqHi = rows[rows.length - 1].seq;

    this.ctx.storage.sql.exec(
      `UPDATE queue_entries
       SET visible_after = ?, attempts = attempts + 1
       WHERE log_id = ? AND seq >= ? AND seq <= ? AND leaf_index IS NULL
         AND (visible_after IS NULL OR visible_after <= ?)`,
      leaseExpiry,
      logId,
      seqLo,
      seqHi,
      now,
    );

    const entries = rows.map((row) => ({
      contentHash: row.content_hash,
      extra0: row.extra0,
      extra1: row.extra1,
      extra2: row.extra2,
      extra3: row.extra3,
    }));
    return { entries, seqLo, seqHi };
  }

  /**
   * The lease for one pull: `candidate` (now + visibilityMs), raised if
   * needed to one more than the last lease handed out, and persisted. Two
   * pulls therefore never share a leaseExpiry, even in the same millisecond,
   * with different visibilityMs, or across a DO restart, so an ack's
   * `visible_after = leaseExpiry` matches only the rows its own pull leased
   * (FOR-655). The raise is at most one ms per pull in a burst.
   */
  private allocateLeaseExpiry(candidate: number): number {
    const last = this.ctx.storage.sql
      .exec<{
        last_lease: number;
      }>("SELECT last_lease FROM lease_clock WHERE id = 0")
      .toArray()[0]?.last_lease;
    const lease =
      last !== undefined && last >= candidate ? last + 1 : candidate;
    this.ctx.storage.sql.exec(
      `INSERT INTO lease_clock (id, last_lease) VALUES (0, ?)
       ON CONFLICT(id) DO UPDATE SET last_lease = excluded.last_lease`,
      lease,
    );
    return lease;
  }

  /**
   * Move entries exceeding MAX_ATTEMPTS to dead_letters table.
   * Only affects pending entries (not yet sequenced) whose lease has
   * expired: a batch on its last attempt may be mid-commit, and deleting
   * its rows would leave ranger's ack nothing to match (FOR-655).
   */
  private movePoisonToDeadLetters(now: number): void {
    // Find poison entries (pending only)
    const poisonEntries = this.ctx.storage.sql
      .exec<{
        seq: number;
        log_id: ArrayBuffer;
        content_hash: ArrayBuffer;
        extra0: ArrayBuffer | null;
        extra1: ArrayBuffer | null;
        extra2: ArrayBuffer | null;
        extra3: ArrayBuffer | null;
        attempts: number;
        enqueued_at: number;
      }>(
        `SELECT seq, log_id, content_hash, extra0, extra1, extra2, extra3, attempts, enqueued_at
         FROM queue_entries
         WHERE leaf_index IS NULL AND attempts >= ?
           AND (visible_after IS NULL OR visible_after <= ?)`,
        MAX_ATTEMPTS,
        now,
      )
      .toArray();

    for (const entry of poisonEntries) {
      // Insert into dead_letters
      this.ctx.storage.sql.exec(
        `INSERT INTO dead_letters
         (seq, log_id, content_hash, extra0, extra1, extra2, extra3, attempts, enqueued_at, dead_at, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        entry.seq,
        entry.log_id,
        entry.content_hash,
        entry.extra0,
        entry.extra1,
        entry.extra2,
        entry.extra3,
        entry.attempts,
        entry.enqueued_at,
        now,
        `exceeded max attempts (${MAX_ATTEMPTS})`,
      );

      // Delete from queue_entries
      this.ctx.storage.sql.exec(
        `DELETE FROM queue_entries WHERE seq = ?`,
        entry.seq,
      );

      this.pendingCount = Math.max(0, this.pendingCount - 1);
    }
  }

  /**
   * Acknowledge a pulled batch by marking its rows sequenced with their
   * leaf indices, `firstLeafIndex + i` in seq order. Entries are retained
   * (not deleted) to serve as sequencing result cache for resolveContent.
   *
   * The ack names its batch: the rows of `logId` in `seqLo`..`seqHi` still
   * pending under the pull's lease (`visible_after = leaseExpiry`). Unless
   * there are exactly `limit` of them, nothing is marked and `acked` is 0.
   * That refuses an ack whose batch was re-pulled after its lease expired,
   * dead-lettered, or already sequenced, instead of shifting it onto rows
   * that were never committed (FOR-655). An ack after the lease expired is
   * still accepted if nothing re-pulled the rows: the commit is real.
   *
   * massifHeight is the one-based height ranger commits massifs at; a massif
   * holds 2^(h-1) leaves (leafCountForMassifHeight). It only sizes the
   * cleanup that runs on each ack (see {@link retainedEntryCount}). Readers
   * derive the massif from leaf_index; none is stored. Leaf indices are
   * uint64 `bigint`; the ack handler has already bounded the batch to
   * MAX_MASSIF_INDEX and 2^64-1.
   *
   * See: arbor/docs/arc-cloudflare-do-ingress.md section 3.12
   */
  async ackFirst(ack: AckRequest): Promise<{ acked: number }> {
    this.ensureSchema();
    const { logId, seqLo, seqHi, leaseExpiry, limit, firstLeafIndex } = ack;

    // Before any write: throws on a bad height, so nothing is marked
    // sequenced with the retention cleanup skipped.
    const retainCount = retainedEntryCount(ack.massifHeight);

    if (limit <= 0) {
      return { acked: 0 };
    }

    const toUpdate = this.ctx.storage.sql
      .exec<{ seq: number }>(
        `SELECT seq FROM queue_entries
         WHERE log_id = ? AND seq >= ? AND seq <= ?
           AND leaf_index IS NULL AND visible_after = ?
         ORDER BY seq ASC`,
        logId,
        seqLo,
        seqHi,
        leaseExpiry,
      )
      .toArray();

    if (toUpdate.length !== limit) {
      return { acked: 0 };
    }

    // One transaction for the updates and the retention cleanup: a throw
    // part way (e.g. a leaf past 2^64-1 from a caller that skipped the
    // handler's bound) must leave every entry pending, not half acked.
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.markSequenced(toUpdate, firstLeafIndex, now);
      this.dropBeyondRetention(logId, BigInt(retainCount));
    });

    const acked = toUpdate.length;
    this.pendingCount = Math.max(0, this.pendingCount - acked);
    return { acked };
  }

  /** Set consecutive be8 leaf indices from `firstLeafIndex` on `rows`. */
  private markSequenced(
    rows: { seq: number }[],
    firstLeafIndex: bigint,
    now: number,
  ): void {
    for (let i = 0; i < rows.length; i++) {
      const leafIndex = firstLeafIndex + BigInt(i);

      this.ctx.storage.sql.exec(
        `UPDATE queue_entries
         SET leaf_index = ?, visible_after = NULL, acked_at = ?
         WHERE seq = ?`,
        encodeUint64Be8(leafIndex),
        now,
        rows[i].seq,
      );
    }
  }

  /**
   * Retention: keep `retain` entries behind the log's newest leaf. The
   * threshold is computed in bigint: SQL arithmetic on be8 BLOBs is not
   * numeric, and the comparison parameter must be be8 too.
   */
  private dropBeyondRetention(logId: ArrayBuffer, retain: bigint): void {
    const maxRow = this.ctx.storage.sql
      .exec<{ max_leaf: ArrayBuffer | null }>(
        `SELECT MAX(leaf_index) AS max_leaf FROM queue_entries
         WHERE log_id = ? AND leaf_index IS NOT NULL`,
        logId,
      )
      .toArray();
    const maxLeaf = maxRow[0]?.max_leaf;
    if (maxLeaf != null && decodeUint64Be8(maxLeaf) > retain) {
      this.ctx.storage.sql.exec(
        `DELETE FROM queue_entries
         WHERE log_id = ? AND leaf_index IS NOT NULL AND leaf_index < ?`,
        logId,
        encodeUint64Be8(decodeUint64Be8(maxLeaf) - retain),
      );
    }
  }

  /**
   * Resolve a log's content hash to its sequencing result.
   *
   * Returns the leaf_index if the entry has been sequenced in `logId`, or
   * null if still pending or unknown there. One queue shard serves several
   * logs and one statement may be registered in more than one of them, so
   * the lookup is per log. Callers derive the massif from the leaf index
   * with `massifIndexFromLeafIndex` (@forestrie/merklelog).
   *
   * See: arbor/docs/arc-cloudflare-do-ingress.md section 3.12.5
   */
  async resolveContent(
    logId: ArrayBuffer,
    contentHash: ArrayBuffer,
  ): Promise<{ leafIndex: bigint } | null> {
    this.ensureSchema();

    const result = this.ctx.storage.sql
      .exec<{ leaf_index: ArrayBuffer }>(
        `SELECT leaf_index
         FROM queue_entries
         WHERE log_id = ? AND content_hash = ? AND leaf_index IS NOT NULL`,
        logId,
        contentHash,
      )
      .toArray();

    if (result.length === 0) {
      return null;
    }

    return { leafIndex: decodeUint64Be8(result[0].leaf_index) };
  }

  /**
   * Get recent entries for debugging/diagnostics.
   * Returns the most recent entries with their timestamps.
   */
  async recentEntries(limit: number = 100): Promise<
    Array<{
      seq: number;
      logId: string;
      contentHash: string;
      enqueuedAt: number;
      ackedAt: number | null;
      leafIndex: bigint | null;
    }>
  > {
    this.ensureSchema();

    const rows = this.ctx.storage.sql
      .exec<{
        seq: number;
        log_id: ArrayBuffer;
        content_hash: ArrayBuffer;
        enqueued_at: number;
        acked_at: number | null;
        leaf_index: ArrayBuffer | null;
      }>(
        `SELECT seq, log_id, content_hash, enqueued_at, acked_at, leaf_index
         FROM queue_entries
         ORDER BY seq DESC
         LIMIT ?`,
        limit,
      )
      .toArray();

    return rows.map((r) => ({
      seq: r.seq,
      logId: this.bufferToHex(r.log_id),
      contentHash: this.bufferToHex(r.content_hash),
      enqueuedAt: r.enqueued_at,
      ackedAt: r.acked_at,
      leafIndex: r.leaf_index === null ? null : decodeUint64Be8(r.leaf_index),
    }));
  }

  private bufferToHex(buf: ArrayBuffer): string {
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * Get the current pending count.
   * Used by shard discovery endpoint to report per-shard depth.
   */
  async getPendingCount(): Promise<number> {
    this.ensureSchema();
    return this.pendingCount;
  }

  /**
   * Get queue statistics.
   */
  async stats(): Promise<QueueStats> {
    this.ensureSchema();

    // Count dead letters
    const dlResult = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM dead_letters")
      .toArray();
    const deadLetters = dlResult[0]?.cnt ?? 0;

    // Get oldest pending entry age (only entries not yet sequenced)
    const now = Date.now();
    const oldestResult = this.ctx.storage.sql
      .exec<{
        oldest: number | null;
      }>(
        "SELECT MIN(enqueued_at) as oldest FROM queue_entries WHERE leaf_index IS NULL",
      )
      .toArray();
    const oldestEnqueuedAt = oldestResult[0]?.oldest;
    const oldestEntryAgeMs =
      oldestEnqueuedAt !== null ? now - oldestEnqueuedAt : null;

    // Expire stale pollers and count active ones
    const cutoff = now - POLLER_TIMEOUT_MS;
    for (const [id, state] of this.pollers) {
      if (state.lastSeen < cutoff) {
        this.pollers.delete(id);
      }
    }
    const activePollers = this.pollers.size;

    return {
      pending: this.pendingCount,
      deadLetters,
      oldestEntryAgeMs,
      activePollers,
      pollerLimitReached: activePollers >= MAX_POLLERS,
    };
  }

  /**
   * Dev/ops: wipe durable SQLite + KV and re-run schema init (empty queue).
   * The HTTP worker must only call this after checking NODE_ENV and reset token.
   */
  async devResetStorage(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.initialized = false;
    this.nextSeq = 1;
    this.pendingCount = 0;
    this.pollers.clear();
    this.ensureSchema();
  }

  /**
   * Handle HTTP requests to the DO.
   * This will be used for ranger pull/ack endpoints in Phase 4.
   */
  async fetch(request: Request): Promise<Response> {
    // Stub: return 501 Not Implemented
    // TODO: Implement HTTP handlers in Phase 4
    return new Response("Not Implemented", { status: 501 });
  }
}
