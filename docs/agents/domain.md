# Domain terminology (Canopy)

Shared Forestrie terms: [devdocs/glossary.md](../../../devdocs/glossary.md).

## Canopy-specific

**SCRAPI worker**: Cloudflare Workers implementing grant registration, statement
ingress, forest administration, and receipt resolution.

**Transparent statement**: COSE Sign1 wrapping a Forestrie-Grant payload; used in
`Authorization: Forestrie-Grant` headers.

**MMRS-cold bootstrap**: First register-grant on a fresh log id before its MMR
store is warm (no entries yet); register-grant takes the creation-grant branch
and returns a 303 redirect to the would-be first entry. Once an entry is
sequenced the log is **MMRS-warm** and bare creation grants are refused (a
steady-state statement registration requires an inclusion receipt).

**Queue-only mode**: Worker configured without full bootstrap env; unsafe for
production grant auth without envelope verification.

## Chain binding (Univocity)

**Bootstrap key**: the contract-global key from the ImutableUnivocity
`bootstrapConfig()` — **ES256:** 64-byte `x‖y`; **KS256:** 20-byte Ethereum
address. One bootstrap key per deployed contract instance. The forest genesis
stores it as the `bootstrapKey`.

**Statement signer binding**: bytes derived from a grant's committed **`grantData`**
that the statement COSE **`kid`** must equal at register-statement. ES256: first
32 bytes of 64-byte `x‖y`; KS256: full 20-byte address. Distinct from the grant
envelope signer (authority key on `ownerLogId`).

**Forest root R**: a Canopy forest's root authority log id (a UUID). A forest is
bound to a contract by **key**: the root creation grant's `grantData` must equal
`bootstrapConfig()`. On an `-01` ImutableUnivocity instance (univocity v0.7.0,
protocol ADR-0078) R must also equal the instance address's first 16 bytes as a
UUID, or the first checkpoint reverts `RootLogIdNotDerived`. The e2e kit derives
it with `rootLogIdFromInstanceAddress`.

**On-chain root authority log**: the contract sets `rootLogId` to the `logId` of
the **first** `publishCheckpoint` (whose grant must carry `grantData ==
bootstrapConfig()`), then enforces exactly one root per instance
(ImutableUnivocity `_applyInclusionGrant`: `rootLogId = logId`). It is an
ordinary 32-byte id chosen by that first checkpoint — the contract has no
hardcoded root id. On an `-01` instance that id is not free: it must be the
id derived from the instance address (protocol ADR-0078 D1/D2), so the
on-chain `rootLogId` equals the forest R and the synthetic
`keccak256("authority-log")` seed is gone. Canopy's genesis check does not yet
derive the on-chain id from R; until it does, the contract's first-checkpoint
check is the only enforcement.

**Chain binding = key binding**: arbor's register-grant root check
(`verifyGrantChainDepth`) accepts a root grant when `grantData ==
bootstrapConfig()` against an anchored genesis — i.e. it binds by bootstrap key,
not by matching the on-chain `rootLogId`. On `-01` the contract itself
enforces that R equals the address-derived id (see **Forest root R**), so the
two agree for any accepted first checkpoint.

## Related

- [CONTEXT.md stub](../../CONTEXT.md) → devdocs glossary
- [grants.md](../grants.md) — grant workflow overview
