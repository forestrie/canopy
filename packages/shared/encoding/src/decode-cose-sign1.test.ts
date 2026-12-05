/**
 * The one strict COSE_Sign1 reader (RFC 9052 §4.2): exactly four elements,
 * tag 18 or none (never tag 98, COSE_Sign), a byte-string protected header,
 * a map unprotected header, a nil or byte-string payload and a byte-string
 * signature. Matches go-cose and arbor, and the protocol reference
 * `parse_cose_sign1` in `scripts/check-vectors.py`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CborDecodeError } from "./decode-cbor-deterministic.js";
import {
  type DecodeCoseSign1Options,
  decodeCoseSign1,
  readCoseSign1,
} from "./decode-cose-sign1.js";
import { hexToBytes } from "./hex-test.js";
import { mergeUnprotectedIntoCoseSign1 } from "./merge-cose-sign1-unprotected.js";
import { signCoseSign1Statement } from "./sign-cose-sign1-statement.js";
import {
  COSE_ALG_ES256,
  type ParsedEcPublicKey,
  verifyCoseSign1WithParsedKey,
} from "./verify-cose-sign1.js";
import {
  parseRegistrarKeyXY,
  verifyDelegateKeyVoucher,
} from "./verify-delegate-key-voucher.js";

// [h'a10126', {4: h'ab'}, h'7061', h'5167']: protected {1: -7}.
const BODY = "8443a10126a10441ab427061425167";
const DETACHED = "8443a10126a0f6425167";

/** A COSE_Sign1 re-encoded as an array of five: `85 … 00`. */
function asFive(sign1Hex: string): string {
  if (!sign1Hex.startsWith("84")) throw new Error("not an untagged array(4)");
  return `85${sign1Hex.slice(2)}00`;
}

describe("readCoseSign1 / decodeCoseSign1", () => {
  it.each<[string, string, DecodeCoseSign1Options | undefined]>([
    ["untagged", BODY, undefined],
    ["tag 18", `d2${BODY}`, undefined],
    ["tag 18 where required", `d2${BODY}`, { tag: "required" }],
    ["untagged where tags are forbidden", BODY, { tag: "forbidden" }],
  ])("accepts %s", (_name, hex, opts) => {
    const got = readCoseSign1(hexToBytes(hex), opts);
    expect(got.protectedBstr).toEqual(hexToBytes("a10126"));
    expect(got.unprotected).toEqual(new Map([[4, hexToBytes("ab")]]));
    expect(got.payloadBstr).toEqual(hexToBytes("7061"));
    expect(got.detached).toBe(false);
    expect(got.signature).toEqual(hexToBytes("5167"));
    expect(decodeCoseSign1(hexToBytes(hex), opts)).toEqual(got);
  });

  it("reads a nil payload as detached, with an empty payloadBstr", () => {
    const got = readCoseSign1(hexToBytes(DETACHED));
    expect(got.detached).toBe(true);
    expect(got.payloadBstr).toEqual(new Uint8Array(0));
    expect(got.unprotected).toEqual(new Map());
  });

  it.each<[string, string, DecodeCoseSign1Options | undefined, RegExp]>([
    // F1: a fifth element is not signed, so it would make the bytes malleable.
    ["an array of five", asFive(BODY), undefined, /array of four/],
    ["a tagged array of five", `d2${asFive(BODY)}`, undefined, /array of four/],
    ["an array of three", "8343a10126a0425167", undefined, /array of four/],
    // F2: tag 98 is COSE_Sign, a different structure.
    ["tag 98 (COSE_Sign)", `d862${BODY}`, undefined, /tag 98/],
    [
      "tag 98 where tag 18 is required",
      `d862${BODY}`,
      { tag: "required" },
      /tag 98/,
    ],
    [
      "an untagged Sign1 where tag 18 is required",
      BODY,
      { tag: "required" },
      /not tag 18/,
    ],
    [
      "tag 18 where tags are forbidden",
      `d2${BODY}`,
      { tag: "forbidden" },
      /untagged/,
    ],
    [
      "a text protected header",
      "84626162a0f6425167",
      undefined,
      /protected header/,
    ],
    [
      "an array unprotected header",
      "8443a1012680f6425167",
      undefined,
      /unprotected header/,
    ],
    ["a text payload", "8443a10126a0627061425167", undefined, /payload/],
    ["an undefined payload", "8443a10126a0f7425167", undefined, /payload/],
    ["a text signature", "8443a10126a0f6625167", undefined, /signature/],
    ["a map", "a0", undefined, /array of four/],
  ])("refuses %s", (_name, hex, opts, reason) => {
    expect(() => readCoseSign1(hexToBytes(hex), opts)).toThrow(reason);
    expect(decodeCoseSign1(hexToBytes(hex), opts)).toBeNull();
  });

  it("throws CborDecodeError for bytes that are not deterministic CBOR", () => {
    expect(() => readCoseSign1(hexToBytes(`${BODY}00`))).toThrow(
      CborDecodeError,
    );
    expect(decodeCoseSign1(hexToBytes(`${BODY}00`))).toBeNull();
  });
});

interface VoucherVector {
  registrar: { public_key_xy_hex: string };
  vouchers: Array<{
    voucher_hex: string;
    claims: { sealer_id: string; epoch: number; public_key_cose_hex: string };
    cases: Array<{ now: number; result: string }>;
  }>;
}

describe("a re-encoded delegate-key voucher (F1, F2)", () => {
  const v = JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "testdata",
        "delegate-key-voucher.json",
      ),
      "utf8",
    ),
  ) as VoucherVector;
  const registrar = parseRegistrarKeyXY(
    hexToBytes(v.registrar.public_key_xy_hex),
  )!;
  const e = v.vouchers[0]!;
  const now = e.cases.find((c) => c.result === "ok")!.now;
  const claims = {
    sealerId: e.claims.sealer_id,
    epoch: e.claims.epoch,
    publicKey: hexToBytes(e.claims.public_key_cose_hex),
  };

  it("verifies as vendored", async () => {
    const got = await verifyDelegateKeyVoucher(
      hexToBytes(e.voucher_hex),
      registrar,
      claims,
      now,
    );
    expect(got.ok).toBe(true);
  });

  it.each([
    ["as an array of five", asFive(e.voucher_hex)],
    ["under tag 98", `d862${e.voucher_hex}`],
  ])("is refused %s", async (_name, hex) => {
    const got = await verifyDelegateKeyVoucher(
      hexToBytes(hex),
      registrar,
      claims,
      now,
    );
    expect(got).toEqual({ ok: false, reason: "signature" });
  });
});

describe("a re-encoded custodian-style grant (F1, F2)", () => {
  /** Signed over a digest payload, its grant map at unprotected -65538. */
  async function signedGrant(): Promise<{
    grant: Uint8Array;
    key: ParsedEcPublicKey;
  }> {
    const kp = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const raw = new Uint8Array(
      await crypto.subtle.exportKey("raw", kp.publicKey),
    );
    const signed = await signCoseSign1Statement(
      new Uint8Array(32).fill(7),
      new Uint8Array([0xab]),
      kp.privateKey,
      { alg: COSE_ALG_ES256 },
    );
    const grant = mergeUnprotectedIntoCoseSign1(
      signed,
      new Map([[-65538, new Map([[1, new Uint8Array(16)]])]]),
    );
    return {
      grant,
      key: { x: raw.slice(1, 33), y: raw.slice(33, 65), curve: "P-256" },
    };
  }

  it.each([
    ["as an array of five", asFive],
    ["under tag 98", (hex: string) => `d862${hex}`],
  ])("is refused %s", async (_name, reencode) => {
    const { grant, key } = await signedGrant();
    expect(await verifyCoseSign1WithParsedKey(grant, key)).toBe(true);
    const hex = Buffer.from(grant).toString("hex");
    const bytes = hexToBytes(reencode(hex));
    expect(decodeCoseSign1(bytes)).toBeNull();
    expect(await verifyCoseSign1WithParsedKey(bytes, key)).toBe(false);
  });
});
