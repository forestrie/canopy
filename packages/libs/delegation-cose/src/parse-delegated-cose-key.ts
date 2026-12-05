/**
 * COSE_Sign1 decomposition and delegated-key parsing. Integer-key map
 * normalization and payload field 5 rules must stay aligned with arbor
 * [delegationcert](https://github.com/forestrie/arbor/tree/main/services/pkgs/delegationcert)
 * — sealer rejects nested-bstr field 5 and non-EC2 keys.
 */

import {
  decodeCborDeterministic,
  intKeyedMap,
  readCoseSign1,
  COSE_CRV_P256,
  COSE_EC2_CRV,
  COSE_EC2_X,
  COSE_EC2_Y,
  COSE_KEY_KTY,
  COSE_KTY_EC2,
} from "@forestrie/encoding";
import { bytesFromUnknown } from "./bytes-utils.js";
import { PAYLOAD_DELEGATED_KEY } from "./payload-labels.js";
import type { ParsedDelegatedKey } from "./parsed-delegated-key.js";

/**
 * @deprecated Use `intKeyedMap` from `@forestrie/encoding`. Kept exported
 * while callers on other branches still import it. It no longer reads a
 * cbor-x plain object (string keys) and throws on one: decode with
 * `decodeCborDeterministic` first.
 *
 * @param raw - A decoded CBOR map
 * @returns Its entries, keys integers (a bigint beyond 2^53 kept exact)
 * @throws When `raw` is not a map or a key is not an integer
 */
export function normalizeIntKeyedMap(
  raw: unknown,
): Map<number | bigint, unknown> {
  return intKeyedMap(raw);
}

/**
 * Parse payload label 5: inline integer-key COSE_Key for the delegated EC2
 * P-256 checkpoint signing key.
 *
 * @param raw - Decoded payload field 5 value (must be inline map, not bstr).
 * @throws When kty/crv/coordinates violate the Forestrie delegation profile.
 */
export function parseDelegatedCoseKeyFromPayload(
  raw: unknown,
): ParsedDelegatedKey {
  if (raw instanceof Uint8Array) {
    throw new Error(
      "payload field 5 must be inline integer-key COSE_Key map, not bstr",
    );
  }
  const m = intKeyedMap(raw);
  const kty = Number(m.get(COSE_KEY_KTY));
  if (kty !== COSE_KTY_EC2) {
    throw new Error("delegated public key: expected kty EC2");
  }
  const crv = Number(m.get(COSE_EC2_CRV));
  if (crv !== COSE_CRV_P256) {
    throw new Error("delegated public key: unsupported crv");
  }
  const x = bytesFromUnknown(m.get(COSE_EC2_X), "delegated key x");
  const y = bytesFromUnknown(m.get(COSE_EC2_Y), "delegated key y");
  if (x.length !== 32 || y.length !== 32) {
    throw new Error("delegated public key: x and y must be 32 bytes");
  }
  return { x, y };
}

/**
 * Decode standalone CBOR COSE_Key bytes into an inline map for embedding in
 * payload label 5 during certificate assembly.
 *
 * @param bytes - CBOR-encoded integer-key COSE_Key from sealer or coordinator
 *   request bodies.
 */
export function decodeDelegatedCoseKeyFromBytes(
  bytes: Uint8Array,
): Map<number | bigint, unknown> {
  return intKeyedMap(decodeCborDeterministic(bytes));
}

/**
 * Validate payload field 5 shape without extracting coordinates — used by
 * contract tests that mirror Go sealer parse rules.
 *
 * @param certificate - Full COSE_Sign1 delegation certificate.
 * @throws When field 5 is not an inline EC2 P-256 COSE_Key map.
 */
export function assertDelegatedKeyInCertificate(certificate: Uint8Array): void {
  const { payloadBytes } = decodeCoseSign1Parts(certificate);
  const payloadMap = intKeyedMap(decodeCborDeterministic(payloadBytes));
  parseDelegatedCoseKeyFromPayload(payloadMap.get(PAYLOAD_DELEGATED_KEY));
}

/**
 * Split a delegation certificate into its COSE_Sign1 elements. A
 * certificate is an untagged COSE_Sign1 with an attached payload (arbor
 * [delegationcert](https://github.com/forestrie/arbor/tree/main/services/pkgs/delegationcert)).
 *
 * @param certificate - CBOR COSE_Sign1 `[protected, unprotected, payload, signature]`.
 * @returns Raw bstr parts for Sig_structure reconstruction and parsing, and
 *   the unprotected header map with its keys as decoded.
 * @throws When it is not an untagged COSE_Sign1 of four elements, or its
 *   payload is nil.
 */
export function decodeCoseSign1Parts(certificate: Uint8Array): {
  protectedBytes: Uint8Array;
  unprotected: Map<unknown, unknown>;
  payloadBytes: Uint8Array;
  signature: Uint8Array;
} {
  const sign1 = readCoseSign1(certificate, { tag: "forbidden" });
  if (sign1.detached) {
    throw new Error("not a COSE_Sign1 certificate: its payload is nil");
  }
  return {
    protectedBytes: sign1.protectedBstr,
    unprotected: sign1.unprotected,
    payloadBytes: sign1.payloadBstr,
    signature: sign1.signature,
  };
}
