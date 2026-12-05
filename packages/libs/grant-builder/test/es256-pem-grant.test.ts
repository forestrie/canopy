import { describe, expect, it } from "vitest";
import {
  createPublicKey,
  generateKeyPairSync,
  verify as nodeVerify,
} from "node:crypto";
import {
  assertRootGrantTransparentStatement,
  base64ToBytes,
  bytesToForestrieGrantBase64,
  encodeGrantPayload,
  es256GrantData64FromPrivateKeyPem,
  grantPayloadInnerHash,
  mintEs256RootGrantWithBootstrapPem,
  signGrantPayloadWithEs256Pem,
  uuidToBytes,
  authLogBootstrapShapedFlags,
  type Grant,
} from "../src/index.js";

const ROOT_LOG_ID = "0198c1a2-3b4c-7d5e-8f60-718293a4b5c6";

function newEs256Pem(): string {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  return privateKey.export({ type: "pkcs8", format: "pem" }) as string;
}

describe("ES256 PEM grant assembly", () => {
  it("mints a root grant that passes the transparent statement assertion", () => {
    const pem = newEs256Pem();
    const key64 = es256GrantData64FromPrivateKeyPem(pem);
    expect(key64.length).toBe(64);

    const { grantBase64, grantData } = mintEs256RootGrantWithBootstrapPem({
      rootLogId: ROOT_LOG_ID,
      bootstrapKey64: key64,
      es256PrivateKeyPem: pem,
    });
    expect(grantData).toEqual(key64);
    expect(() =>
      assertRootGrantTransparentStatement(grantBase64),
    ).not.toThrow();
  });

  it("rejects a PEM whose public key differs from the on-chain bootstrap key", () => {
    const pem = newEs256Pem();
    const otherKey64 = es256GrantData64FromPrivateKeyPem(newEs256Pem());
    expect(() =>
      mintEs256RootGrantWithBootstrapPem({
        rootLogId: ROOT_LOG_ID,
        bootstrapKey64: otherKey64,
        es256PrivateKeyPem: pem,
      }),
    ).toThrow(/does not match the on-chain bootstrapConfig/);
  });

  it("signGrantPayloadWithEs256Pem emits the Custodian profile shape", () => {
    const pem = newEs256Pem();
    const id16 = uuidToBytes(ROOT_LOG_ID);
    const grant: Grant = {
      logId: id16,
      ownerLogId: id16,
      grant: authLogBootstrapShapedFlags(),
      maxHeight: 0,
      minGrowth: 0,
      grantData: es256GrantData64FromPrivateKeyPem(pem),
    };
    const sign1 = signGrantPayloadWithEs256Pem(encodeGrantPayload(grant), pem);
    const b64 = bytesToForestrieGrantBase64(sign1);
    expect(base64ToBytes(b64)).toEqual(sign1);
    expect(() => assertRootGrantTransparentStatement(b64)).not.toThrow();
  });
});

// The bytes, pinned around the one random part, the signature: the Sign1
// layout, and a Sig_structure written out in full that the signature
// verifies over. A writer change shows here.
describe("ES256 grant Sign1 and Sig_structure bytes", () => {
  it("are the Custodian profile's, byte for byte", () => {
    const pem = newEs256Pem();
    const id16 = uuidToBytes(ROOT_LOG_ID);
    const fields = encodeGrantPayload({
      logId: id16,
      ownerLogId: id16,
      grant: authLogBootstrapShapedFlags(),
      maxHeight: 0,
      minGrowth: 0,
      grantData: es256GrantData64FromPrivateKeyPem(pem),
    });
    const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    const inner = hex(grantPayloadInnerHash(fields));
    const sign1 = signGrantPayloadWithEs256Pem(fields, pem);
    const sig = sign1.subarray(sign1.length - 64);
    expect(hex(sign1)).toBe(
      "84" +
        "43a10126" +
        "a13a00010001" +
        "58" +
        fields.length.toString(16) +
        hex(fields) +
        "5820" +
        inner +
        "5840" +
        hex(sig),
    );
    const sigStructure = Buffer.from(
      "84" + "6a5369676e617475726531" + "43a10126" + "40" + "5820" + inner,
      "hex",
    );
    expect(
      nodeVerify(
        "sha256",
        sigStructure,
        { key: createPublicKey(pem), dsaEncoding: "ieee-p1363" },
        sig,
      ),
    ).toBe(true);
  });
});
