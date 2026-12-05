/**
 * Verify GF_DERIVED endorsement transparent statement against the endorser forest
 * bootstrap authority key (ARC-0019 §4: envelope signer for leaves under O).
 *
 * A grant is a log entry (protocol ADR-0072 D3), so it is read as admission
 * reads one: the strict envelope, the protected header and payload as
 * submitted, and the unprotected header ignored (D4, V45). That is not the
 * certificate reader (`verifyCoseSign1WithParsedKey`), which refuses an
 * unprotected -65800 and decodes the unprotected map deterministically.
 */

import { COSE_ALG_ES256, COSE_ALG_KS256 } from "@forestrie/encoding";
import {
  protectedHeaderAlg,
  readStatementEnvelope,
  ReceiptRefusal,
  verifyEntrySignature,
} from "@forestrie/receipt-verify";
import type { ParsedForestGenesis } from "../forest/genesis-cache.js";
import { verifyKs256Statement } from "../grant/ks256-verify.js";
import type { GrantResult } from "../grant/types.js";
import { importEs256PublicKeyFromGrantDataXy64 } from "./custodian-grant.js";

export async function verifyDerivedEndorsementEnvelope(
  grantResult: GrantResult,
  genesis: ParsedForestGenesis,
): Promise<boolean> {
  const bytes = grantResult.bytes;
  if (!bytes?.length) return false;

  if (genesis.bootstrapAlg != null && genesis.bootstrapKey) {
    if (
      genesis.bootstrapAlg === COSE_ALG_ES256 &&
      genesis.bootstrapKey.length === 64
    ) {
      return verifyEs256Entry(bytes, genesis.bootstrapKey);
    }
    if (
      genesis.bootstrapAlg === COSE_ALG_KS256 &&
      genesis.bootstrapKey.length === 20
    ) {
      return verifyKs256Entry(bytes, genesis.bootstrapKey);
    }
    return false;
  }

  if (genesis.x && genesis.y) {
    const xy = new Uint8Array(64);
    xy.set(genesis.x, 0);
    xy.set(genesis.y, 32);
    return verifyEs256Entry(bytes, xy);
  }

  return false;
}

/**
 * ES256 over the entry as submitted, when its protected alg admits ES256.
 */
async function verifyEs256Entry(
  bytes: Uint8Array,
  xy: Uint8Array,
): Promise<boolean> {
  if (!protectedAlgIsOrAbsent(bytes, COSE_ALG_ES256)) return false;
  return verifyEntrySignature(
    bytes,
    await importEs256PublicKeyFromGrantDataXy64(xy),
  );
}

/**
 * KS256 over the entry as submitted, when its protected alg admits KS256.
 * Without the alg check, a grant labelled ES256 but carrying the bootstrap
 * key's secp256k1 signature was admitted (review finding 6.4).
 */
async function verifyKs256Entry(
  bytes: Uint8Array,
  address: Uint8Array,
): Promise<boolean> {
  if (!protectedAlgIsOrAbsent(bytes, COSE_ALG_KS256)) return false;
  return verifyKs256Statement(bytes, {
    kind: "KS256",
    alg: COSE_ALG_KS256,
    address,
  });
}

/**
 * The entry's protected alg is the bootstrap's, or absent, as before. Any
 * other, -65800 included (D4, refused by the envelope reader), is not
 * verified.
 */
function protectedAlgIsOrAbsent(bytes: Uint8Array, alg: number): boolean {
  try {
    const got = protectedHeaderAlg(readStatementEnvelope(bytes));
    return got === null || got === BigInt(alg);
  } catch (err) {
    if (err instanceof ReceiptRefusal) return false;
    throw err;
  }
}
