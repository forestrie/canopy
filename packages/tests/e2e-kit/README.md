# @forestrie/canopy-e2e-kit

Reusable Playwright helpers extracted from `@canopy/api-e2e` for cross-repo
system tests ([ARC-0024](https://github.com/forestrie/devdocs/blob/main/arc/arc-0024-system-testing-architecture.md)).

## Suites this kit serves (ARC-0025)

| Suite         | Scope                                       | Univocity                                               | CI entry                   |
| ------------- | ------------------------------------------- | ------------------------------------------------------- | -------------------------- |
| **bootstrap** | canopy's own genesis → grants → first entry | Ephemeral, provisioned per run (`deploy provision e2e`) | canopy `tests-system.yml`  |
| **lane**      | Cross-repo lane integration                 | Per-run deploy from the lane manifest's release pin     | `forestrie/system-testing` |

Suites are named for what they exercise; the promotion phase that runs them
(`pr`, `main`, `qualify`, `promote`, `nightly`) is the other axis. The numbered
T0–T4 tiers are retired — one token could not carry both, so "T3" meant the lane
suite and the qualification gate interchangeably (FOR-531).

Both suites provision their own instances. Canopy's bootstrap suite deploys a pool
of contracts per run (one per forest it creates, since a contract accepts one root
forest) and hands it to Playwright as `E2E_UNIVOCITY_CONTRACT_POOL_FILE`. There is
no pinned-contract mode in canopy: a pinned contract could serve only the first
forest that used it. Specs claim a contract per forest with
`describeForEachBootstrapPool` (`pool.claim(purpose)`) or
`claimBootstrapVariant(alg, purpose)`. `describeForEachBootstrapVariant` stays
for lane suites that pin one contract per alg by env.

Cross-repo lane specs (forest genesis, Mode B/C registration, BYOK) run in
**`forestrie/system-testing`** — not `tests-system.yml`.

## Version slices

### 0.1.0 — Phase 2 minimum

- Coordinator env guards (`hasCoordinatorApiE2eEnv`, `assertCoordinatorApiE2eEnv`)
- Onboard token mint (`mintOnboardTokenE2e`)
- Registration/receipt polling (`pollQueryRegistrationUntilReceiptRedirect`, `pollResolveReceiptUntil200`, `sequencingBackoff`)

### 0.2.0 — Genesis slice

- Univocity chain-binding (`univocityProvisionSkipReason`, `fetchOnChainBootstrapConfig`, bootstrap contract helpers)
- Forest genesis POST helpers (`ensureForestGenesisEs256E2e`, `ensureForestGenesisKs256E2e`, `genesisBodyEs256`)
- Bootstrap variants (`E2E_BOOTSTRAP_VARIANTS`, `describeForEachBootstrapVariant`)
- Root/child grant mint and sign (`mintBootstrapGrant`, `signChildGrantUnderRoot`, ES256 PEM + KS256 wallet signers)
- Registration through receipt (`completeGrantRegistrationThroughReceipt`, `completeBootstrapGrantWithReceipt`, `buildCompletedGrantBase64`)
- Coordinator delegation loop (`setupBootstrapCoordinatorDelegation`, `pollBootstrapRegistrationThroughReceipt`)
- E2E env guards (`assertBootstrapMintE2eEnv`, `assertBootstrapReceiptE2eEnv`, `assertSystemE2eEnv`)
- Minimal wire types (`Grant`, transparent-statement header labels) and COSE encoding vendored under `src/wire/` and `src/encoding/`

### 0.3.0 — Mode C slice (includes 0.2.0)

- Mode C webhook ingress/tunnel/seal (`startModeCWebhookIngress`, `pollModeCWebhookSealThroughReceipt`, `modeCWebhookSealSkipReason`)
- Wallet challenge session (`exchangeWalletChallengeSessionE2e`)
- Custodian HTTP helpers (`custodianApiV1BaseUrl`, `postCustodianApiSignPayload`, custody grant builders)
- Post-entries helpers (`postEntriesExpectAccepted`, etc.)
- `mode-c-webhook-receiver` (in-process webhook receiver for coordinator e2e)

### 0.4.0 — Offline receipt verify slice (includes 0.3.0)

- Offline grant receipt verification re-exported from `@forestrie/receipt-verify`
  ([plan-0030](https://github.com/forestrie/work/blob/main/plans/plan-0030-offline-receipt-verification-gates.md), FOR-286):
  `verifyGrantReceiptOffline`, `parseReceipt`, `decodeTrustRootFromGenesis`,
  plus types `VerifyGrantReceiptOfflineInput`, `ReceiptVerifyResult`, `ReceiptVerifyStage`
- Lets the lane suite's specs verify receipts in-process instead of shelling
  out to a subprocess script

### 0.5.0 — npmjs release (includes 0.4.0)

- Publish moved from GitHub Packages to public npmjs (FOR-361): the kit
  depends on `@forestrie/grant-builder` / `@forestrie/scrapi-client`, which
  exist only on npmjs, so a GitHub Packages release would be uninstallable
  for consumers whose `@forestrie` scope maps to GitHub Packages
- Picks up `@forestrie/receipt-verify` 0.3.0 (canonical `Grant` from
  `@forestrie/grant-builder`, FOR-353)

### 0.15.0 — Passkey custody slice (plan-2608-14 4.1)

- `endorsed-session-leaf.ts`: `passkeySessionCustody` (synthetic passkey root
  - endorsed session key + v2 endorsement), `buildSyntheticSessionKeyEndorsement`,
    `signEndorsedSessionStatement` (leaf signed by the session key carrying the
    endorsement at `-65801`, ADR-0065 §2)
- `signStandingAdvanceDelegation` signs the standing entry with the WebAuthn
  two-gesture material when `BootstrapSigningContext.passkeyRootKeyPair` is set
  (certificate envelope + `onchainAuthenticatorData` / `onchainClientDataJSON`)
- `establishStandingDelegation` exported; `verifyEndorsedLeaf` re-exported

### 0.20.0 — `@forestrie/receipt-verify` 4.0.0 (MMR profile draft -01)

- Picks up `@forestrie/receipt-verify` 4.0.0: receipts of inclusion in the
  draft -01 form (protocol ADR-0072) and the version 3 session-key
  endorsement (protocol ADR-0071)
- `signEndorsedSessionStatement` carries the v3 token at protected `kcwt`
  (13), and the unprotected header is empty; `passkeySessionCustody` takes
  and returns the window as `{ nbf, exp }` in NumericDate seconds
  (`windowSeconds` replaces `windowMs`; `ENDORSEMENT_NBF_BACKDATE_SECONDS`
  replaces `ENDORSEMENT_NOT_BEFORE_BACKDATE_MS`)
- `attachReceiptsToTransparentStatement` (receipts at 394) and
  `decodeInclusionReceipt` replace the re-exported
  `attachReceiptAndIdtimestampToTransparentStatement` and `parseReceipt`
- `buildCompletedGrantBase64` still attaches a grant's receipt at 396 and
  its idtimestamp at -65537, the form canopy-api's grant admission reads

### 0.21.0 — grants and status ids in the draft -01 form

- Picks up `@forestrie/grant-builder` 0.6.0: a grant's payload is the inner
  hash of its fields (protocol ADR-0072 D3), and -65537 is gone (D5);
  `HEADER_RECEIPTS` (394) replaces `HEADER_RECEIPT` and `HEADER_IDTIMESTAMP`;
  a grant whose log id (key 1 or 2) has non-zero leading bytes is refused
  with `grant_payload_mismatch`
- Picks up `@forestrie/receipt-verify` 4.1.0: the re-exported
  `extractLeafEndorsement` ignores an entry's unprotected header, so a
  `kcwt` or `-65801` there is no endorsement and refuses nothing
- `buildCompletedGrantBase64(grantBase64, receiptBytes)` attaches the one
  receipt in the array at 394; the entry id argument is gone
- The Custodian grant client sends `{ payloadHash }`, the inner hash, and
  attaches only -65538; `mintByokBootstrapGrant` signs the inner hash
- `entryDigestHex(statement)`: the statement's entry-digest (D2), which
  canopy-api uses as the content hash and the status id in `Location`,
  tagged or untagged alike

### 0.24.0 — quick tunnel retries and reports cloudflared's output

- `startModeCWebhookTunnel` starts cloudflared again when it exits
  without publishing a URL, after 5 s and then 15 s (`retryDelaysMs`).
  A timeout is not retried.
- Its errors end with the last 20 lines of cloudflared's output, and
  each retry is logged with that output, so a CI failure shows why the
  quick-tunnel request was refused.

### 0.23.0 — one CBOR and COSE codebase

- Picks up `@forestrie/encoding` 0.17.0, `@forestrie/receipt-verify`
  5.0.0, `@forestrie/grant-builder` 0.7.0 and
  `@forestrie/delegation-cose` 0.9.0: one grant codec, one grant inner
  hash and one CBOR reader core. A log id is 16 bytes, or 32 with the
  high 16 zero (protocol ADR-0076); any other is refused, never
  truncated
- `encodeGrantPayload` replaces the re-exported
  `encodeGrantPayloadV0Canonical`; `cborIntKeyBytes` and the re-exported
  `normalizeIntKeyedMap` go (`encodeCborDeterministic`, `intKeyedMap`)

### 0.22.0 — root log id derived from the instance address

- `rootLogIdFromInstanceAddress(address)`: an `-01` ImutableUnivocity
  instance's root log id, the address's first 16 bytes as a UUID (protocol
  ADR-0078, univocity v0.7.0). The contract reverts the first checkpoint
  with `RootLogIdNotDerived` for any other root. Same derivation as
  univocity-tools `genesisLogIdFromImutableAddress`
- `e2eReceiptBootstrapRootLogId(contractAddr)` now takes the claimed
  contract's address and returns that derived id, so a fresh pool contract
  still gives a fresh root
- Removed `ks256GenesisLogId`, `es256GenesisLogId` and
  `univocityGenesisLogId` (`E2E_UNIVOCITY_GENESIS_LOG_ID_*`): nothing read
  them and no root is chosen by env any more

## Install

Published to public [npmjs.org](https://www.npmjs.com/package/@forestrie/canopy-e2e-kit)
(0.5.0+; 0.4.x and earlier were on GitHub Packages) — no registry auth needed:

```bash
pnpm add -D @forestrie/canopy-e2e-kit
```

Workspace consumers: `"@forestrie/canopy-e2e-kit": "workspace:*"`.

Peer dependencies: `@playwright/test`, `viem` (wallet challenge session).

## Build

```bash
pnpm --filter @forestrie/canopy-e2e-kit build
pnpm --filter @forestrie/canopy-e2e-kit test
```

Publish tag (npmjs, trusted publishing / OIDC): `canopy-e2e-kit-v*`.
Workflow: `.github/workflows/publish-canopy-e2e-kit.yml` (mirrors
`publish-delegation-cose.yml`).

Published dependencies (all npmjs): `@forestrie/delegation-cose`,
`@forestrie/encoding`, `@forestrie/grant-builder`, `@forestrie/scrapi-client`
and `@forestrie/receipt-verify` — `workspace:*`/`workspace:^` in monorepo,
rewritten to concrete versions on pack.

## Wire / encoding sync policy

Kit vendors a minimal subset of `@forestrie/encoding` and grant wire types under
`src/encoding/` and `src/wire/`. When changing canopy-api grant or COSE paths,
update the kit copy in the **same PR** and bump the kit semver slice.

| Kit path            | Canonical source                       |
| ------------------- | -------------------------------------- |
| `src/encoding/*`    | `packages/shared/encoding/src/`        |
| `src/wire/grant/*`  | `packages/apps/canopy-api/src/grant/`  |
| `src/wire/forest/*` | `packages/apps/canopy-api/src/forest/` |
| `src/wire/cose/*`   | `packages/apps/canopy-api/src/cose/`   |

Drift guard: `test/merge-cose-sign1-unprotected.test.ts` mirrors
`@forestrie/encoding` golden vectors for `mergeUnprotectedIntoCoseSign1`.

Manifest placeholder: `KS256_UNIVOCITY_MANIFEST_PLACEHOLDER` in
`system-test-manifest-constants.ts` — keep aligned with
`system-testing/manifests/lane-a.example.yaml`.

Moved helpers live in this package; `packages/tests/canopy-api/tests/utils/*.ts`
files re-export from `@forestrie/canopy-e2e-kit` so Playwright specs keep
`@e2e-utils/*` import paths unchanged.
