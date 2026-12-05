/**
 * Statement registration — **`POST /register/{bootstrap-logid}/entries`**.
 *
 * Unlike {@link registerGrant}, this path never *opens* a log; it only appends **statements**
 * to an existing target log **`T = grant.logId`** using an already-supplied grant. That grant
 * is a **single, self-authenticating credential**: it carries its own SCITT receipt, so
 * {@link grantAuthorize} authorizes it by inclusion alone — no parent evidence is ever needed
 * here (contrast register-grant's creation paths). See
 * [grants.md §7 Register-signed-statement](https://github.com/forestrie/canopy/blob/main/docs/grants.md#7-register-signed-statement-verification-summary)
 * and the credential/evidence model in
 * [grants.md §10](https://github.com/forestrie/canopy/blob/main/docs/grants.md#10-authorization-and-evidence-model).
 *
 * **Flow:** The client sends the signed statement (COSE Sign1 body) and
 * **`Authorization: Forestrie-Grant`** holding a **transparent statement** (embedded grant,
 * idtimestamp, receipt). The handler first refuses unless **`T`** is anchored on chain
 * ({@link refuseUnlessAnchored}: 409 while pending, 409 when conflicted), then resolves and
 * authorizes the grant via receipt inclusion
 * ({@link grantAuthorize}), checks that it **allows statement registration** on **`T`**, resolves
 * the **signer source** (ADR-0071 §4: `grantData`, or — when the statement carries a session-key
 * endorsement at protected `kcwt` — the session key that endorsement binds, verified under the
 * `grantData` root; see {@link resolveEndorsedStatementSigner}), checks **`kid`** against that
 * binding, verifies the **statement** COSE Sign1 (ES256 for **64-byte x‖y** `grantData` or the
 * endorsed session key, KS256 for **20-byte address** `grantData`), enqueues on **`T`**'s shard,
 * and returns **303** to the entry status URL.
 *
 * **The statement** is read once, as protocol ADR-0072 D2's strict envelope: tag 18 or none,
 * the protected header as valid CBOR in the signer's own encoding, the unprotected header never
 * decoded, and an entry whose own alg is -65800 refused (D4). Every check below runs on the
 * COSE_Sign1 inside the tag. The **entry-digest** (D2's data-hash, one for both forms) is the
 * content hash enqueued and the status id in `Location`; the queue holds one entry per
 * (log, entry-digest), so a resubmission in any wrapping gets the first `Location` back.
 *
 * **Note:** The grant itself is NOT verified against `grantData` because delegated grants are
 * signed by the authority key (of `ownerLogId`), not the key embedded in `grantData`. The grant's
 * authenticity is established via receipt inclusion in {@link grantAuthorize}.
 *
 * **`O` and `T`:** `ownerLogId` is **`O`**, `logId` is **`T`**. Receipts witness inclusion of this
 * **grant leaf** in the transparency log that **sequenced** the grant — **`O`**. Statements are
 * sequenced on **`T`** (this handler) while {@link registerGrant} enqueues grant leaves on **`O`**.
 * **GF_DATA_LOG** statement grants require **`O ≠ T`** (see in-body check). The **first** statement
 * on an empty **`T`** is allowed once auth succeeds; **`T`** need not already contain entries. See
 * [grants.md §2 logId vs ownerLogId](https://github.com/forestrie/canopy/blob/main/docs/grants.md#2-logid-vs-ownerlogid-authorized-vs-owning).
 */

import {
  QueueFullError,
  type SequencingQueueStub,
} from "@canopy/forestrie-ingress-types";
import { getQueueForLog } from "../sequeue/logshard.js";
import { getContentSize, parseCborBody } from "../cbor-api/cbor-request.js";
import { seeOtherResponse } from "../cbor-api/cbor-response.js";

import { grantDataToBytes } from "../grant/grant-data.js";
import type { ParsedKs256RootKey } from "../grant/parsed-ks256-root-key.js";
import { verifyKs256Statement, COSE_ALG_KS256 } from "../grant/ks256-verify.js";
import { Erc1271UnavailableError } from "@forestrie/chain-rpc";
import {
  GrantAuthErrors,
  signerMatchesGrant,
  signerMatchesStatementRegistrationGrant,
} from "./grant-auth";
import {
  ReceiptRefusal,
  dataHashInput,
  protectedByteStringContent,
  protectedHeaderItem,
  readStatementEnvelope,
  verifyEntrySignature,
  type StatementEnvelope,
} from "@forestrie/receipt-verify";
import { resolveEndorsedStatementSigner } from "./endorsed-signer.js";
import { importEs256PublicKeyFromGrantDataXy64 } from "./custodian-grant.js";
import { isDataLogStatementGrantFlags } from "../grant/grant-flags.js";
import {
  isStatementRegistrationGrant,
  statementSignerBindingBytes,
} from "../grant/statement-signer-binding.js";
import { bytesToUuid, uuidToBytes } from "../grant/uuid-bytes.js";
import {
  getGrantFromRequest,
  grantAuthorize,
  type AuthGrantAuthorizeEnv,
} from "./auth-grant.js";
import { isCanopyApiPoolTestMode } from "../env/runtime-mode.js";
import type { ReceiptAuthorityResolver } from "../env/receipt-authority-resolver.js";
import type { LogAuthorityReader } from "../env/log-authority-reader.js";
import { refuseUnlessAnchored } from "./log-admission.js";
import { ClientErrors, ServerErrors } from "../cbor-api/problem-details.js";
import { getMaxStatementSize } from "./transparency-configuration";
import { getParsedGenesis } from "../forest/genesis-cache.js";
import {
  rpcUrlsForEnvChainId,
  type SupportedChainsEnv,
} from "../env/supported-chains-for-env.js";

/**
 * Key of the signed statement in the `application/cbor` registration
 * wrapper, a CBOR map `{ "signedStatement": bstr }`.
 */
const SIGNED_STATEMENT_KEY = "signedStatement";

/**
 * Statement Registration Response
 */
export interface RegisterStatementResponse {
  /** Operation ID for tracking the registration */
  operationId: string;
  /** Status of the registration */
  status: "accepted" | "pending";
}

/**
 * Registers one signed statement; **`grant.logId`** is always the target log **`T`**.
 *
 * @param logAuthority univocity's log authority; `T` must be anchored before
 *   anything else is checked ({@link refuseUnlessAnchored}).
 * @see File-level comment for full flow, **`O` vs `T`**, and caveats.
 */
export async function registerSignedStatement(
  request: Request,
  sequencingQueue: DurableObjectNamespace,
  shardCountStr: string,
  enqueueExtras: Parameters<SequencingQueueStub["enqueue"]>[2] | undefined,
  resolveReceiptAuthority: ReceiptAuthorityResolver | undefined,
  nodeEnv: string | undefined,
  bootstrapLogIdSegment: string,
  r2Grants: R2Bucket,
  supportedChainsEnv: SupportedChainsEnv,
  logAuthority?: LogAuthorityReader,
): Promise<Response> {
  try {
    const nenv = nodeEnv ?? "production";
    if (!sequencingQueue && !isCanopyApiPoolTestMode({ NODE_ENV: nenv })) {
      return ServerErrors.serviceUnavailable(
        "Statement registration requires sequencing and inclusion verification (SEQUENCING_QUEUE).",
      );
    }

    const grantResult = await getGrantFromRequest(request);
    if (grantResult instanceof Response) return grantResult;

    const genesisLookup = await getParsedGenesis(bootstrapLogIdSegment, {
      R2_GRANTS: r2Grants,
    });
    if ("kind" in genesisLookup && genesisLookup.kind === "bad_segment") {
      return ClientErrors.badRequest("Invalid bootstrap log-id in path");
    }
    if ("kind" in genesisLookup && genesisLookup.kind === "not_found") {
      return ClientErrors.notFound(
        "Not Found",
        "Forest genesis not found; provision POST /api/forest/{log-id}/genesis first.",
      );
    }
    if ("kind" in genesisLookup && genesisLookup.kind === "corrupt") {
      return ServerErrors.internal("Stored genesis for this forest is invalid");
    }
    const bootstrapUrlUuid = bytesToUuid(genesisLookup.wire);
    const ks256ChainId = genesisLookup.chainBinding?.chainId;

    const authEnv: AuthGrantAuthorizeEnv = {
      enforceInclusion: Boolean(sequencingQueue),
      resolveReceiptAuthority,
      ks256ChainId,
    };

    const { grant } = grantResult;

    let statementTargetLogUuid: string;
    try {
      statementTargetLogUuid = bytesToUuid(grant.logId);
    } catch {
      return ClientErrors.badRequest("Invalid logId in grant");
    }

    // --- Admission: T must be anchored (protocol ADR-0070) ---
    // Refused before any verification work: a statement under a pending log
    // is retried after anchoring, and one under a conflicted log never lands.
    const refusal = await refuseUnlessAnchored(grant.logId, logAuthority, nenv);
    if (refusal) return refusal;

    // --- Grant authorization — receipt-based inclusion only (no bootstrap path) ---
    // Same primitive as register-grant's "initialized log" branch: proves the Forestrie-Grant is
    // already sequenced into a transparency log so its one receipt (unprotected header 394)
    // verifies. The receipt travels in the artifact; the server builds or fetches nothing.
    const authError = await grantAuthorize(grantResult, authEnv);
    if (authError) return authError;

    // --- Request and body validation ---
    // Enforce max statement size; accept application/cose (raw COSE Sign1) or application/cbor
    // (wrapper with signedStatement). Reject unsupported media type.
    const maxSize = getMaxStatementSize();
    const size = getContentSize(request);
    if (typeof size === "number" && size > maxSize) {
      return ClientErrors.payloadTooLarge(size, maxSize);
    }

    let statementData: Uint8Array;
    const contentType = request.headers.get("content-type") || "";

    if (contentType.includes("cose")) {
      const buffer = await request.arrayBuffer();
      statementData = new Uint8Array(buffer);
    } else if (contentType.includes("cbor")) {
      // The wrapper carries the statement; the statement is what is hashed.
      let body: unknown;
      try {
        body = await parseCborBody<unknown>(request);
      } catch (error) {
        return ClientErrors.invalidStatement(
          `Failed to parse CBOR body: ${error instanceof Error ? error.message : "Unknown error"}`,
        );
      }
      const inner =
        body instanceof Map ? body.get(SIGNED_STATEMENT_KEY) : undefined;
      if (!(inner instanceof Uint8Array)) {
        return ClientErrors.invalidStatement(
          `CBOR body must be a map with a "${SIGNED_STATEMENT_KEY}" byte string.`,
        );
      }
      statementData = inner;
    } else {
      return ClientErrors.unsupportedMediaType(contentType);
    }

    // --- Statement structure and signer binding ---
    // grantData (committed in the grant) is the issuer's attestation of who may sign entries;
    // the statement COSE `kid` must match it. See grants.md §4:
    //   https://github.com/forestrie/canopy/blob/main/docs/grants.md#4-signer-commitments-vs-actual-grant-envelope-signer
    if (!isStatementRegistrationGrant(grant)) {
      return ClientErrors.forbidden(
        "Grant must authorize statement registration (data-log flags + extend, or auth-log bootstrap with create|extend).",
      );
    }

    if (
      isDataLogStatementGrantFlags(grant.grant) &&
      logIdBytesEqual(grant.ownerLogId as Uint8Array, grant.logId as Uint8Array)
    ) {
      return ClientErrors.forbidden(
        "Data-log statement-registration grant must use a distinct ownerLogId (governing AUTH log); ownerLogId must not equal logId.",
      );
    }

    // Spec §5.0: the strict D2 envelope is read first, so tag 18 or none is
    // admitted and every other shape keeps its stable reason.
    let envelope: StatementEnvelope;
    let statementSigner: Uint8Array | null;
    try {
      envelope = readStatementEnvelope(statementData);
      const kidItem = protectedHeaderItem(envelope, 4);
      statementSigner =
        kidItem === null ? null : protectedByteStringContent(kidItem);
    } catch (err) {
      if (!(err instanceof ReceiptRefusal)) throw err;
      return GrantAuthErrors.statementRefused(err.reason, err.message);
    }
    const grantSignerBinding = statementSignerBindingBytes(grant);
    if (grantSignerBinding.length === 0) {
      return ClientErrors.forbidden(
        "Grant grantData must carry the statement signer binding (non-empty).",
      );
    }

    // --- Signer source (ADR-0071 §4): exactly one of grantData / endorsed session key ---
    // A session-key endorsement at protected kcwt moves BOTH the kid
    // binding and the verify key to the endorsed session key, after the
    // endorsement verifies under the grantData root (UV per the grant flag,
    // window vs canopy's clock). Present-but-invalid is a 403 here; nothing
    // below is reached, so there is no fallback to grantData.
    const signerSource = await resolveEndorsedStatementSigner(
      statementData,
      grant,
      { nowMs: Date.now() },
    );
    if (signerSource.kind === "rejected") return signerSource.response;

    if (signerSource.kind === "endorsed") {
      const sessionX = signerSource.sessionPublicKeyXY.subarray(0, 32);
      // The custodian 16-byte branch is not consulted under an endorsement.
      if (!signerMatchesGrant(statementSigner, sessionX)) {
        logSignerMismatch(statementSigner, sessionX);
        return GrantAuthErrors.signerMismatch();
      }
      // The unprotected header is not decoded (spec §5.5): D2 admitted it.
      const statementSigOk = await verifyEntrySignature(
        statementData,
        signerSource.sessionKey,
      );
      if (!statementSigOk) {
        return ClientErrors.invalidStatement(
          "Statement COSE signature verification failed under the endorsed session key.",
        );
      }
    } else if (
      !signerMatchesStatementRegistrationGrant(statementSigner, grant)
    ) {
      logSignerMismatch(statementSigner, grantSignerBinding);
      return GrantAuthErrors.signerMismatch();
    }

    // Statement signature verification under grantData: ES256 (64-byte x‖y)
    // or KS256 (20-byte address). Skipped when the endorsed session key
    // already verified the statement above.
    const grantDataBytes = grantDataToBytes(grant.grantData);
    if (signerSource.kind === "endorsed") {
      // verified above
    } else if (grantDataBytes.length === 64) {
      let statementVerifyKey: CryptoKey;
      try {
        statementVerifyKey =
          await importEs256PublicKeyFromGrantDataXy64(grantDataBytes);
      } catch {
        return ClientErrors.forbidden(
          "Grant grantData is not valid ES256 x||y for statement signature verification.",
        );
      }
      // The unprotected header is not decoded (spec §5.5): D2 admitted it.
      const statementSigOk = await verifyEntrySignature(
        statementData,
        statementVerifyKey,
      );
      if (!statementSigOk) {
        return ClientErrors.invalidStatement(
          "Statement COSE signature verification failed.",
        );
      }
    } else if (grantDataBytes.length === 20) {
      const ks256Root: ParsedKs256RootKey = {
        kind: "KS256",
        alg: COSE_ALG_KS256,
        address: grantDataBytes,
      };
      const ks256RpcUrls = ks256ChainId
        ? (rpcUrlsForEnvChainId(supportedChainsEnv, ks256ChainId) ?? undefined)
        : undefined;
      let statementSigOk: boolean;
      try {
        statementSigOk = await verifyKs256Statement(statementData, ks256Root, {
          rpcUrls: ks256RpcUrls,
          logFailures: true,
          logPrefix: "register-statement-ks256",
          throwOnUnavailable: true,
        });
      } catch (error) {
        // RPC outage is an availability outcome, not a verification verdict
        // — clients must see a retryable 503, not invalid-statement
        // (plan-2607-09 R1).
        if (error instanceof Erc1271UnavailableError) {
          return ServerErrors.serviceUnavailable(
            "Statement signature verification unavailable: ERC-1271 RPC failed.",
          );
        }
        throw error;
      }
      if (!statementSigOk) {
        return ClientErrors.invalidStatement(
          "Statement COSE signature verification failed.",
        );
      }
    } else {
      return ClientErrors.forbidden(
        "Grant grantData must be 64 bytes (ES256 x||y) or 20 bytes (KS256 address) for statement signature verification.",
      );
    }

    if (!sequencingQueue) {
      return ServerErrors.serviceUnavailable(
        "Statement sequencing not configured (SEQUENCING_QUEUE required)",
      );
    }

    // --- Enqueue for sequencing ---
    // Shard by target T = grant.logId (contrast: register-grant shards by owner O). The
    // entry-digest is the content hash and the status id: tagged or not, any unprotected header,
    // either content type, one statement is one entry. The queue answers a (T, entry-digest) it
    // already holds as a duplicate and enqueues nothing, and the Location is the same. Response
    // is 303 See Other to the entry status URL; client polls until sequenced.
    const entryDigest = await entryDigestOf(envelope);
    const contentHash = bytesToHex(entryDigest);
    const queue = getQueueForLog(
      { sequencingQueue, shardCountStr },
      statementTargetLogUuid,
    );
    const { duplicate } = await queue.enqueue(
      uuidToBytes(statementTargetLogUuid).buffer as ArrayBuffer,
      entryDigest.buffer as ArrayBuffer,
      enqueueExtras,
    );

    const requestUrl = new URL(request.url);
    const location = `${requestUrl.origin}/logs/${bootstrapUrlUuid}/${statementTargetLogUuid}/entries/${contentHash}`;

    console.log(
      duplicate
        ? "Statement already registered in this log"
        : "Statement registration accepted",
      { logId: statementTargetLogUuid, contentHash },
    );
    return seeOtherResponse(location, 5);
  } catch (error) {
    // Queue backpressure: return 503 with Retry-After so clients can back off (DO best practice).
    if (error instanceof QueueFullError) {
      console.warn("Queue full, returning 503:", {
        pendingCount: error.pendingCount,
        maxPending: error.maxPending,
        retryAfter: error.retryAfterSeconds,
      });
      return ServerErrors.serviceUnavailableWithRetry(
        `Queue capacity exceeded (${error.pendingCount}/${error.maxPending} pending)`,
        error.retryAfterSeconds,
      );
    }

    console.error("Error registering statement:", error);
    return ServerErrors.internal(
      error instanceof Error ? error.message : "Failed to register statement",
    );
  }
}

function logIdBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Log signer mismatch (grant auth). */
function logSignerMismatch(
  statementSigner: Uint8Array | null,
  grantSigner: Uint8Array,
): void {
  console.warn("[grant-auth] signer_mismatch", {
    statementKidLen: statementSigner?.length ?? 0,
    grantSignerLen: grantSigner.length,
  });
}

/** The statement's entry-digest: SHA-256 of D2's data-hash input. */
async function entryDigestOf(envelope: StatementEnvelope): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      dataHashInput(envelope) as BufferSource,
    ),
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
