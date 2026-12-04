import { encodeCborDeterministic } from "@forestrie/encoding";
import type { Grant } from "@forestrie/encoding";
import { grantCommitmentHashFromGrant } from "../../src/grant-commitment.js";
import { COSE_ALG_ES256 } from "../../src/cose-key.js";
import {
  FOREST_GENESIS_LABEL_BOOTSTRAP_KEY,
  FOREST_GENESIS_LABEL_CHAIN_ID,
  FOREST_GENESIS_LABEL_GENESIS_ALG,
  FOREST_GENESIS_LABEL_GENESIS_VERSION,
  FOREST_GENESIS_LABEL_UNIVOCITY_ADDR,
  FOREST_GENESIS_SCHEMA_V2,
} from "../../src/forest-genesis-labels.js";
import { toPaddedWire32 } from "../../src/uuid-bytes.js";
import {
  signedInclusionReceipt,
  twoLeafLog,
} from "./inclusion-receipt-fixture.js";

function cborBytes(value: unknown): Uint8Array {
  return encodeCborDeterministic(value);
}

export async function generateP256KeyPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
}

export function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function grantWithData(logId: string, grantData: Uint8Array): Grant {
  const owner = uuidToBytes(logId);
  const g = new Uint8Array(8);
  g[3] = 0x03;
  g[7] = 0x01;
  return {
    logId: owner,
    ownerLogId: owner,
    grant: g,
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

export function buildGenesisCbor(
  bootstrapKey: Uint8Array,
  logId: string,
): Uint8Array {
  return cborBytes(
    new Map<number, unknown>([
      [FOREST_GENESIS_LABEL_GENESIS_VERSION, FOREST_GENESIS_SCHEMA_V2],
      [FOREST_GENESIS_LABEL_GENESIS_ALG, COSE_ALG_ES256],
      [FOREST_GENESIS_LABEL_BOOTSTRAP_KEY, bootstrapKey],
      [FOREST_GENESIS_LABEL_UNIVOCITY_ADDR, new Uint8Array(20).fill(0xab)],
      [FOREST_GENESIS_LABEL_CHAIN_ID, "84532"],
      [-68010, toPaddedWire32(uuidToBytes(logId))],
    ]),
  );
}

/**
 * A grant's receipt: the grant at index 1 of the two-leaf log, its
 * entry-digest the grant's inner hash (D3), signed by the genesis root.
 */
export async function buildGrantReceiptFixture(): Promise<{
  genesisCbor: Uint8Array;
  receiptCbor: Uint8Array;
  grant: Grant;
  idtimestamp: bigint;
  rootKeyPair: CryptoKeyPair;
}> {
  const rootKeyPair = await generateP256KeyPair();
  const rootRaw = new Uint8Array(
    (await crypto.subtle.exportKey(
      "raw",
      rootKeyPair.publicKey,
    )) as ArrayBuffer,
  );
  const bootstrapKey = rootRaw.slice(1);

  const logId = "660e8400-e29b-41d4-a716-446655440001";
  const grant = grantWithData(logId, bootstrapKey);
  const log = await twoLeafLog(await grantCommitmentHashFromGrant(grant));
  const receiptCbor = await signedInclusionReceipt({
    signer: rootKeyPair.privateKey,
    peak: log.peak,
    mmrIndex: log.mmrIndex,
    path: log.path,
    idtimestamp: log.idtimestamp,
  });

  return {
    genesisCbor: buildGenesisCbor(bootstrapKey, logId),
    receiptCbor,
    grant,
    idtimestamp: log.idtimestamp,
    rootKeyPair,
  };
}
