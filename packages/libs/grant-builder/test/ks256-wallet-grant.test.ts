import { describe, expect, it } from "vitest";
import {
  assertRootGrantTransparentStatement,
  base64ToBytes,
  dataLogCreateExtendFlags,
  encodeGrantPayload,
  grantPayloadInnerHash,
  ks256AddressFromPrivateKeyHex,
  mintKs256RootGrantWithWalletKey,
  randomKs256PrivateKeyHex,
  signGrantPayloadWithKs256Wallet,
  signGrantWithKs256WalletKey,
  uuidToBytes,
  verifyKs256GrantStatement,
  type Grant,
} from "../src/index.js";

const ROOT_LOG_ID = "0198c1a2-3b4c-7d5e-8f60-718293a4b5c6";

describe("KS256 wallet grant assembly", () => {
  it("mints a root grant that verifies via ecrecover", () => {
    const sk = randomKs256PrivateKeyHex();
    const address = ks256AddressFromPrivateKeyHex(sk);
    expect(address.length).toBe(20);

    const { grantBase64, grantData } = mintKs256RootGrantWithWalletKey({
      rootLogId: ROOT_LOG_ID,
      bootstrapAddress20: address,
      ks256PrivateKeyHex: sk,
    });
    expect(grantData).toEqual(address);
    expect(() =>
      assertRootGrantTransparentStatement(grantBase64),
    ).not.toThrow();
    expect(verifyKs256GrantStatement(base64ToBytes(grantBase64), address)).toBe(
      true,
    );
  });

  it("rejects a private key that does not match the bootstrap address", () => {
    const sk = randomKs256PrivateKeyHex();
    const otherAddress = ks256AddressFromPrivateKeyHex(
      randomKs256PrivateKeyHex(),
    );
    expect(() =>
      mintKs256RootGrantWithWalletKey({
        rootLogId: ROOT_LOG_ID,
        bootstrapAddress20: otherAddress,
        ks256PrivateKeyHex: sk,
      }),
    ).toThrow(/does not match on-chain bootstrapConfig/);
  });

  it("signGrantWithKs256WalletKey verifies against the wallet address only", () => {
    const sk = randomKs256PrivateKeyHex();
    const address = ks256AddressFromPrivateKeyHex(sk);
    const id16 = uuidToBytes(ROOT_LOG_ID);
    const grant: Grant = {
      logId: id16,
      ownerLogId: id16,
      grant: dataLogCreateExtendFlags(),
      maxHeight: 0,
      minGrowth: 0,
      grantData: address,
    };
    const b64 = signGrantWithKs256WalletKey(grant, sk);
    const sign1 = base64ToBytes(b64);
    expect(verifyKs256GrantStatement(sign1, address)).toBe(true);
    const stranger = ks256AddressFromPrivateKeyHex(randomKs256PrivateKeyHex());
    expect(verifyKs256GrantStatement(sign1, stranger)).toBe(false);
  });
});

// The Sign1 bytes, pinned: KS256 signing is deterministic (RFC 6979), so a
// fixed key and grant give one byte string. A writer change shows here.
describe("KS256 grant Sign1 bytes", () => {
  const sk = "11".repeat(32);
  const id16 = uuidToBytes(ROOT_LOG_ID);
  const fields = encodeGrantPayload({
    logId: id16,
    ownerLogId: id16,
    grant: dataLogCreateExtendFlags(),
    maxHeight: 0,
    minGrowth: 0,
    grantData: ks256AddressFromPrivateKeyHex(sk),
  });
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  const GOLDEN =
    "8447a1013a00010106a13a00010001586ba6015820000000000000000000000000000000000198c1a23b4c7d5e8f60718293a4b5c6025820000000000000000000000000000000000198c1a23b4c7d5e8f60718293a4b5c60348000000030000000204000500065419e7e376e7c213b7e7e7e46cc70a5dd086daff2a582004e7b43073071304510e79f60ffa9fb9e6fc8370a83644296ba3642d67e30af458416c6ceb05ac115f85281f5e2747619ca27713182361b689a0461346851362a582485afde44cf77a206482266ab1da0a4ad6bda564cab13b74f34d41c3e0270e2001";

  it("is 84 ‖ bstr({1: -65799}) ‖ {-65538: fields} ‖ bstr(inner hash) ‖ bstr(sig)", () => {
    const sign1 = signGrantPayloadWithKs256Wallet(fields, sk);
    const sig = sign1.subarray(sign1.length - 65);
    expect(hex(sign1)).toBe(
      "84" +
        "47a1013a00010106" +
        "a13a00010001" +
        "58" +
        fields.length.toString(16) +
        hex(fields) +
        "5820" +
        hex(grantPayloadInnerHash(fields)) +
        "5841" +
        hex(sig),
    );
    expect(hex(sign1)).toBe(GOLDEN);
  });
});
