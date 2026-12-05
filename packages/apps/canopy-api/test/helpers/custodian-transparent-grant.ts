/**
 * Build Forestrie-Grant transparent statements in the Custodian COSE profile
 * (Plan 0014) as -01 has it (protocol ADR-0072 D3, D5), for tests: the
 * grant's fields at unprotected -65538, the Sign1 payload their inner hash
 * (the grant's entry-digest), and, for a completed grant, its one receipt
 * at 394. No idtimestamp is attached: it rides in the receipt.
 */

import {
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeGrantPayload,
  encodeSigStructure,
} from "@forestrie/encoding";
import { grantCommitmentHashFromGrant } from "../../src/grant/grant-commitment.js";
import type { Grant } from "../../src/grant/types.js";
import {
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
} from "../../src/grant/transparent-statement.js";

/**
 * Encode Authorization header value: `Forestrie-Grant <base64>` for a custodian-profile statement.
 */
export async function forestrieGrantAuthorizationHeader(
  grant: Grant,
  privateKey: CryptoKey,
  kid16: Uint8Array,
  receipt?: Uint8Array,
): Promise<string> {
  const bytes = await encodeCustodianProfileForestrieGrant(
    grant,
    privateKey,
    kid16,
    receipt,
  );
  const base64 = btoa(String.fromCharCode(...bytes));
  return `Forestrie-Grant ${base64}`;
}

export async function encodeCustodianProfileForestrieGrant(
  grant: Grant,
  privateKey: CryptoKey,
  kid16: Uint8Array,
  receipt?: Uint8Array,
): Promise<Uint8Array> {
  if (kid16.length !== 16) {
    throw new Error("kid must be 16 bytes (Custodian profile)");
  }
  const grantPayload = encodeGrantPayload(grant);
  const innerHash = await grantCommitmentHashFromGrant(grant);
  const protectedInner = encodeCborDeterministic(
    new Map<number, unknown>([
      [1, -7],
      [3, "application/forestrie.custodian-statement+cbor"],
      [4, kid16],
    ]),
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encodeSigStructure(protectedInner, new Uint8Array(0), innerHash),
  );
  const unprot = new Map<number, unknown>([
    [HEADER_FORESTRIE_GRANT_V0, grantPayload],
  ]);
  if (receipt) unprot.set(HEADER_RECEIPTS, [receipt]);
  return encodeCoseSign1Raw(
    protectedInner,
    unprot,
    innerHash,
    new Uint8Array(signature),
  );
}
