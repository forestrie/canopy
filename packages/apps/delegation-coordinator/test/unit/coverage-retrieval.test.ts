/**
 * Coverage retrieval + standing delegate-key registration (FOR-390 phase C).
 *
 * Verifies that POST /api/delegations returns a WIDE certificate for a NARROW
 * seal window it covers (replacing exact certificate_key match), that the
 * issue response's onchainProof is rebuilt from the certificate's SIGNED range
 * — never the request range (review V1) — and that registering a standing
 * delegate key lets a certificate bound to it satisfy issue requests that
 * advertise a different (rotated) key.
 */

import { randomUUID } from "node:crypto";
import {
  decodeCborDeterministic,
  encodeCborDeterministic,
  encodeSigStructure,
} from "@forestrie/encoding";
import { describe, expect, it } from "vitest";
import { signOnchainDelegationEs256 } from "@forestrie/delegation-cose";
import {
  encodeInclusionReceipt,
  encodeTsLeafData,
  resolveDelegatedVerifyKey,
  verifyEntryReceiptOfflineWithKeys,
} from "@forestrie/receipt-verify";
import { bytesToBase64 } from "../../src/encoding.js";
import { sha256Hex } from "../../src/certificate-key.js";
import {
  hex32ToWireLogIdBytes,
  normalizeLogIdToHex32,
} from "../../src/log-id.js";
import {
  buildTestByokMaterial,
  generateTestRootKeyPair,
  testDelegatedCoseKey,
} from "./byok-material-fixture.js";
import { delegateKeyEntryWithVoucher } from "./registrar-voucher-fixture.js";
import { fetchWithDoRetry } from "./fetch-with-do-retry.js";

const TEST_TOKEN = "test-coordinator-token";

function authHeaders(extra?: HeadersInit): HeadersInit {
  return { Authorization: `Bearer ${TEST_TOKEN}`, ...extra };
}

/** Deterministic x/y matching {@link testDelegatedCoseKey}. */
function delegatedXY(seed: number): { x: Uint8Array; y: Uint8Array } {
  const x = new Uint8Array(32);
  const y = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    x[i] = (seed + i) & 0xff;
    y[i] = (seed + 100 + i) & 0xff;
  }
  return { x, y };
}

function decodeIssueResponse(bytes: Uint8Array): {
  certificate?: Uint8Array;
  onchainProof?: { mmrStart: number | bigint; mmrEnd: number | bigint };
} {
  const m = decodeCborDeterministic(bytes) as Map<string, unknown>;
  const proofMap = m.get("onchainProof") as Map<string, unknown> | undefined;
  return {
    certificate: m.get("certificate") as Uint8Array | undefined,
    onchainProof: proofMap
      ? {
          mmrStart: proofMap.get("mmrStart") as number | bigint,
          mmrEnd: proofMap.get("mmrEnd") as number | bigint,
        }
      : undefined,
  };
}

async function registerEs256Root(
  logUuid: string,
  x: Uint8Array,
  y: Uint8Array,
): Promise<void> {
  const res = await fetchWithDoRetry(
    `http://localhost/api/logs/${logUuid}/public-root`,
    {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        alg: "ES256",
        x: bytesToBase64(x),
        y: bytesToBase64(y),
      }),
    },
  );
  expect(res.status).toBe(200);
}

async function submitCert(opts: {
  logHex32: string;
  mmrStart: number;
  mmrEnd: number;
  delegatedPublicKey: Uint8Array;
  certificate: Uint8Array;
  issuedAt: number;
  expiresAt: number;
  onchainSignature?: Uint8Array;
}): Promise<Response> {
  return fetchWithDoRetry("http://localhost/api/delegations/certificate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      logId: opts.logHex32,
      mmrStart: String(opts.mmrStart),
      mmrEnd: String(opts.mmrEnd),
      delegatedPublicKey: bytesToBase64(opts.delegatedPublicKey),
      certificate: bytesToBase64(opts.certificate),
      issuedAt: opts.issuedAt,
      expiresAt: opts.expiresAt,
      ...(opts.onchainSignature
        ? { onchainSignature: bytesToBase64(opts.onchainSignature) }
        : {}),
    }),
  });
}

async function issue(opts: {
  logHex32: string;
  mmrStart: number;
  mmrEnd: number;
  delegatedPublicKey: Uint8Array;
  heldPublicKeyHashes?: unknown;
}): Promise<Response> {
  return fetchWithDoRetry("http://localhost/api/delegations", {
    method: "POST",
    headers: authHeaders({
      "Content-Type": "application/cbor",
      Accept: "application/cbor",
    }),
    body: encodeCborDeterministic({
      version: 1,
      logId: hex32ToWireLogIdBytes(opts.logHex32),
      mmrStart: opts.mmrStart,
      mmrEnd: opts.mmrEnd,
      algorithm: "ES256",
      delegatedPublicKey: opts.delegatedPublicKey,
      requestedTtlSeconds: 3600,
      ...(opts.heldPublicKeyHashes !== undefined
        ? { heldPublicKeyHashes: opts.heldPublicKeyHashes }
        : {}),
    }),
  });
}

/** Build + submit a wide ES256 advance certificate; returns its material. */
async function seedWideCert(opts: {
  logUuid: string;
  seed: number;
  mmrStart: number;
  mmrEnd: number;
  withOnchain?: boolean;
}) {
  const logHex32 = normalizeLogIdToHex32(opts.logUuid);
  const rootKeyPair = await generateTestRootKeyPair();
  const delegatedPublicKey = testDelegatedCoseKey(opts.seed);
  // Coverage retrieval filters out expired certs (expires_at > now), so the
  // advance cert must have a future expiry — unlike the fixture default which
  // is a fixed 2023 timestamp that the old exact-match path never checked.
  const issuedAt = 1_700_000_000;
  const expiresAt = 4_102_444_800; // 2100-01-01
  const material = await buildTestByokMaterial({
    rootKeyPair,
    logIdHex32: logHex32,
    mmrStart: opts.mmrStart,
    mmrEnd: opts.mmrEnd,
    delegatedPublicKey,
    issuedAt,
    expiresAt,
  });
  await registerEs256Root(opts.logUuid, material.x, material.y);

  let onchainSignature: Uint8Array | undefined;
  if (opts.withOnchain) {
    const { x, y } = delegatedXY(opts.seed);
    const proof = await signOnchainDelegationEs256(
      {
        logIdHex: logHex32,
        mmrStart: BigInt(opts.mmrStart),
        mmrEnd: BigInt(opts.mmrEnd),
        delegatedKeyX: x,
        delegatedKeyY: y,
      },
      rootKeyPair,
    );
    onchainSignature = proof.signature;
  }

  const putRes = await submitCert({
    logHex32,
    mmrStart: opts.mmrStart,
    mmrEnd: opts.mmrEnd,
    delegatedPublicKey,
    certificate: material.certificate,
    issuedAt: material.issuedAt,
    expiresAt: material.expiresAt,
    onchainSignature,
  });
  expect(putRes.status).toBe(200);
  return { logHex32, delegatedPublicKey };
}

describe("coverage retrieval (POST /api/delegations)", () => {
  it("returns a wide certificate for a narrow window it covers", async () => {
    const logUuid = randomUUID();
    const { logHex32, delegatedPublicKey } = await seedWideCert({
      logUuid,
      seed: 31,
      mmrStart: 0,
      mmrEnd: 16383,
    });

    // A narrow window strictly inside the stored [0, 16383] cert. Under exact
    // certificate_key match this missed (202); coverage retrieval hits.
    const res = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey,
    });
    expect(res.status).toBe(200);
    const resp = decodeIssueResponse(new Uint8Array(await res.arrayBuffer()));
    expect(resp.certificate).toBeInstanceOf(Uint8Array);
  });

  it("does not return a certificate for a window outside its range", async () => {
    const logUuid = randomUUID();
    const { logHex32, delegatedPublicKey } = await seedWideCert({
      logUuid,
      seed: 33,
      mmrStart: 0,
      mmrEnd: 100,
    });

    const res = await issue({
      logHex32,
      mmrStart: 200,
      mmrEnd: 250,
      delegatedPublicKey,
    });
    expect(res.status).toBe(202);
  });

  it("rebuilds onchainProof from the certificate range, not the request (V1)", async () => {
    const logUuid = randomUUID();
    const { logHex32, delegatedPublicKey } = await seedWideCert({
      logUuid,
      seed: 37,
      mmrStart: 0,
      mmrEnd: 16383,
      withOnchain: true,
    });

    const res = await issue({
      logHex32,
      mmrStart: 100,
      mmrEnd: 200,
      delegatedPublicKey,
    });
    expect(res.status).toBe(200);
    const resp = decodeIssueResponse(new Uint8Array(await res.arrayBuffer()));
    expect(resp.onchainProof).toBeDefined();
    // The proof MUST carry the SIGNED range (0..16383), never the request
    // window (100..200) — else on-chain P256.verify fails at publishCheckpoint.
    expect(Number(resp.onchainProof!.mmrStart)).toBe(0);
    expect(Number(resp.onchainProof!.mmrEnd)).toBe(16383);
  });
});

// Each registration below uses its own sealer id: the coordinator enforces one
// key per (sealerId, epoch) (plan-2609-12 ruling 4) and the shared test store
// keeps every registration, so distinct keys must not share a sealer and epoch.
describe("standing delegate-key registration (POST /api/sealer/delegate-keys)", () => {
  function futureNotAfter(): number {
    return 4_102_444_800; // 2100-01-01 — must be > real now, else retired at once
  }

  it("requires the app token", async () => {
    const res = await fetchWithDoRetry(
      "http://localhost/api/sealer/delegate-keys",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sealerId: "sealer-a", keys: [] }),
      },
    );
    expect(res.status).toBe(401);
  });

  it("rejects an already-expired notAfter with 400 (F6)", async () => {
    const res = await fetchWithDoRetry(
      "http://localhost/api/sealer/delegate-keys",
      {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          sealerId: "sealer-a",
          keys: [
            await delegateKeyEntryWithVoucher({
              sealerId: "sealer-a",
              publicKey: testDelegatedCoseKey(67),
              epoch: 2,
              notAfter: 1_700_000_000, // 2023 — in the past
            }),
          ],
        }),
      },
    );
    expect(res.status).toBe(400);
  });

  it("registers keys and reports counts", async () => {
    const res = await fetchWithDoRetry(
      "http://localhost/api/sealer/delegate-keys",
      {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          sealerId: "sealer-cov-61",
          keys: [
            await delegateKeyEntryWithVoucher({
              sealerId: "sealer-cov-61",
              publicKey: testDelegatedCoseKey(61),
              epoch: 2,
              notAfter: futureNotAfter(),
            }),
          ],
        }),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      registered: number;
      retired: number;
      shards: number;
    };
    expect(body.registered).toBe(1);
    expect(body.shards).toBeGreaterThanOrEqual(1);
  });

  it("lets a cert bound to a registered delegate key serve a rotated request", async () => {
    const logUuid = randomUUID();
    // Certificate bound to delegate key B (the standing key at issuance time).
    const { logHex32 } = await seedWideCert({
      logUuid,
      seed: 71, // key B
      mmrStart: 0,
      mmrEnd: 16383,
    });

    // A request advertising a DIFFERENT key A (post-rotation). Before the key
    // is registered, coverage cannot bind cert-B to this request → pending.
    const keyASeed = 81;
    const keyA = testDelegatedCoseKey(keyASeed);
    const missRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: keyA,
    });
    expect(missRes.status).toBe(202);

    // Register key B (the cert's bound key). Now the coverage JOIN matches it.
    const regRes = await fetchWithDoRetry(
      "http://localhost/api/sealer/delegate-keys",
      {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          sealerId: "sealer-cov-71",
          keys: [
            await delegateKeyEntryWithVoucher({
              sealerId: "sealer-cov-71",
              publicKey: testDelegatedCoseKey(71),
              epoch: 2,
              notAfter: futureNotAfter(),
            }),
          ],
        }),
      },
    );
    expect(regRes.status).toBe(200);

    const hitRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: keyA,
    });
    expect(hitRes.status).toBe(200);
    const resp = decodeIssueResponse(
      new Uint8Array(await hitRes.arrayBuffer()),
    );
    expect(resp.certificate).toBeInstanceOf(Uint8Array);
  });

  // FOR-586: a registered key the sealer no longer holds (its epoch retired
  // after a KMS key-version rotation) must not serve its stale certificate to
  // a sealer that says which keys it holds — the sealer would reject it, and
  // the served hit would suppress the pending demand for the key it does hold.
  it("does not serve a cert bound to a registered key the sealer says it no longer holds", async () => {
    const logUuid = randomUUID();
    // Stale wide cert bound to key B (epoch N-1, later expiring).
    const keyB = testDelegatedCoseKey(72);
    const { logHex32 } = await seedWideCert({
      logUuid,
      seed: 72,
      mmrStart: 0,
      mmrEnd: 16383,
    });
    const keyA = testDelegatedCoseKey(82); // epoch N, the only key held now
    const regRes = await fetchWithDoRetry(
      "http://localhost/api/sealer/delegate-keys",
      {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          sealerId: "sealer-cov-586",
          keys: [
            await delegateKeyEntryWithVoucher({
              sealerId: "sealer-cov-586",
              publicKey: keyB,
              epoch: 1,
              notAfter: futureNotAfter(),
            }),
            await delegateKeyEntryWithVoucher({
              sealerId: "sealer-cov-586",
              publicKey: keyA,
              epoch: 2,
              notAfter: futureNotAfter(),
            }),
          ],
        }),
      },
    );
    expect(regRes.status).toBe(200);

    // Pre-FOR-586 sealer (no held list): the registered-key overlap still
    // serves cert-B, so nothing changes for older sealers.
    const legacyRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: keyA,
    });
    expect(legacyRes.status).toBe(200);

    // Sealer holds only A: cert-B must not be served; a pending demand for A
    // is recorded instead (202).
    const heldOnlyA = [await sha256Hex(keyA)];
    const missRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: keyA,
      heldPublicKeyHashes: heldOnlyA,
    });
    expect(missRes.status).toBe(202);
    const pendingRes = await fetchWithDoRetry(
      `http://localhost/api/logs/${logHex32}/pending-delegation`,
      { headers: authHeaders() },
    );
    expect(pendingRes.status).toBe(200);
    const pendingBody = (await pendingRes.json()) as {
      entries: Array<{ delegatedPublicKeyHash?: string }>;
    };
    expect(pendingBody.entries.length).toBeGreaterThan(0);
    expect(pendingBody.entries[0]?.delegatedPublicKeyHash).toBe(heldOnlyA[0]);

    // Sealer still holds B (overlap in force): cert-B is served as before.
    const overlapRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: keyA,
      heldPublicKeyHashes: [await sha256Hex(keyA), await sha256Hex(keyB)],
    });
    expect(overlapRes.status).toBe(200);

    // Malformed held list is a client error, never a silent widening.
    const badRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: keyA,
      heldPublicKeyHashes: ["not-a-hash"],
    });
    expect(badRes.status).toBe(400);
  });
});

/**
 * FOR-421 (plan-2607-35 Task E, Tier 1): hermetic positive advance-delegation.
 *
 * Ties the coordinator's registrar-voucher → membership register → coverage
 * retrieval chain to the FOR-297/FOR-420 offline verifier: a standing key
 * vouched by the CI registrar (its private half ships in registrar-voucher-fixture,
 * pinned as PINNED_REGISTRAR_KEY) is registered, coverage retrieval serves the
 * root-signed advance cert bound to it, and that SERVED cert is offline-consumable
 * — `resolveDelegatedVerifyKey` chains it to the registered root and extracts the
 * delegated key. Fully hermetic: a CI-controlled ES256 root K(L), a real delegated
 * keypair, and the test registrar key — no deployed lane, no KMS.
 */
describe("FOR-421 hermetic positive advance-delegation", () => {
  const TEST_TOKEN_LOCAL = "test-coordinator-token";
  const localAuth = (): HeadersInit => ({
    Authorization: `Bearer ${TEST_TOKEN_LOCAL}`,
  });
  const localFutureNotAfter = (): number =>
    Math.floor(new Date("2100-01-01T00:00:00Z").getTime() / 1000);

  /** A real (importable) EC2 P-256 delegated key: COSE_Key bytes, raw x/y, keypair. */
  async function realDelegatedKey(): Promise<{
    coseKey: Uint8Array;
    x: Uint8Array;
    y: Uint8Array;
    pair: CryptoKeyPair;
  }> {
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
    );
    const x = raw.slice(1, 33);
    const y = raw.slice(33, 65);
    const coseKey = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, 2],
        [-1, 1],
        [-2, x],
        [-3, y],
      ]),
    );
    return { coseKey, x, y, pair };
  }

  async function importRootVerifyKey(
    x: Uint8Array,
    y: Uint8Array,
  ): Promise<CryptoKey> {
    const raw = new Uint8Array(65);
    raw[0] = 0x04;
    raw.set(x, 1);
    raw.set(y, 33);
    return crypto.subtle.importKey(
      "raw",
      raw,
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["verify"],
    );
  }

  it("a CI-vouched standing key's advance cert is served, chains, and anchors an offline-verifiable receipt (FOR-421/423)", async () => {
    const logUuid = randomUUID();
    const logHex32 = normalizeLogIdToHex32(logUuid);
    const rootKeyPair = await generateTestRootKeyPair();
    const {
      coseKey: delegatedCoseKey,
      x: delX,
      y: delY,
      pair: delegatedPair,
    } = await realDelegatedKey();

    // Root-signed advance cert binding the real delegated key over a wide window.
    const material = await buildTestByokMaterial({
      rootKeyPair,
      logIdHex32: logHex32,
      mmrStart: 0,
      mmrEnd: 16383,
      delegatedPublicKey: delegatedCoseKey,
      issuedAt: 1_700_000_000,
      expiresAt: 4_102_444_800,
    });
    await registerEs256Root(logUuid, material.x, material.y);

    // Register the standing key WITH a CI registrar voucher (verified at ingest
    // against PINNED_REGISTRAR_KEY) — the membership/voucher positive path.
    const regRes = await fetchWithDoRetry(
      "http://localhost/api/sealer/delegate-keys",
      {
        method: "POST",
        headers: { ...localAuth(), "Content-Type": "application/json" },
        body: JSON.stringify({
          sealerId: "sealer-cov-421",
          keys: [
            await delegateKeyEntryWithVoucher({
              sealerId: "sealer-cov-421",
              publicKey: delegatedCoseKey,
              epoch: 2,
              notAfter: localFutureNotAfter(),
            }),
          ],
        }),
      },
    );
    expect(regRes.status).toBe(200);

    // A cert bound to a registered standing key requires the compact on-chain
    // delegation proof (plan-2607-10), signed by the root over the same window.
    const onchain = await signOnchainDelegationEs256(
      {
        logIdHex: logHex32,
        mmrStart: 0n,
        mmrEnd: 16383n,
        delegatedKeyX: delX,
        delegatedKeyY: delY,
      },
      rootKeyPair,
    );
    const putRes = await submitCert({
      logHex32,
      mmrStart: 0,
      mmrEnd: 16383,
      delegatedPublicKey: delegatedCoseKey,
      certificate: material.certificate,
      issuedAt: material.issuedAt,
      expiresAt: material.expiresAt,
      onchainSignature: onchain.signature,
    });
    expect(putRes.status).toBe(200);

    // Coverage retrieval serves the wide advance cert for a narrow seal window.
    const issueRes = await issue({
      logHex32,
      mmrStart: 5,
      mmrEnd: 7,
      delegatedPublicKey: delegatedCoseKey,
    });
    expect(issueRes.status).toBe(200);
    const served = decodeIssueResponse(
      new Uint8Array(await issueRes.arrayBuffer()),
    );
    expect(served.certificate).toBeInstanceOf(Uint8Array);

    // The SERVED advance cert must be offline-consumable: wrap it in a minimal
    // COSE_Sign1 (cert at unprotected label 1000) and confirm the offline
    // resolver chains it to the registered root and extracts the delegated key.
    const wrappedReceipt = encodeCborDeterministic([
      new Uint8Array(0),
      new Map<number, unknown>([[1000, served.certificate!]]),
      null,
      new Uint8Array(64),
    ]);
    const rootVerifyKey = await importRootVerifyKey(material.x, material.y);
    const resolution = await resolveDelegatedVerifyKey(wrappedReceipt, [
      rootVerifyKey,
    ]);
    expect(resolution.kind).toBe("resolved");

    // A wrong root must NOT chain — the cert's authority is the registered root.
    const otherRoot = await generateTestRootKeyPair();
    const otherRaw = new Uint8Array(
      (await crypto.subtle.exportKey(
        "raw",
        otherRoot.publicKey,
      )) as ArrayBuffer,
    );
    const wrongResolution = await resolveDelegatedVerifyKey(wrappedReceipt, [
      await importRootVerifyKey(otherRaw.slice(1, 33), otherRaw.slice(33, 65)),
    ]);
    expect(wrongResolution.kind).toBe("broken");

    // FOR-423 (Tier 2): a full delegated RECEIPT built over the coordinator-SERVED
    // advance cert offline-verifies end-to-end. Sign a minimal single-leaf
    // checkpoint (peak = leaf) with the delegated PRIVATE key, attach the served
    // cert at label 1000 + a size-1 receipt of inclusion at header 396, and
    // confirm verifyEntryReceiptOfflineWithKeys chains cert->delegated-key,
    // checks the signature + inclusion, and enforces the FOR-420
    // coverage/expiry window against the receipt's idtimestamp.
    const idtimestamp = 0x0202020202020202n; // within the cert window
    const entryDigest = await sha256(
      new TextEncoder().encode(`for-423 tier2 ${logUuid}`),
    );
    const tsLeafData = encodeTsLeafData(idtimestamp);
    // The -01 leaf at index 0 (protocol ADR-0072 D1), = peak (size 1):
    // SHA-256(0x00 || BE8(1) || SHA-256(ts-leaf-data) || entry-digest).
    const leaf = await sha256(
      new Uint8Array([
        0x00,
        ...[0, 0, 0, 0, 0, 0, 0, 1],
        ...(await sha256(tsLeafData)),
        ...entryDigest,
      ]),
    );

    const protectedHdr = encodeCborDeterministic(
      new Map<number, unknown>([
        [1, -7],
        [395, 3],
      ]),
    );
    const receiptSignedBy = async (signer: CryptoKey) =>
      encodeInclusionReceipt({
        protectedHeader: protectedHdr,
        extras: new Map<number, unknown>([[1000, served.certificate!]]),
        proofs: [{ mmrIndex: 0n, path: [], tsLeafData }],
        signature: toLowS(
          new Uint8Array(
            await crypto.subtle.sign(
              { name: "ECDSA", hash: "SHA-256" },
              signer,
              encodeSigStructure(protectedHdr, new Uint8Array(0), leaf),
            ),
          ),
        ),
      });

    const receiptResult = await verifyEntryReceiptOfflineWithKeys({
      trustKeys: [rootVerifyKey],
      receiptCbor: await receiptSignedBy(delegatedPair.privateKey),
      entryDigest,
    });
    expect(receiptResult).toMatchObject({ ok: true, stage: "binding" });

    // A receipt whose delegation cert is served but signed by a DIFFERENT key
    // (tampered delegated signature) must fail at the signature stage.
    const otherDelegated = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const tamperedResult = await verifyEntryReceiptOfflineWithKeys({
      trustKeys: [rootVerifyKey],
      receiptCbor: await receiptSignedBy(otherDelegated.privateKey),
      entryDigest,
    });
    expect(tamperedResult.ok).toBe(false);
    expect(tamperedResult.stage).toBe("signature");
  });
});

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

const P256_N = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);

/** The low-s twin of a P1363 r||s signature (receipts are held to low-s). */
function toLowS(signature: Uint8Array): Uint8Array {
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(signature[i]!);
  if (s <= P256_N >> 1n) return signature;
  s = P256_N - s;
  const out = signature.slice();
  for (let i = 0; i < 32; i++)
    out[63 - i] = Number((s >> BigInt(8 * i)) & 0xffn);
  return out;
}
