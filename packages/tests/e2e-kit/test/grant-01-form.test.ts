/**
 * The e2e kit builds -01 grants and expects -01 status ids (protocol
 * ADR-0072 D2, D3, D5): a Custodian-signed grant's payload is the inner
 * hash of its fields, sent as `payloadHash`, and carries only -65538; a
 * statement's status id is its entry-digest, the same tagged or untagged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { grantFieldsInnerHash } from "@forestrie/receipt-verify";
import {
  authLogBootstrapShapedFlags,
  encodeGrantPayloadV0Canonical,
  grantPayloadInnerHash,
  uuidToBytes,
} from "@forestrie/grant-builder";
import {
  mergeGrantHeadersIntoCustodianSign1,
  postCustodianSignGrantPayload,
} from "../src/wire/scrapi/custodian-grant.js";
import { entryDigestHex } from "../src/statement-sign-bytes.js";
import vectors from "../../../merklelog/test/testdata/mmr-profile-01.json";

function hex(s: string): Uint8Array {
  return new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)));
}

const id16 = uuidToBytes("0198c1a2-3b4c-7d5e-8f60-718293a4b5c6");
const fields = encodeGrantPayloadV0Canonical({
  logId: id16,
  ownerLogId: id16,
  grant: authLogBootstrapShapedFlags(),
  maxHeight: 0,
  minGrowth: 0,
  grantData: new Uint8Array(64).fill(4),
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Custodian grant signing (D3, D5)", () => {
  it("sends the fields' inner hash as payloadHash", async () => {
    let sent: unknown;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      sent = decodeCborDeterministic(new Uint8Array(init!.body as ArrayBuffer));
      return new Response(new Uint8Array([0x80]));
    });
    await postCustodianSignGrantPayload("https://c.test", "k", "t", fields);
    expect(sent).toEqual(
      new Map([["payloadHash", grantPayloadInnerHash(fields)]]),
    );
  });

  it("attaches only the fields at -65538", () => {
    const sign1 = encodeCborDeterministic([
      new Uint8Array([0xa1, 0x01, 0x26]),
      new Map(),
      grantPayloadInnerHash(fields),
      new Uint8Array(64),
    ]);
    const merged = decodeCborDeterministic(
      mergeGrantHeadersIntoCustodianSign1(sign1, fields),
    ) as [unknown, Map<number, unknown>];
    expect([...merged[1].keys()]).toEqual([-65538]);
  });
});

describe("entryDigestHex (D2)", () => {
  it("is the protocol's entry-digest, tagged and untagged alike", async () => {
    for (const name of ["accept/untagged", "accept/tagged"]) {
      const row = vectors.statements.find((s) => s.name === name)!;
      expect(await entryDigestHex(hex(row.statement_hex))).toBe(
        (row.expect as { entry_digest_hex: string }).entry_digest_hex,
      );
    }
  });
});

/**
 * CBOR review finding F5: the verifier's inner hash (receipt-verify) and
 * the signer's (grant-builder) read the fields through one core, so a
 * grant one refuses the other refuses (protocol ADR-0076).
 */
describe("one verdict from both inner hashes (F5)", () => {
  const withKey1 = (logId: Uint8Array): Uint8Array => {
    const m = new Map(decodeCborDeterministic(fields) as Map<number, unknown>);
    m.set(1, logId);
    return encodeCborDeterministic(m);
  };

  it("refuses key 1 = 01 ‖ 0¹⁵ ‖ uuid in both", async () => {
    const bad = withKey1(Uint8Array.from([1, ...new Uint8Array(15), ...id16]));
    expect(() => grantPayloadInnerHash(bad)).toThrow(/^grant_payload_mismatch/);
    await expect(grantFieldsInnerHash(bad)).rejects.toMatchObject({
      reason: "grant_payload_mismatch",
    });
  });

  it("hashes key 1 = 0¹⁶ ‖ uuid the same in both", async () => {
    const good = withKey1(Uint8Array.from([...new Uint8Array(16), ...id16]));
    expect(await grantFieldsInnerHash(good)).toEqual(
      grantPayloadInnerHash(good),
    );
  });
});
