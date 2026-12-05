/**
 * -01 receipts of inclusion for tests (protocol ADR-0072 D1, D9, D10):
 * tag 18, a detached payload, the proof `[index, path, ts-leaf-data]` at
 * 396 -> -1, and an ES256 signature, low-s, over the peak the entry's leaf
 * reaches. The sealer key is the caller's; nothing here is captured.
 */

import { encodeCborDeterministic } from "@forestrie/encoding";
import {
  encodeInclusionReceipt,
  encodeTsLeafData,
  includedPeak,
} from "@forestrie/receipt-verify";
import { DELEGATION_CERT_LABEL } from "../../src/grant/delegation-verify.js";

/** `{1: -7, 395: 3}`: ES256 and the MMR profile's vds. */
export const RECEIPT_PROTECTED_HEADER = encodeCborDeterministic(
  new Map<number, unknown>([
    [1, -7],
    [395, 3],
  ]),
);

const P256_N = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);

/** ES256 over `payload` with s folded into the low half (receipts are low-s). */
export async function signLowS(
  privateKey: CryptoKey,
  protectedHeader: Uint8Array,
  payload: Uint8Array,
): Promise<Uint8Array> {
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      sigStructure(protectedHeader, payload),
    ),
  );
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(sig[i]!);
  if (s <= P256_N >> 1n) return sig;
  s = P256_N - s;
  for (let i = 63; i >= 32; i--) {
    sig[i] = Number(s & 0xffn);
    s >>= 8n;
  }
  return sig;
}

function sigStructure(protectedHeader: Uint8Array, payload: Uint8Array) {
  return encodeCborDeterministic([
    "Signature1",
    protectedHeader,
    new Uint8Array(0),
    payload,
  ]);
}

/**
 * A receipt of inclusion for the entry whose entry-digest is `entryDigest`,
 * at `mmrIndex` with `path` (default: a lone leaf at 0, its own peak),
 * signed by `signer`. `delegationCert` rides at label 1000.
 *
 * @returns the receipt and the peak it signs
 */
export async function inclusionReceipt(opts: {
  signer: CryptoKey;
  entryDigest: Uint8Array;
  idtimestamp: bigint;
  mmrIndex?: bigint;
  path?: Uint8Array[];
  delegationCert?: Uint8Array;
}): Promise<{ receipt: Uint8Array; peak: Uint8Array }> {
  const proof = {
    mmrIndex: opts.mmrIndex ?? 0n,
    path: opts.path ?? [],
    tsLeafData: encodeTsLeafData(opts.idtimestamp),
  };
  const extras = new Map<number, unknown>();
  if (opts.delegationCert) {
    extras.set(DELEGATION_CERT_LABEL, opts.delegationCert);
  }
  const { peak } = await includedPeak(
    {
      protectedHeader: RECEIPT_PROTECTED_HEADER,
      extras,
      proofs: [proof],
      payload: null,
      signature: new Uint8Array(64),
    },
    opts.entryDigest,
  );
  const receipt = encodeInclusionReceipt({
    protectedHeader: RECEIPT_PROTECTED_HEADER,
    extras,
    proofs: [proof],
    signature: await signLowS(opts.signer, RECEIPT_PROTECTED_HEADER, peak),
  });
  return { receipt, peak };
}
