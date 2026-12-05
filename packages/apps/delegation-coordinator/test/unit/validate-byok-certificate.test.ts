import {
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { describe, expect, it } from "vitest";
import {
  ByokCertificateValidationError,
  validateByokDelegationCertificate,
} from "../../src/validate-byok-certificate.js";
import {
  buildTestByokMaterial,
  generateTestRootKeyPair,
  testDelegatedCoseKey,
} from "./byok-material-fixture.js";

describe("validateByokDelegationCertificate submit timestamps", () => {
  const logHex32 = "0123456789abcdef0123456789abcdef";
  const delegatedPublicKey = testDelegatedCoseKey(7);

  it("rejects when submit expiresAt does not match certificate payload", async () => {
    const rootKeyPair = await generateTestRootKeyPair();
    const { certificate, issuedAt, expiresAt, x, y } =
      await buildTestByokMaterial({
        rootKeyPair,
        logIdHex32: logHex32,
        mmrStart: 1,
        mmrEnd: 8,
        delegatedPublicKey,
      });

    await expect(
      validateByokDelegationCertificate({
        logIdHex32: logHex32,
        mmrStart: 1n,
        mmrEnd: 8n,
        delegatedPublicKey,
        certificate,
        issuedAt,
        expiresAt: expiresAt + 86_400,
        publicRoot: { alg: "ES256", x, y },
      }),
    ).rejects.toMatchObject({
      name: "ByokCertificateValidationError",
      message: expect.stringContaining("expiresAt"),
    });
  });

  it("accepts when submit timestamps match certificate payload", async () => {
    const rootKeyPair = await generateTestRootKeyPair();
    const { certificate, issuedAt, expiresAt, x, y } =
      await buildTestByokMaterial({
        rootKeyPair,
        logIdHex32: logHex32,
        mmrStart: 1,
        mmrEnd: 8,
        delegatedPublicKey,
      });

    await expect(
      validateByokDelegationCertificate({
        logIdHex32: logHex32,
        mmrStart: 1n,
        mmrEnd: 8n,
        delegatedPublicKey,
        certificate,
        issuedAt,
        expiresAt,
        publicRoot: { alg: "ES256", x, y },
      }),
    ).resolves.toBeUndefined();
  });

  // V42: a text key is refused in a payload map, so "1" cannot stand in
  // for the log id label 1.
  it("rejects a payload with a text key as a validation error", async () => {
    const rootKeyPair = await generateTestRootKeyPair();
    const { certificate, issuedAt, expiresAt, x, y } =
      await buildTestByokMaterial({
        rootKeyPair,
        logIdHex32: logHex32,
        mmrStart: 1,
        mmrEnd: 8,
        delegatedPublicKey,
      });
    const [p, u, payload, sig] = decodeCborDeterministic(
      certificate,
    ) as unknown[];
    const payloadMap = decodeCborDeterministic(payload as Uint8Array) as Map<
      unknown,
      unknown
    >;
    payloadMap.set("1", logHex32);
    const textKeyed = encodeCborDeterministic([
      p,
      u,
      encodeCborDeterministic(payloadMap),
      sig,
    ]);

    await expect(
      validateByokDelegationCertificate({
        logIdHex32: logHex32,
        mmrStart: 1n,
        mmrEnd: 8n,
        delegatedPublicKey,
        certificate: textKeyed,
        issuedAt,
        expiresAt,
        publicRoot: { alg: "ES256", x, y },
      }),
    ).rejects.toMatchObject({
      name: "ByokCertificateValidationError",
      message: expect.stringContaining("not an integer"),
    });
  });
});
