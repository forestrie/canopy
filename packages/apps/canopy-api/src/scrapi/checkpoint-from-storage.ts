/**
 * Subplan 08 step 8.5b: Signed checkpoint from R2 (or object storage root URL) using forestrie schema.
 * Path: v2/merklelog/checkpoints/{massifHeight}/{logId}/{massifIndex}.sth
 * Used for inclusion verification when chain config is absent or as fallback (prefer chain when both).
 */

import {
  COSE_LABEL_VDP,
  CborDecodeError,
  type DecodedCoseSign1,
  VDP_CONSISTENCY_PROOF_KEY,
  decodeCborDeterministic,
  readCoseSign1,
  readProtectedTreeSize2,
} from "@forestrie/encoding";
import { v2CheckpointObjectKey } from "@forestrie/merklelog";
import type { Hex } from "viem";
import type { CheckpointFromStorage } from "./checkpoint-from-storage-result.js";
import type {
  LogIdUuid,
  StorageCheckpointEnv,
  StorageCheckpointEnvR2,
  StorageCheckpointEnvUrl,
} from "./storage-checkpoint-env.js";

export type {
  CheckpointFromStorage,
  LogIdUuid,
  StorageCheckpointEnv,
  StorageCheckpointEnvR2,
  StorageCheckpointEnvUrl,
} from "./types.js";

function checkpointPath(
  logId: LogIdUuid,
  massifHeight: number,
  massifIndex: number,
): string {
  return v2CheckpointObjectKey(massifHeight, logId, massifIndex);
}

type DecodedCheckpointPayload = {
  proof: unknown[];
  /** Signed `tree-size-2` (protected header label -65933; ADR-0066 D1 as
   * amended). */
  signedTreeSize2: bigint;
};

/**
 * Decode checkpoint .sth (format v3, ADR-0046): a COSE Sign1 with a detached
 * (null) payload carrying its consistency proof under the verifiable-proofs
 * unprotected header (draft-bryce label 396, key `VDP_CONSISTENCY_PROOF_KEY`
 * = -2). Requires the object to decode, carry the proof, AND carry the
 * SIGNED tree-size-2 protected-header label (ADR-0066 D1 as amended, FOR-568)
 * — a checkpoint without it is not verifiable and is treated the same as
 * one with no proof at all (returns `null`).
 *
 * That equivalence holds only for an ABSENT signed tree-size-2. A PRESENT
 * protected header that breaks the map and label rules of ADR-0075 D2 is a
 * different condition — a sealer-side defect, not an ordinary unsealed
 * checkpoint — and {@link readProtectedTreeSize2} throws for it; this
 * function no longer catches that throw into the same `null` (review
 * finding O3: folding a D9 conformance failure into "no proof" made it
 * indistinguishable from the routine case and cost attribution).
 */
function decodeCheckpointPayload(
  bytes: Uint8Array,
): DecodedCheckpointPayload | null {
  // Bytes that are not deterministic CBOR throw; CBOR that is not a
  // COSE_Sign1 is treated as a checkpoint with no proof.
  let sign1: DecodedCoseSign1;
  try {
    sign1 = readCoseSign1(bytes);
  } catch (err) {
    if (err instanceof CborDecodeError) throw err;
    return null;
  }
  const vdp = sign1.unprotected.get(COSE_LABEL_VDP);
  if (!(vdp instanceof Map)) {
    return null;
  }
  const proofEntry = vdp.get(VDP_CONSISTENCY_PROOF_KEY);
  // -2 carries `consistency-proofs = [ + consistency-proof ]` (ADR-0066 D2:
  // a checkpoint may relay several sealed steps under one signature), and,
  // on checkpoints sealed before that array form, the single proof bstr on
  // its own. The last relayed proof is the one whose size the signature
  // covers, so it is the one reported here.
  const proofBstr = Array.isArray(proofEntry)
    ? proofEntry[proofEntry.length - 1]
    : proofEntry;
  if (!(proofBstr instanceof Uint8Array)) {
    return null;
  }
  const proof = decodeCborDeterministic(proofBstr) as unknown;
  if (!Array.isArray(proof) || proof.length < 2) {
    return null;
  }
  const signedTreeSize2 = readProtectedTreeSize2(sign1.protectedBstr);
  if (signedTreeSize2 === null) {
    return null;
  }
  return { proof, signedTreeSize2 };
}

/**
 * Get signed checkpoint for a log at a given massif index from R2.
 */
async function getCheckpointFromR2(
  logId: LogIdUuid,
  massifIndex: number,
  env: StorageCheckpointEnvR2,
): Promise<CheckpointFromStorage | null> {
  const path = checkpointPath(logId, env.massifHeight, massifIndex);
  const obj = await env.r2Mmrs.get(path);
  if (!obj) return null;
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const state = decodeCheckpointPayload(bytes);
  if (state === null) return null;
  // Minimal success: we read and decoded the checkpoint. MMR root extraction can be added when state schema is fixed.
  return { signedTreeSize2: state.signedTreeSize2 };
}

/**
 * Get signed checkpoint for a log at a given massif index from object storage root URL.
 */
async function getCheckpointFromUrl(
  logId: LogIdUuid,
  massifIndex: number,
  env: StorageCheckpointEnvUrl,
): Promise<CheckpointFromStorage | null> {
  const path = checkpointPath(logId, env.massifHeight, massifIndex);
  const base = env.objectStorageRootUrl.replace(/\/$/, "");
  const url = `${base}/${path}`;
  // The fetch/network failure is caught here and folded into `null` — a
  // storage-reachability problem, not a decode outcome. `decodeCheckpointPayload`
  // is called OUTSIDE this try so a D9 protected-header conformance failure
  // (review finding O3) propagates as a throw instead of joining the same
  // `null` a network error produces.
  let bytes: Uint8Array;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
  const state = decodeCheckpointPayload(bytes);
  if (state === null) return null;
  return { signedTreeSize2: state.signedTreeSize2 };
}

/**
 * Get signed checkpoint for ownerLogId at the given massif index from storage (R2 or URL).
 * Returns a value when the .sth object exists and decodes; MMR root may be added when schema is defined.
 */
export async function getCheckpointFromStorage(
  logId: LogIdUuid,
  massifIndex: number,
  env: StorageCheckpointEnv,
): Promise<CheckpointFromStorage | null> {
  if ("r2Mmrs" in env) {
    return getCheckpointFromR2(logId, massifIndex, env);
  }
  return getCheckpointFromUrl(logId, massifIndex, env);
}
