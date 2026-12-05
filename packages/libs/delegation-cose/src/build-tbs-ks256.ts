/**
 * KS256 protected-header and TBS construction for delegation certificates.
 * Alg `-65799`, cty {@link DELEGATION_CONTENT_TYPE}, kid = 20-byte root
 * signer address — matches arbor
 * [delegationcert KS256](https://github.com/forestrie/arbor/tree/main/services/pkgs/delegationcert).
 */

import {
  encodeCborDeterministic,
  COSE_ALG_KS256,
  COSE_CTY,
  COSE_KID,
  COSE_LABEL_ALG,
} from "@forestrie/encoding";
import { DELEGATION_CONTENT_TYPE } from "./delegation-content-type.js";
import type { DelegationInput } from "./delegation-input.js";
import type { DelegationToBeSigned } from "./delegation-tbs.js";
import {
  buildDelegationPayloadBytes,
  buildDelegationToBeSigned,
} from "./build-delegation-payload.js";

/**
 * Build KS256 delegation TBS: protected header, payload, and Sig_structure
 * bytes for root signing (digest keccak256 at sign/verify time).
 *
 * @param input - Delegation scope and delegated public key material.
 * @param rootSignerAddress - 20-byte Ethereum address for protected header
 *   label 4.
 */
export function buildDelegationToBeSignedKs256(
  input: DelegationInput,
  rootSignerAddress: Uint8Array,
): DelegationToBeSigned {
  if (rootSignerAddress.length !== 20) {
    throw new Error("KS256 root signer address must be 20 bytes");
  }
  const protectedBytes = encodeCborDeterministic(
    new Map<number, unknown>([
      [COSE_LABEL_ALG, COSE_ALG_KS256],
      [COSE_CTY, DELEGATION_CONTENT_TYPE],
      [COSE_KID, rootSignerAddress],
    ]),
  );
  const payloadBytes = buildDelegationPayloadBytes(input);
  return buildDelegationToBeSigned(protectedBytes, payloadBytes);
}
