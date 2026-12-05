/**
 * grantAuthorize unit tests (plan-0025): authorization is purely cryptographic
 * (receipt MMR inclusion + signature against the owner-log receipt authority) and
 * makes NO SequencingQueue Durable Object call.
 *
 * Grants are -01 transparent statements (protocol ADR-0072 D3, D5): the
 * fields at -65538, their inner hash as the payload and entry-digest, and
 * one receipt of inclusion at 394 whose ts-leaf-data carries the
 * idtimestamp. Each one is encoded, then decoded the way the route decodes
 * it, so the round trip at 394 is under test too.
 *
 * The "rejects a receipt that proves a different grant" case is the security gate:
 * it proves the receipt→grant binding is load-bearing, so the previously redundant
 * queue inclusion check was safe to remove.
 */

import {
  decodeCborDeterministic,
  encodeCborDeterministic,
  type ParsedVerifyKey,
} from "@forestrie/encoding";
import { ReceiptRefusal } from "@forestrie/receipt-verify";
import { beforeAll, describe, expect, it } from "vitest";

import {
  grantAuthorize,
  grantAuthorizeDetailed,
} from "../src/scrapi/auth-grant.js";
import { TrustRootUnresolvedError } from "../src/env/receipt-authority-resolver.js";
import type { Grant } from "../src/grant/grant.js";
import type { GrantResult } from "../src/grant/grant-result.js";
import { grantCommitmentHashFromGrant } from "../src/grant/grant-commitment.js";
import { decodeTransparentStatement } from "../src/grant/transparent-statement.js";
import { uuidToBytes } from "../src/grant/uuid-bytes.js";
import { encodeCustodianProfileForestrieGrant } from "./helpers/custodian-transparent-grant.js";
import { inclusionReceipt } from "./helpers/grant-receipt-01.js";

let sealer: CryptoKeyPair;
let owner: CryptoKeyPair;

beforeAll(async () => {
  const gen = async () =>
    (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
  sealer = await gen();
  owner = await gen();
});

const IDTIMESTAMP = 0x0707070707070707n;
const KID = new Uint8Array(16).fill(0x16);

function grantWithData(grantData: Uint8Array): Grant {
  return {
    logId: uuidToBytes("550e8400-e29b-41d4-a716-446655440000"),
    ownerLogId: uuidToBytes("660e8400-e29b-41d4-a716-446655440001"),
    grant: new Uint8Array(8),
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

/** A lone-leaf receipt for `grant`, signed by the sealer. */
async function receiptFor(grant: Grant): Promise<Uint8Array> {
  const { receipt } = await inclusionReceipt({
    signer: sealer.privateKey,
    entryDigest: await grantCommitmentHashFromGrant(grant),
    idtimestamp: IDTIMESTAMP,
  });
  return receipt;
}

/** `grant` as a transparent statement carrying `receipt`, decoded. */
async function completed(
  grant: Grant,
  receipt?: Uint8Array,
): Promise<GrantResult> {
  return decodeTransparentStatement(
    await encodeCustodianProfileForestrieGrant(
      grant,
      owner.privateKey,
      KID,
      receipt,
    ),
  );
}

/** The grant's COSE_Sign1 as an editable array (unprotected a Map). */
async function grantArray(grant: Grant, receipt?: Uint8Array) {
  return decodeCborDeterministic(
    await encodeCustodianProfileForestrieGrant(
      grant,
      owner.privateKey,
      KID,
      receipt,
    ),
  ) as [Uint8Array, Map<number, unknown>, Uint8Array, Uint8Array];
}

const resolveToSealer = () => async (): Promise<ParsedVerifyKey[]> => [
  sealer.publicKey,
];

describe("Forestrie-Grant decode (ADR-0072 D3, D5)", () => {
  it("round-trips a grant and its one receipt at 394", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const receipt = await receiptFor(grant);
    const result = await completed(grant, receipt);
    expect(result.grant).toEqual(grant);
    expect(result.receipt).toEqual(receipt);
    expect(result.entryDigest).toEqual(
      await grantCommitmentHashFromGrant(grant),
    );
  });

  it("decodes a grant not yet sequenced, with no receipt", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    expect((await completed(grant)).receipt).toBeUndefined();
  });

  it.each([
    ["two receipts", (r: Uint8Array) => [r, r]],
    ["a receipt and a non-receipt element", (r: Uint8Array) => [r, 5]],
  ])("refuses %s at 394 (receipt_count)", async (_name, at394) => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const receipt = await receiptFor(grant);
    const arr = await grantArray(grant, receipt);
    arr[1].set(394, at394(receipt));
    await expect(
      decodeTransparentStatement(encodeCborDeterministic(arr)),
    ).rejects.toMatchObject({ reason: "receipt_count" });
  });

  it("refuses a payload that is not the fields' inner hash (grant_payload_mismatch)", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const arr = await grantArray(grant);
    arr[2] = new Uint8Array(32).fill(1);
    const refused = decodeTransparentStatement(encodeCborDeterministic(arr));
    await expect(refused).rejects.toBeInstanceOf(ReceiptRefusal);
    await expect(refused).rejects.toMatchObject({
      reason: "grant_payload_mismatch",
    });
  });
});

describe("grantAuthorize (receipt-only, no queue dependency)", () => {
  it("authorizes a grant with a valid receipt and makes no queue call", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(
      await completed(grant, await receiptFor(grant)),
      { enforceInclusion: true, resolveReceiptAuthority: resolveToSealer() },
    );
    expect(result).toBeNull();
  });

  it("rejects a receipt that proves a different grant/leaf (binding is load-bearing)", async () => {
    const grantA = grantWithData(new Uint8Array(64).fill(0xaa));
    const grantB = grantWithData(new Uint8Array(64).fill(0xbb));
    // Receipt is valid for grantA, but we present it to authorize grantB:
    // the leaf rebuilt from grantB reaches another peak, under which the
    // sealer's signature does not verify.
    const result = await grantAuthorizeDetailed(
      await completed(grantB, await receiptFor(grantA)),
      { enforceInclusion: true, resolveReceiptAuthority: resolveToSealer() },
    );
    expect(result).toMatchObject({
      ok: false,
      outcome: "signature-failed",
      reason: "signature_invalid",
    });
    expect((result as { response: Response }).response.status).toBe(403);
  });

  it("rejects a receipt signed by another key", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(
      await completed(grant, await receiptFor(grant)),
      {
        enforceInclusion: true,
        resolveReceiptAuthority: async () => [owner.publicKey],
      },
    );
    expect((result as Response).status).toBe(403);
  });

  it("rejects a -00 map-form receipt (receipt_malformed)", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const legacy = encodeCborDeterministic([
      encodeCborDeterministic(new Map([[1, -7]])),
      new Map<number, unknown>([
        [
          396,
          new Map<number, unknown>([
            [-1, [encodeCborDeterministic(new Map([[1, 0]]))]],
          ]),
        ],
      ]),
      null,
      new Uint8Array(64),
    ]);
    const result = await grantAuthorizeDetailed(
      await completed(grant, legacy),
      { enforceInclusion: true, resolveReceiptAuthority: resolveToSealer() },
    );
    expect(result).toMatchObject({
      ok: false,
      outcome: "inclusion-failed",
      reason: "receipt_malformed",
    });
  });

  it("skips authorization when enforceInclusion is false (pool-test escape hatch)", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(await completed(grant), {
      enforceInclusion: false,
    });
    expect(result).toBeNull();
  });

  it("rejects (403) when enforced and the receipt is missing", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(await completed(grant), {
      enforceInclusion: true,
      resolveReceiptAuthority: resolveToSealer(),
    });
    expect(result).not.toBeNull();
    expect((result as Response).status).toBe(403);
  });

  it("returns 503 when enforced but no receipt authority resolver is configured", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(
      await completed(grant, await receiptFor(grant)),
      { enforceInclusion: true },
    );
    expect(result).not.toBeNull();
    expect((result as Response).status).toBe(503);
  });

  // FOR-302: "no trust root resolvable" is transient, not a verification
  // failure — the server could not obtain the key to check the receipt (a
  // just-registered BYOK root that has not propagated). It must be 503 +
  // Retry-After so a legitimate caller retries, not a terminal 403.
  it("returns 503 + Retry-After when the trust root is unresolvable", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(
      await completed(grant, await receiptFor(grant)),
      {
        enforceInclusion: true,
        resolveReceiptAuthority: async () => {
          throw new TrustRootUnresolvedError("not propagated yet");
        },
      },
    );
    expect(result).not.toBeNull();
    expect((result as Response).status).toBe(503);
    expect((result as Response).headers.get("Retry-After")).toBe("5");
  });

  // The sibling case stays terminal: a trust root WAS found (resolver returns
  // an empty/no-key result), the receipt just did not verify. That is 403, and
  // softening it would tell a forger to retry.
  it("returns 403 when a trust root resolves but yields no verify keys", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xaa));
    const result = await grantAuthorize(
      await completed(grant, await receiptFor(grant)),
      { enforceInclusion: true, resolveReceiptAuthority: async () => null },
    );
    expect(result).not.toBeNull();
    expect((result as Response).status).toBe(403);
  });
});
