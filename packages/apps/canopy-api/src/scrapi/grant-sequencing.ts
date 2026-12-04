/**
 * Grant-sequencing (Plan 0004 subplan 03): enqueue grant inner hash to the same DO as register-signed-statement.
 * No server-side polling: caller returns 303 to status URL; client polls query-registration-status (same endpoint).
 */

import type { SequencingQueueStub } from "@canopy/forestrie-ingress-types";
import { getQueueForLog } from "../sequeue/logshard.js";
import { bytesToUuid } from "../grant/uuid-bytes.js";
import { grantCommitmentHashToHex } from "../grant/grant-commitment.js";
import type {
  GrantSequencingEnv,
  GrantSequencingResult,
} from "./grant-sequencing-env.js";

export type { GrantSequencingEnv, GrantSequencingResult } from "./types.js";

function contentHashBuffer(inner: Uint8Array): ArrayBuffer {
  return inner.buffer.slice(
    inner.byteOffset,
    inner.byteOffset + inner.byteLength,
  ) as ArrayBuffer;
}

/**
 * Enqueue(ownerLogId, inner) once: the queue holds one entry per (log,
 * entry-digest), pending or sequenced, so a grant registered again gets
 * the first registration's status URL and nothing is enqueued. Returns the
 * status URL path and inner hex for the caller to return 303 and store
 * the grant.
 */
export async function enqueueGrantForSequencing(
  ownerLogIdBytes: Uint8Array,
  inner: Uint8Array,
  env: GrantSequencingEnv,
  /** Canonical UUID for bootstrap log id (first path segment under `/logs/`). */
  bootstrapCanonicalLogId: string,
): Promise<GrantSequencingResult> {
  const ownerLogIdUuid = bytesToUuid(ownerLogIdBytes);
  const innerHex = grantCommitmentHashToHex(inner);
  const queue = getQueueForLog(env, ownerLogIdUuid);
  const statusUrlPath = `/logs/${bootstrapCanonicalLogId}/${ownerLogIdUuid}/entries/${innerHex}`;

  const contentHash = contentHashBuffer(inner);

  const logId16 = new Uint8Array(16);
  const src =
    ownerLogIdBytes.length >= 16 ? ownerLogIdBytes.slice(-16) : ownerLogIdBytes;
  logId16.set(src, 16 - src.length);
  const { duplicate } = await queue.enqueue(
    logId16.buffer,
    contentHash,
    undefined,
  );

  return {
    statusUrlPath,
    innerHex,
    ownerLogIdUuid,
    duplicate,
  };
}
