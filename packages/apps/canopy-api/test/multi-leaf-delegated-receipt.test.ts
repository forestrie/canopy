/**
 * A delegated -01 grant receipt at mmrIndex 1 (a non-empty inclusion path):
 * the receipt carries a label-1000 delegation certificate and is signed by
 * the delegated key over the peak the grant's leaf reaches (protocol
 * ADR-0072 D1, D10). The resolver chains the certificate to the owner
 * log's custody root.
 *
 * Distinguishes:
 * - happy path with cert and the true sibling → ok
 * - (A) missing delegation certificate → signature-failed
 * - (B) a sibling that reaches another peak → signature-failed
 */

import { encodeTsLeafData, includedPeak } from "@forestrie/receipt-verify";
import { importEs256PublicKeyFromGrantDataXy64 } from "../src/scrapi/custodian-grant.js";
import { grantAuthorizeDetailed } from "../src/scrapi/auth-grant.js";
import type { Grant } from "../src/grant/grant.js";
import { grantCommitmentHashFromGrant } from "../src/grant/grant-commitment.js";
import { resolveReceiptVerifyKey } from "../src/grant/delegation-verify.js";
import { decodeTransparentStatement } from "../src/grant/transparent-statement.js";
import { uuidToBytes } from "../src/grant/uuid-bytes.js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildDelegationCert,
  generateP256KeyPair,
} from "./helpers/delegated-receipt-fixtures.js";
import { encodeCustodianProfileForestrieGrant } from "./helpers/custodian-transparent-grant.js";
import {
  inclusionReceipt,
  RECEIPT_PROTECTED_HEADER,
} from "./helpers/grant-receipt-01.js";

const IDTIMESTAMP_LEAF1 = 0x0202020202020202n;
const OWNER_LOG_ID = "660e8400-e29b-41d4-a716-446655440001";

let custodyRoot: CryptoKeyPair;
let delegated: CryptoKeyPair;
let custodyVerifyKey: CryptoKey;
let delegationCert: Uint8Array;
/** The node value at index 0, the sibling on leaf 1's path. */
const leaf0Value = new Uint8Array(32).fill(0x10);

beforeAll(async () => {
  custodyRoot = await generateP256KeyPair();
  delegated = await generateP256KeyPair();
  const custodyRaw = new Uint8Array(
    (await crypto.subtle.exportKey(
      "raw",
      custodyRoot.publicKey,
    )) as ArrayBuffer,
  );
  custodyVerifyKey = await importEs256PublicKeyFromGrantDataXy64(
    custodyRaw.slice(1),
  );
  const delegatedRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", delegated.publicKey)) as ArrayBuffer,
  );
  delegationCert = await buildDelegationCert(custodyRoot, delegatedRaw);
});

function grantWithData(grantData: Uint8Array): Grant {
  const owner = uuidToBytes(OWNER_LOG_ID);
  return {
    logId: owner,
    ownerLogId: owner,
    grant: new Uint8Array(8),
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

async function authorize(grant: Grant, receipt: Uint8Array) {
  const grantResult = await decodeTransparentStatement(
    await encodeCustodianProfileForestrieGrant(
      grant,
      custodyRoot.privateKey,
      new Uint8Array(16).fill(0x42),
      receipt,
    ),
  );
  return grantAuthorizeDetailed(grantResult, {
    enforceInclusion: true,
    resolveReceiptAuthority: async (_owner, receiptCbor) =>
      (await resolveReceiptVerifyKey(receiptCbor, custodyVerifyKey))
        ?.verifyKeys ?? null,
  });
}

describe("multi-leaf delegated -01 receipt (mmrIndex=1)", () => {
  it("grantAuthorize accepts it with the delegation cert", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xbb));
    const { receipt } = await inclusionReceipt({
      signer: delegated.privateKey,
      entryDigest: await grantCommitmentHashFromGrant(grant),
      idtimestamp: IDTIMESTAMP_LEAF1,
      mmrIndex: 1n,
      path: [leaf0Value],
      delegationCert,
    });
    expect(await authorize(grant, receipt)).toEqual({ ok: true });
  });

  it("the peak is the go-merklelog node H(pos=3 || leaf0 || leaf1) (non-circular)", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xbb));
    const entryDigest = await grantCommitmentHashFromGrant(grant);
    const tsLeafData = encodeTsLeafData(IDTIMESTAMP_LEAF1);
    // leaf1 = H(0x00 || pos=2 || H(ts-leaf-data) || entry-digest) (D1).
    const leaf1 = await sha256(
      new Uint8Array([0x00]),
      u64Be(2n),
      await sha256(tsLeafData),
      entryDigest,
    );
    const expected = await sha256(u64Be(3n), leaf0Value, leaf1);
    const { peak } = await includedPeak(
      {
        protectedHeader: RECEIPT_PROTECTED_HEADER,
        extras: new Map(),
        proofs: [{ mmrIndex: 1n, path: [leaf0Value], tsLeafData }],
        payload: null,
        signature: new Uint8Array(64),
      },
      entryDigest,
    );
    expect(peak).toEqual(expected);
  });

  it("(A) fails signature when the delegation cert is omitted", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xbb));
    const { receipt } = await inclusionReceipt({
      signer: delegated.privateKey,
      entryDigest: await grantCommitmentHashFromGrant(grant),
      idtimestamp: IDTIMESTAMP_LEAF1,
      mmrIndex: 1n,
      path: [leaf0Value],
    });
    expect(await authorize(grant, receipt)).toMatchObject({
      ok: false,
      outcome: "signature-failed",
      hasDelegationCert: false,
    });
  });

  it("(B) fails signature when the path reaches another peak", async () => {
    const grant = grantWithData(new Uint8Array(64).fill(0xbb));
    const { receipt } = await inclusionReceipt({
      signer: delegated.privateKey,
      entryDigest: await grantCommitmentHashFromGrant(grant),
      idtimestamp: IDTIMESTAMP_LEAF1,
      mmrIndex: 1n,
      path: [leaf0Value],
      delegationCert,
    });
    // The same receipt presented for another grant at leaf 1.
    const other = grantWithData(new Uint8Array(64).fill(0xcc));
    expect(await authorize(other, receipt)).toMatchObject({
      ok: false,
      outcome: "signature-failed",
      hasDelegationCert: true,
    });
  });
});

function u64Be(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, false);
  return out;
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
}
