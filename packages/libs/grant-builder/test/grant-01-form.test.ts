/**
 * Grants in the -01 form (protocol ADR-0072 D3, D5): the COSE payload is
 * the inner hash of the grant's fields, which is the grant's entry-digest,
 * and the unprotected header carries the fields at -65538 and nothing else
 * (-65537 is retired; a sequenced grant's receipt rides at 394).
 *
 * The inner hash is checked against the protocol's `accept/grant-one-receipt`
 * vector, whose entry-digest is that hash.
 */

import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CborTag,
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { sha256 } from "@noble/hashes/sha256";
import {
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
  assertCustodianProfileTransparentStatement,
  assertRootGrantTransparentStatement,
  authLogBootstrapShapedFlags,
  bytesToForestrieGrantBase64,
  encodeGrantPayloadV0Canonical,
  es256GrantData64FromPrivateKeyPem,
  grantPayloadInnerHash,
  ks256AddressFromPrivateKeyHex,
  randomKs256PrivateKeyHex,
  signGrantPayloadWithEs256Pem,
  signGrantPayloadWithKs256Wallet,
  uuidToBytes,
  type Grant,
} from "../src/index.js";
import vectors from "../../../merklelog/test/testdata/mmr-profile-01.json";

function hex(s: string): Uint8Array {
  return new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)));
}

function sign1Of(bytes: Uint8Array): unknown[] {
  let decoded = decodeCborDeterministic(bytes);
  if (decoded instanceof CborTag) decoded = decoded.value;
  return decoded as unknown[];
}

function grantFor(grantData: Uint8Array): Grant {
  const id16 = uuidToBytes("0198c1a2-3b4c-7d5e-8f60-718293a4b5c6");
  return {
    logId: id16,
    ownerLogId: id16,
    grant: authLogBootstrapShapedFlags(),
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

describe("grantPayloadInnerHash (ADR-0072 D3)", () => {
  it("is the entry-digest of the protocol's accept/grant-one-receipt vector", () => {
    const row = vectors.transparent_statements.find(
      (t) => t.name === "accept/grant-one-receipt",
    )!;
    const unprotected = sign1Of(hex(row.transparent_statement_hex))[1] as Map<
      number,
      unknown
    >;
    const fields = unprotected.get(HEADER_FORESTRIE_GRANT_V0) as Uint8Array;
    expect(grantPayloadInnerHash(fields)).toEqual(
      hex(row.expect.entry_digest_hex!),
    );
  });

  it("refuses bytes that are not the six grant fields", () => {
    expect(() => grantPayloadInnerHash(new Uint8Array([0xa0]))).toThrow(
      /keys 1 to 6/,
    );
  });

  it("refuses bytes that are not deterministic CBOR as grant_payload_mismatch", () => {
    expect(() => grantPayloadInnerHash(new Uint8Array([0xa1]))).toThrow(
      /^grant_payload_mismatch/,
    );
  });
});

// CBOR review finding F5 (plan decision V43): a log id is a 16-byte UUID
// left-padded to 32 with zeros. A grant pre-image beginning 0x00… is what
// keeps it apart from a statement's data-hash input, which begins d2 84
// (ADR-0072 D3), so a non-zero high half is refused, as receipt-verify's
// grantFieldsInnerHash refuses it.
describe("log ids at keys 1 and 2 are left-padded UUIDs (F5)", () => {
  const UUID = uuidToBytes("0198c1a2-3b4c-7d5e-8f60-718293a4b5c6");

  /** A 32-byte wire log id: `high` over the zero high half, then `low`. */
  function wireLogId(high: [number, number][], low = UUID): Uint8Array {
    const out = new Uint8Array(32);
    for (const [i, b] of high) out[i] = b;
    out.set(low, 16);
    return out;
  }

  /** The grant's payload form, keys 1 and 2 written as given. */
  function fieldsWith(logId: Uint8Array, ownerLogId: Uint8Array): Uint8Array {
    return encodeCborDeterministic(
      new Map<number, unknown>([
        [1, logId],
        [2, ownerLogId],
        [3, authLogBootstrapShapedFlags()],
        [4, 0],
        [5, 0],
        [6, new Uint8Array(64).fill(7)],
      ]),
    );
  }

  const padded = wireLogId([]);
  const refused: [string, Uint8Array][] = [
    ["a high byte 01", wireLogId([[0, 0x01]])],
    ["byte 15 set", wireLogId([[15, 0x01]])],
    [
      "a log id beginning d2 84",
      wireLogId([
        [0, 0xd2],
        [1, 0x84],
      ]),
    ],
  ];

  describe.each([
    ["key 1 (logId)", (id: Uint8Array) => fieldsWith(id, padded)],
    ["key 2 (ownerLogId)", (id: Uint8Array) => fieldsWith(padded, id)],
  ])("%s", (_k, fields) => {
    it.each(refused)(
      "refuses %s with grant_payload_mismatch, to hash or to sign",
      (_n, id) => {
        const { privateKey } = generateKeyPairSync("ec", {
          namedCurve: "P-256",
        });
        const pem = privateKey.export({
          type: "pkcs8",
          format: "pem",
        }) as string;
        expect(() => grantPayloadInnerHash(fields(id))).toThrow(
          /grant_payload_mismatch/,
        );
        expect(() => signGrantPayloadWithEs256Pem(fields(id), pem)).toThrow(
          /grant_payload_mismatch/,
        );
        expect(() =>
          signGrantPayloadWithKs256Wallet(
            fields(id),
            randomKs256PrivateKeyHex(),
          ),
        ).toThrow(/grant_payload_mismatch/);
      },
    );
  });

  it("accepts an all-zero high half under a UUID beginning ff", () => {
    const ff = UUID.slice();
    ff[0] = 0xff;
    const id = wireLogId([], ff);
    const fields = fieldsWith(id, id);
    const preimage = new Uint8Array([
      ...id,
      ...new Uint8Array(24),
      ...authLogBootstrapShapedFlags(),
      ...new Uint8Array(8),
      ...new Uint8Array(8),
      ...id,
      ...new Uint8Array(64).fill(7),
    ]);
    expect(grantPayloadInnerHash(fields)).toEqual(sha256(preimage));
    const key = randomKs256PrivateKeyHex();
    const [, , payload] = sign1Of(
      signGrantPayloadWithKs256Wallet(fields, key),
    ) as [Uint8Array, Map<number, unknown>, Uint8Array];
    expect(payload).toEqual(sha256(preimage));
  });
});

describe("signed grants carry the inner hash and only -65538", () => {
  it("ES256", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const fields = encodeGrantPayloadV0Canonical(
      grantFor(es256GrantData64FromPrivateKeyPem(pem)),
    );
    const [, unprotected, payload] = sign1Of(
      signGrantPayloadWithEs256Pem(fields, pem),
    ) as [Uint8Array, Map<number, unknown>, Uint8Array];
    expect(payload).toEqual(grantPayloadInnerHash(fields));
    expect([...unprotected.keys()]).toEqual([HEADER_FORESTRIE_GRANT_V0]);
    expect(unprotected.get(HEADER_FORESTRIE_GRANT_V0)).toEqual(fields);
  });

  it("KS256", () => {
    const key = randomKs256PrivateKeyHex();
    const fields = encodeGrantPayloadV0Canonical(
      grantFor(ks256AddressFromPrivateKeyHex(key)),
    );
    const [, unprotected, payload] = sign1Of(
      signGrantPayloadWithKs256Wallet(fields, key),
    ) as [Uint8Array, Map<number, unknown>, Uint8Array];
    expect(payload).toEqual(grantPayloadInnerHash(fields));
    expect([...unprotected.keys()]).toEqual([HEADER_FORESTRIE_GRANT_V0]);
  });

  it("names the receipts label 394", () => {
    expect(HEADER_RECEIPTS).toBe(394);
  });
});

describe("transparent statement assertions hold the -01 form", () => {
  function es256Grant(): { fields: Uint8Array; sign1: unknown[] } {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const fields = encodeGrantPayloadV0Canonical(
      grantFor(es256GrantData64FromPrivateKeyPem(pem)),
    );
    return {
      fields,
      sign1: sign1Of(signGrantPayloadWithEs256Pem(fields, pem)),
    };
  }
  const asserts = [
    assertCustodianProfileTransparentStatement,
    assertRootGrantTransparentStatement,
  ];

  it("accepts a signed -01 grant", () => {
    const { sign1 } = es256Grant();
    const b64 = bytesToForestrieGrantBase64(encodeCborDeterministic(sign1));
    for (const assert of asserts) expect(() => assert(b64)).not.toThrow();
  });

  it("refuses a payload that is SHA-256 of the fields, not their inner hash", () => {
    const { fields, sign1 } = es256Grant();
    sign1[2] = sha256(fields);
    const b64 = bytesToForestrieGrantBase64(encodeCborDeterministic(sign1));
    for (const assert of asserts)
      expect(() => assert(b64)).toThrow(/inner hash/);
  });

  it("refuses a grant carrying -65537", () => {
    const { sign1 } = es256Grant();
    (sign1[1] as Map<number, unknown>).set(-65537, new Uint8Array(8));
    const b64 = bytesToForestrieGrantBase64(encodeCborDeterministic(sign1));
    for (const assert of asserts) expect(() => assert(b64)).toThrow(/-65537/);
  });
});
