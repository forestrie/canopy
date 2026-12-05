/**
 * Shape assertions for grant transparent statements in the -01 form
 * (protocol ADR-0072 D3, D5): a COSE Sign1 whose payload is the inner hash
 * of the grant's fields, the fields at unprotected header -65538, and no
 * -65537.
 */

import {
  COSE_ALG_ES256,
  COSE_ALG_KS256,
  extractAlgFromProtected,
  intKeyedMap,
  readCoseSign1,
  type DecodedCoseSign1,
} from "@forestrie/encoding";
import { base64ToBytes } from "./grant-base64.js";
import { grantPayloadInnerHash } from "./grant-inner-hash.js";
import { HEADER_FORESTRIE_GRANT_V0 } from "./transparent-statement.js";

/** The retired -00 idtimestamp label (D5). */
const RETIRED_HEADER_IDTIMESTAMP = -65537;

/**
 * Assert base64 body matches Custodian Forestrie-Grant wire: COSE Sign1, the
 * fields' inner hash as payload, unprotected -65538 carries grant v0 CBOR.
 */
export function assertCustodianProfileTransparentStatement(
  base64: string,
): void {
  const sign1 = untaggedSign1(base64);
  if (sign1.payloadBstr.length !== 32) {
    throw new Error(
      "Expected COSE payload to be the 32-byte inner hash (Custodian profile)",
    );
  }
  if (sign1.signature.length !== 64) {
    throw new Error(
      "Expected COSE ES256 signature bstr to be 64-byte IEEE P1363 (not KMS DER)",
    );
  }
  assertGrantFieldsAndPayload(sign1);
}

/** Assert root grant COSE Sign1 has the fields' inner hash as payload and grant v0 embedded. */
export function assertRootGrantTransparentStatement(base64: string): void {
  const sign1 = untaggedSign1(base64);
  if (sign1.payloadBstr.length !== 32) {
    throw new Error("Expected COSE payload to be the 32-byte inner hash");
  }
  const alg = extractAlgFromProtected(sign1.protectedBstr);
  const expectedSigLen = alg === COSE_ALG_KS256 ? 65 : 64;
  if (sign1.signature.length !== expectedSigLen) {
    throw new Error(
      `Expected COSE ${alg === COSE_ALG_KS256 ? "KS256" : "ES256"} signature ` +
        `to be ${expectedSigLen} bytes`,
    );
  }
  if (alg !== COSE_ALG_ES256 && alg !== COSE_ALG_KS256) {
    throw new Error(`Unexpected grant protected alg ${String(alg)}`);
  }
  assertGrantFieldsAndPayload(sign1);
}

/** The grant's COSE_Sign1, untagged, as the Custodian profile writes it. */
function untaggedSign1(base64: string): DecodedCoseSign1 {
  try {
    return readCoseSign1(base64ToBytes(base64), { tag: "forbidden" });
  } catch (err) {
    throw new Error(
      `Expected untagged COSE Sign1 (CBOR array of 4 elements): ${(err as Error).message}`,
    );
  }
}

/** The fields at -65538, held to be what the payload is the inner hash of. */
function assertGrantFieldsAndPayload(sign1: DecodedCoseSign1): void {
  // Integer labels only: a text label is skipped, as ADR-0072 D4 ignores it.
  const unprotected = intKeyedMap(sign1.unprotected, "skip");
  const embedded = unprotected.get(HEADER_FORESTRIE_GRANT_V0);
  if (!(embedded instanceof Uint8Array) || embedded.length === 0) {
    throw new Error(
      `Expected unprotected header ${HEADER_FORESTRIE_GRANT_V0} (grant v0 CBOR bytes)`,
    );
  }
  const inner = grantPayloadInnerHash(embedded);
  if (!inner.every((b, i) => sign1.payloadBstr[i] === b)) {
    throw new Error(
      "Expected COSE payload to be the inner hash of the grant's fields (ADR-0072 D3)",
    );
  }
  if (unprotected.has(RETIRED_HEADER_IDTIMESTAMP)) {
    throw new Error(
      "Unexpected unprotected header -65537 (retired; the receipt carries the idtimestamp)",
    );
  }
}
