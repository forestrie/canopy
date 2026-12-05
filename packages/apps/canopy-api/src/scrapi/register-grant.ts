/**
 * Grant registration (`POST /register/{bootstrap-logid}/grants`). Admits a *new* grant into
 * the transparency system by enqueuing it for sequencing; canopy keeps no server-side grant
 * storage. See
 * [grants.md §10 Authorization and evidence model](https://github.com/forestrie/canopy/blob/main/docs/grants.md#10-authorization-and-evidence-model).
 *
 * ## Logs (T vs O) and hierarchy
 *
 * - **Target log `T`** — `grant.logId`: the log the grant applies to (the child log when issuing
 *   a child grant, or the root when bootstrapping).
 * - **Owner / authority log `O`** — `grant.ownerLogId`: the parent authority log that sequences
 *   grants for this operation. The sequencing queue shard is keyed by **`O`** (last 16 bytes),
 *   not `T`. For a root bootstrap grant, `O === T`; for a child-first grant, `O` is the parent
 *   auth log and `T` is the new child log. See
 *   [grants.md §2 logId vs ownerLogId](https://github.com/forestrie/canopy/blob/main/docs/grants.md#2-logid-vs-ownerlogid-authorized-vs-owning).
 *
 * ## Admission: the owner log is anchored
 *
 * Every path first refuses unless univocity reports **`O`** anchored on chain
 * ({@link refuseUnlessAnchored}; protocol ADR-0070): 409 `authority-pending`
 * while it is pending, 409 `authority-conflict` once conflicted, before payment
 * or univocity's claim.
 *
 * ## Two paths: creation vs steady-state
 *
 * - **Creation grant** (target `T` has no MMRS state yet): the grant is the credential being
 *   sealed for the first time, so it has no inclusion receipt. Validation is **delegated to the
 *   univocity owned grant store** ({@link CreationGrantValidator}): univocity verifies the COSE
 *   envelope against the owner `O`'s authority key, chains `O` to the on-chain bootstrap anchor,
 *   and atomically enforces global `logId → R` uniqueness. There is **no local fallback** — if no
 *   validator is configured, a creation grant returns `503`. The per-shape local crypto that this
 *   replaced now lives only in univocity (arbor `grant_test.go`).
 * - **Steady-state grant** (target `T` already has MMRS state): the grant must carry a valid
 *   inclusion receipt, checked by {@link grantAuthorize} — the same self-authenticating bar
 *   **register-signed-statement** uses for statement append.
 * - **Derived endorsement** (`GF_DERIVED|GF_EXTEND`, no `GF_CREATE`): target `R'` may have no
 *   MMRS; the leaf appends on warm owner `O` (`ownerLogId`). Verify envelope against `K(O)`
 *   (bootstrap anchor for v1 endorser root) and enqueue on `O`'s shard.
 */

import {
  hasCreateAndExtend,
  isDerivedEndorsementGrant,
} from "../grant/grant-flags.js";
import type { Grant, GrantResult } from "../grant/types.js";
import { grantDataToBytes } from "../grant/grant-data.js";
import { bytesToUuid } from "../grant/uuid-bytes.js";
import { bytesEqual } from "../cbor-api/cbor-map-utils.js";
import {
  childRootForwardFromGrantData,
  forwardChainBindingFromGenesis,
} from "../forest/child-root-forward.js";
import {
  forwardCoordinatorRegistration,
  isCoordinatorForwardConfigured,
  type CoordinatorForwardEnv,
} from "../forest/forward-coordinator-registration.js";
import {
  getGrantFromRequest,
  getParentGrantFromRequest,
  grantAuthorize,
} from "./auth-grant.js";
import {
  enforceRegisterGrantPayment,
  parseRegisterGrantAdmission,
  type RegisterGrantPaymentEnv,
} from "./register-grant-payment.js";
import { QueueFullError } from "@canopy/forestrie-ingress-types";
import { seeOtherResponse } from "../cbor-api/cbor-response.js";
import {
  enqueueGrantForSequencing,
  type GrantSequencingEnv,
} from "./grant-sequencing.js";
import { ClientErrors, ServerErrors } from "../cbor-api/problem-details.js";
import { isLogInitializedMmrs } from "./log-initialized-mmrs.js";
import type { LogShardEnv } from "../sequeue/logshard.js";
import type { ReceiptAuthorityResolver } from "../env/receipt-authority-resolver.js";
import {
  getParsedGenesis,
  type ParsedForestGenesis,
} from "../forest/genesis-cache.js";
import type { CreationGrantValidator } from "./univocity-grant-client.js";
import type { LogAuthorityReader } from "../env/log-authority-reader.js";
import {
  authorityConflictResponse,
  PROBLEM_AUTHORITY_CONFLICT,
  refuseUnlessAnchored,
} from "./log-admission.js";
import { verifyDerivedEndorsementEnvelope } from "./verify-derived-endorsement-envelope.js";

export interface RegisterGrantEnv {
  /**
   * When set: enqueue grants for sequencing. With a queue and an initialized log,
   * {@link grantAuthorize} always runs (receipt + MMR inclusion). Same Durable
   * Object namespace as register-signed-statement.
   */
  queueEnv?: LogShardEnv;
  /**
   * Forest + log-state context: the bootstrap log id from the URL (the forest
   * root `R`), the genesis lookup bucket (R2_GRANTS), and the MMRS "log exists"
   * check (first massif tile in R2_MMRS).
   */
  bootstrapEnv: {
    bootstrapLogId: string;
    r2Grants: R2Bucket;
    r2Mmrs: R2Bucket;
    massifHeight: number;
  };
  /** Receipt authority resolver (trust root + delegation); required for receipt inclusion. */
  resolveReceiptAuthority?: ReceiptAuthorityResolver;
  /**
   * univocity's log authority. The owner log `O` a grant is sequenced into
   * must be anchored before anything else is done for the grant, on every
   * path ({@link refuseUnlessAnchored}). Required outside pool-test mode.
   */
  logAuthority?: LogAuthorityReader;
  /**
   * Creation-grant validation seam. Required to register a creation grant: when
   * absent, a creation grant returns `503`. The production implementation
   * forwards to the univocity owned grant store, which verifies the signature
   * chain against the owner's root key (anchored to the on-chain bootstrap key)
   * and enforces global `logId -> R` uniqueness. There is no local fallback.
   */
  creationGrantValidator?: CreationGrantValidator;
  /**
   * Delegation-coordinator forward config (ADR-0053 Part A). When present and
   * configured, a successfully sequenced **child** create-log grant auto-forwards
   * the child's public root (`grantData` = child owner key) to the coordinator so
   * `handlePutCertificate` accepts an advance delegation cert for it. Best-effort:
   * a forward failure never fails grant registration (the prepare path and the
   * sealer sweep are the safety nets).
   */
  coordinatorForward?: CoordinatorForwardEnv;
  /**
   * x402 payment gate for child-grant registration (plan-2608-09 W2). When
   * absent (pool-test mode / gate unwired) the gate is dark. When present, its
   * `REGISTER_GRANT_ADMISSION` still defaults to `open` — the gate only engages
   * under `paid`/`either` on a parent carrying `GF_CHILD_PAYMENT_REQUIRED`.
   */
  payment?: RegisterGrantPaymentEnv;
  /** Worker NODE_ENV; reserved for non-prod diagnostics. */
  nodeEnv?: string;
}

/**
 * Resolves `Authorization: Forestrie-Grant`, then chooses **creation** (delegated to univocity)
 * vs **steady-state** (receipt inclusion) authorization depending on MMRS initialization of the
 * target log. On success, enqueues the grant commitment on the **`ownerLogId`** queue shard.
 *
 * @see RegisterGrantEnv for the creation vs steady-state paths.
 */
export async function registerGrant(
  request: Request,
  env: RegisterGrantEnv,
): Promise<Response> {
  const authResult = await resolveAuth(request);
  if (authResult instanceof Response) return authResult;
  const { grantResult } = authResult;
  const grant = grantResult.grant;

  let targetLogUuid: string;
  try {
    targetLogUuid = bytesToUuid(grant.logId);
  } catch {
    return ClientErrors.badRequest("Invalid logId in grant");
  }

  if (!env.queueEnv) {
    return ServerErrors.serviceUnavailable(
      "Grant sequencing not configured (SEQUENCING_QUEUE required)",
    );
  }

  const genesisLookup = await getParsedGenesis(
    env.bootstrapEnv.bootstrapLogId,
    {
      R2_GRANTS: env.bootstrapEnv.r2Grants,
    },
  );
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
  const genesis = genesisLookup;
  const bootstrapUrlUuid = bytesToUuid(genesis.wire);
  const grantFlags = grant.grant as Uint8Array;

  let ownerLogUuid: string;
  try {
    ownerLogUuid = bytesToUuid(grant.ownerLogId);
  } catch {
    return ClientErrors.badRequest("Invalid ownerLogId in grant");
  }

  // Admission (devdocs ADR-0075 decision 8): the grant is sequenced into O,
  // so O must be anchored. Refused before payment and before univocity is
  // asked to claim anything, so a committed claim always has an anchored
  // owner and a retry after anchoring is charged once.
  const refusal = await refuseUnlessAnchored(
    grant.ownerLogId,
    env.logAuthority,
    env.nodeEnv,
  );
  if (refusal) return refusal;

  // Payment gate setup (plan-2608-09 W2). Dark by default: only under
  // REGISTER_GRANT_ADMISSION=paid|either do we read the parent-grant evidence
  // from the body and evaluate the gate, so the unset/open default is
  // byte-identical to the pre-plan behaviour (no body read, no new failure mode).
  const paymentEnv = env.payment;
  const admission = paymentEnv
    ? parseRegisterGrantAdmission(paymentEnv.REGISTER_GRANT_ADMISSION)
    : "open";
  if (admission === "invalid") {
    return ServerErrors.internal(
      "REGISTER_GRANT_ADMISSION must be one of open|paid|either.",
    );
  }
  let parentGrantEvidence: GrantResult | null = null;
  if (admission !== "open") {
    const pg = await getParentGrantFromRequest(request);
    if (pg instanceof Response) return pg;
    parentGrantEvidence = pg;
  }
  // Evaluated after grant authorization and immediately before enqueue (both
  // the creation and steady-state paths); the endorsement path is not gated.
  const runPaymentGate = async (): Promise<Response | null> => {
    if (admission === "open" || !paymentEnv) return null;
    return enforceRegisterGrantPayment({
      request,
      env: paymentEnv,
      childGrant: grant,
      childEntryDigest: grantResult.entryDigest,
      parentGrant: parentGrantEvidence,
      genesis,
      targetLogUuid,
      // L2 parent-receipt grounding (review H1): the same resolver + chainId the
      // steady-state receipt path uses. Present on every live lane.
      resolveReceiptAuthority: env.resolveReceiptAuthority,
      ks256ChainId: genesis.chainBinding?.chainId,
    });
  };

  // MMRS on T decides the path: an initialized log requires an inclusion receipt
  // (grantAuthorize); an uninitialized log is opened by a creation grant, which
  // univocity validates and stores.
  let logInitialized: boolean;
  try {
    logInitialized = await isLogInitializedMmrs(
      targetLogUuid,
      env.bootstrapEnv.r2Mmrs,
      env.bootstrapEnv.massifHeight,
    );
  } catch (e) {
    console.warn("isLogInitializedMmrs failed", e);
    return ServerErrors.serviceUnavailable(
      e instanceof Error
        ? e.message
        : "Failed to read merklelog storage for log initialization check",
    );
  }

  // Creation grant (uninitialized T): claimed through the univocity owned
  // grant store with intent commit, before it is sequenced (devdocs ADR-0075
  // decisions 2 and 8). Univocity verifies the signature chain against the
  // owner's root key, enforces global logId -> R uniqueness, and stores the
  // grant write-once (201 new / 200 the same grant / 409 a different grant or
  // forest). A refused grant is never sequenced. There is no local fallback:
  // without a validator a creation grant is a 503.
  if (!logInitialized) {
    if (isDerivedEndorsementGrant(grantFlags)) {
      return registerDerivedEndorsementGrant(
        request,
        grant,
        grantResult,
        env,
        targetLogUuid,
        ownerLogUuid,
        bootstrapUrlUuid,
        genesis,
      );
    }
    if (!hasCreateAndExtend(grantFlags) || !grantResult.bytes) {
      return ClientErrors.forbidden(
        "Log has no MMRS data yet; open it with a create+extend creation grant.",
      );
    }
    if (!env.creationGrantValidator) {
      return ServerErrors.serviceUnavailable(
        "Creation-grant validation is not configured (univocity required).",
      );
    }
    // L4 (review): gate BEFORE univocity validate(). validate() atomically
    // consumes the global logId→R uniqueness claim, so gating after it would let
    // an unpaid caller squat a namespace and only then get 402'd. Running the
    // gate first means an unpaid creation is rejected before any uniqueness state
    // is touched. (An honest registrar only submits grants it just built and
    // signed, so the payment-then-validate-rejects case is not a live path; a
    // hostile caller forfeiting a testnet authorization on an invalid grant is
    // not a concern this gate owes protection to.)
    const gate = await runPaymentGate();
    if (gate) return gate;
    const decision = await env.creationGrantValidator.validate(
      genesis.wire,
      grantResult.bytes,
    );
    switch (decision.kind) {
      case "accepted": {
        try {
          const accepted = await enqueueAndStoreGrant(
            request,
            grantResult,
            env,
            targetLogUuid,
            bootstrapUrlUuid,
          );
          // ADR-0053 Part A: auto-forward the child's public root to the
          // coordinator. This branch is a verified create-log grant (create+extend,
          // uninitialized T). Best-effort — never fails the registration.
          await forwardChildPublicRootOnCreate(grant, env, genesis);
          return accepted;
        } catch (e) {
          console.warn("Creation grant (univocity ok, enqueue failed)", e);
          return ServerErrors.serviceUnavailable(
            e instanceof Error
              ? e.message
              : "Grant sequencing failed after univocity validation",
          );
        }
      }
      case "conflict":
        // univocity re-checks the owner at commit; a conflict found since
        // admission read a cached anchored answer is the same refusal.
        if (decision.title === PROBLEM_AUTHORITY_CONFLICT) {
          return authorityConflictResponse(grant.ownerLogId);
        }
        return ClientErrors.conflict(
          `Univocity refused the claim (${decision.title || "conflict"}): ${decision.detail || "the log is already claimed by a different grant or forest."}`,
        );
      case "rejected":
        return ClientErrors.forbidden(
          decision.detail ||
            "Univocity rejected the creation grant (invalid signature chain).",
        );
      case "unavailable":
        return ServerErrors.serviceUnavailable(
          decision.detail || "Univocity grant validation is unavailable.",
        );
    }
  }

  // Log (T) has MMRS: grant must carry a valid receipt (same bar as register-signed-statement).
  // Reached only when queueEnv is configured (503 earlier otherwise), so enforce inclusion.
  const authError = await grantAuthorize(grantResult, {
    enforceInclusion: Boolean(env.queueEnv),
    resolveReceiptAuthority: env.resolveReceiptAuthority,
    ks256ChainId: genesis.chainBinding?.chainId,
  });
  if (authError) return authError;
  const steadyStateGate = await runPaymentGate();
  if (steadyStateGate) return steadyStateGate;
  return await enqueueAndStoreGrant(
    request,
    grantResult,
    env,
    targetLogUuid,
    bootstrapUrlUuid,
  );
}

async function enqueueAndStoreGrant(
  request: Request,
  grantResult: GrantResult,
  env: RegisterGrantEnv,
  targetLogUuid: string,
  bootstrapCanonicalLogId: string,
): Promise<Response> {
  const { grant } = grantResult;
  // The signed payload, not a hash recomputed from the decoded Grant: the
  // decode keeps a log id's last 16 bytes, so a recomputation would commit
  // fields the owner never signed.
  const inner = grantResult.entryDigest;
  const ownerLogId =
    grant.ownerLogId.length >= 16
      ? grant.ownerLogId.slice(-16)
      : grant.ownerLogId;
  let result;
  try {
    result = await enqueueGrantForSequencing(
      ownerLogId,
      inner,
      env.queueEnv! as GrantSequencingEnv,
      bootstrapCanonicalLogId,
    );
  } catch (error) {
    if (error instanceof QueueFullError) {
      return ServerErrors.serviceUnavailableWithRetry(
        `Queue capacity exceeded (${error.pendingCount}/${error.maxPending} pending)`,
        error.retryAfterSeconds,
      );
    }
    throw error;
  }
  const requestUrl = new URL(request.url);
  const statusUrl = `${requestUrl.origin}${result.statusUrlPath}`;

  console.log("Grant enqueued for sequencing", {
    statusUrlPath: result.statusUrlPath,
    duplicate: result.duplicate,
    targetLogUuid,
  });

  return seeOtherResponse(statusUrl, 5);
}

async function registerDerivedEndorsementGrant(
  request: Request,
  grant: Grant,
  grantResult: GrantResult,
  env: RegisterGrantEnv,
  endorsedRootUuid: string,
  ownerLogUuid: string,
  bootstrapUrlUuid: string,
  genesis: ParsedForestGenesis,
): Promise<Response> {
  if (ownerLogUuid !== bootstrapUrlUuid) {
    return ClientErrors.forbidden(
      "Derived endorsement grant must be registered on the endorser forest root.",
    );
  }
  if (endorsedRootUuid === ownerLogUuid) {
    return ClientErrors.forbidden(
      "Endorsement grant logId must name the endorsed forest root R', not the endorser.",
    );
  }

  let ownerInitialized: boolean;
  try {
    ownerInitialized = await isLogInitializedMmrs(
      ownerLogUuid,
      env.bootstrapEnv.r2Mmrs,
      env.bootstrapEnv.massifHeight,
    );
  } catch (e) {
    console.warn("isLogInitializedMmrs (owner) failed", e);
    return ServerErrors.serviceUnavailable(
      e instanceof Error
        ? e.message
        : "Failed to read merklelog storage for endorser log initialization check",
    );
  }
  if (!ownerInitialized) {
    return ClientErrors.forbidden(
      "Endorser log has no MMRS data yet; bootstrap the endorser forest first.",
    );
  }

  const verified = await verifyDerivedEndorsementEnvelope(grantResult, genesis);
  if (!verified) {
    return ClientErrors.forbidden(
      "Derived endorsement grant envelope signature did not verify against the endorser authority key.",
    );
  }

  try {
    return await enqueueAndStoreGrant(
      request,
      grantResult,
      env,
      endorsedRootUuid,
      bootstrapUrlUuid,
    );
  } catch (e) {
    console.warn("Derived endorsement grant enqueue failed", e);
    return ServerErrors.serviceUnavailable(
      e instanceof Error
        ? e.message
        : "Grant sequencing failed after endorsement verify",
    );
  }
}

/**
 * ADR-0053 Part A: best-effort forward a sequenced child create-log grant's public
 * root to the delegation coordinator. Authority is intrinsic — the parent already
 * signed the create grant (verified by univocity before this runs). Only child
 * grants forward (`logId !== ownerLogId`); the self-referential root goes through
 * genesis. Any failure is logged and swallowed: the prepare endpoint and the sealer
 * sweep are the safety nets, so onboarding is never coupled to this call.
 *
 * The child's key type comes from grantData's length (ES256 or KS256, see
 * {@link childRootForwardFromGrantData}); either way the forward carries this
 * forest's genesis chain binding (ADR-0053 amendment 2026-10-18).
 */
async function forwardChildPublicRootOnCreate(
  grant: Grant,
  env: RegisterGrantEnv,
  genesis: ParsedForestGenesis,
): Promise<void> {
  const coordinator = env.coordinatorForward;
  if (!coordinator || !isCoordinatorForwardConfigured(coordinator)) return;
  // Child grants only: skip the self-referential root grant (genesis path).
  if (bytesEqual(grant.logId, grant.ownerLogId)) return;

  let grantData: Uint8Array;
  try {
    grantData = grantDataToBytes(grant.grantData);
  } catch {
    return;
  }
  const childRoot = childRootForwardFromGrantData(grantData);
  if (!childRoot) {
    console.warn(
      "Child public-root forward skipped: grantData is neither a 64-byte ES256 x||y key nor a 20-byte KS256 address",
      { grantDataLen: grantData.length },
    );
    return;
  }
  // The child is in this forest, so it is anchored on the forest's chain.
  const chainBinding = forwardChainBindingFromGenesis(genesis.chainBinding);

  try {
    const status = await forwardCoordinatorRegistration({
      coordinatorBaseUrl: coordinator.DELEGATION_COORDINATOR_URL!.trim(),
      coordinatorAppToken: coordinator.COORDINATOR_APP_TOKEN!.trim(),
      logIdWire: grant.logId,
      ...childRoot,
      ...(chainBinding ? { chainBinding } : {}),
      // No per-log webhook to inherit; public root is the coordinator gate.
    });
    if (status.publicRoot !== "ok") {
      console.warn("Child public-root forward failed", {
        publicRoot: status.publicRoot,
        detail: status.detail,
      });
    }
  } catch (e) {
    console.warn("Child public-root forward threw", e);
  }
}

async function resolveAuth(
  request: Request,
): Promise<{ grantResult: GrantResult } | Response> {
  const result = await getGrantFromRequest(request);
  if (result instanceof Response) return result;
  return { grantResult: result };
}
