# `@canopy/api`

Cloudflare Worker implementing the SCRAPI-compatible transparency log API.

## Statement Registration

Inbound statements are enqueued to the `SequencingQueue` Durable Object
(owned by `forestrie-ingress` worker) for sequencing by ranger. The content
hash is used as the pre-sequence operation identifier.

## Log authority

A log's root key comes only from univocity
(`GET /api/logs/{logId}/authority`), and grants authority only once it is
anchored on chain
([devdocs ADR-0075](https://github.com/forestrie/devdocs/blob/main/adr/adr-0075-sec-child-root-claimed-once.md),
[protocol ADR-0070](https://github.com/forestrie/protocol/blob/main/adr/adr-0070-sec-log-authority-anchored-before-use.md)).
Receipts on grants verify under that key. Admission refuses a statement for a
pending log, and a grant under a pending owner, with 409 `authority-pending`
and `Retry-After`; a conflicted log gets 409 `authority-conflict`. Both come
before any x402 payment. Custodian and the delegation coordinator are never
key sources.

`POST /api/forest/{childLogId}/prepare` reserves the child through univocity
before it forwards the root to the coordinator, and returns the
reservation's `expiresAt`. A create grant commits its claim before it is
sequenced.

## Request body encoding

Unsigned SCRAPI request bodies whose `content-type` carries `cbor` MUST be
deterministically encoded CBOR (RFC 8949 §4.2 core deterministic encoding):
shortest-form argument encoding, definite lengths only, canonical key order,
no duplicate keys, no tags.

This is the same requirement signed structures already carry in this
codebase — COSE Sign1, checkpoints, protected headers. Decode is strict both
ways: `@forestrie/encoding`'s `decodeCborDeterministic`
([`packages/shared/encoding/src/decode-cbor-deterministic.ts`](../../shared/encoding/src/decode-cbor-deterministic.ts))
is the one decoder used for both.

- `cbor-x` (and any other encoder that does not guarantee deterministic /
  canonical output) is **not supported**: it is a JSON-as-CBOR encoder and
  does not produce COSE/CTAP2-compatible canonical CBOR. A non-canonical
  body is rejected.
- The `forestrie/protocol` spec documents the same deterministic-CBOR
  requirement for the checkpoint envelope, and a companion change extends
  it explicitly to unsigned request bodies too: [checkpoints and receipts,
  §1](https://github.com/forestrie/protocol/blob/8d9809a98281c2387fd78fb3c837295d64b9a26a/spec/checkpoints-and-receipts.md#1-the-checkpoint).

## Bindings and secrets

- `SEQUENCING_QUEUE`: DO namespace for ingress queue (cross-worker RPC).
  **Required** for non–pool-test workers; the API returns **503** if unbound.
- `R2_MMRS`: R2 bucket for merklelog storage (massifs + checkpoints)
- `UNIVOCITY_SERVICE_URL`: univocity base URL. **Required** outside
  `NODE_ENV=test` (503 otherwise): the log authority and grant claim store.
- `UNIVOCITY_API_TOKEN` (secret): bearer for canopy-api's univocity calls.
- `UNIVOCITY_AUTHORITY_CACHE_SECONDS`: edge-cache time for an anchored answer
  that is not yet final (default 30). Final answers are cached without
  expiry; pending answers never.
- `UNIVOCITY_AUTHORITY_CACHE_GENERATION`: part of every authority cache key.
  Change it whenever the lane's univocity store is reset: the reset reuses
  log ids, and a zone purge does not reliably clear Cache API entries.
- `DELEGATION_COORDINATOR_URL`, `COORDINATOR_APP_TOKEN` (secret): public-root
  and webhook forwards to the delegation coordinator.

### Test-only receipt verifier (`NODE_ENV=test` only)

For Vitest / pool workers without live univocity on the receipt path, you may
set optional var **`FORESTRIE_RECEIPT_VERIFY_TEST_ES256_XY_HEX`**: **128** hex
characters (uncompressed P-256 **x‖y**, 64 bytes). If this var is **set** when
`NODE_ENV` is not `test`, the worker returns **503** (misconfiguration guard).
