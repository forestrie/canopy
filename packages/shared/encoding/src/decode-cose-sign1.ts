/**
 * The one strict COSE_Sign1 reader (RFC 9052 §4.2). Every COSE_Sign1 path
 * in canopy reads through it: statements, receipts, checkpoints,
 * delegation certificates, custodian grants, vouchers and endorsement
 * tokens.
 *
 * A COSE_Sign1 is exactly four elements, tagged 18 or untagged. Tag 98 is
 * COSE_Sign, a different structure, and a fifth element is not signed, so
 * either would let two byte strings pass under one signature. This matches
 * go-cose, arbor and the protocol reference `parse_cose_sign1`
 * ([check-vectors.py](https://github.com/forestrie/protocol/blob/main/scripts/check-vectors.py)).
 */

import { CborTag } from "./cbor-tag.js";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";
import type { DecodedCoseSign1 } from "./decoded-cose-sign1.js";

/** CBOR tag for COSE_Sign1 (RFC 9052 §2). */
const COSE_SIGN1_TAG = 18;

/** How a caller's profile treats tag 18 around the array. */
export interface DecodeCoseSign1Options {
  /**
   * `optional` (the default) takes tag 18 or none; `required` takes only
   * tag 18 (receipts of inclusion); `forbidden` takes only the untagged
   * array (delegation certificates, endorsement tokens), as arbor does.
   */
  tag?: "optional" | "required" | "forbidden";
}

/**
 * Decode a COSE_Sign1, or `null` when the bytes are not one.
 *
 * @param bytes - The COSE_Sign1 bytes, deterministic CBOR (ADR-0072 D6)
 * @param opts - The tag rule; tag 18 or none by default
 * @returns The four elements, or `null` for any failure
 *   {@link readCoseSign1} throws for
 */
export function decodeCoseSign1(
  bytes: Uint8Array,
  opts?: DecodeCoseSign1Options,
): DecodedCoseSign1 | null {
  try {
    return readCoseSign1(bytes, opts);
  } catch {
    return null;
  }
}

/**
 * Decode a COSE_Sign1, saying why when the bytes are not one.
 *
 * @param bytes - The COSE_Sign1 bytes, deterministic CBOR (ADR-0072 D6)
 * @param opts - The tag rule; tag 18 or none by default
 * @returns The four elements
 * @throws {CborDecodeError} when the bytes are not deterministic CBOR
 * @throws {Error} when they decode but are not a COSE_Sign1 under `opts`
 */
export function readCoseSign1(
  bytes: Uint8Array,
  opts?: DecodeCoseSign1Options,
): DecodedCoseSign1 {
  const sign1 = untag(decodeCborDeterministic(bytes), opts?.tag ?? "optional");
  if (!Array.isArray(sign1) || sign1.length !== 4) {
    throw notSign1("not an array of four");
  }
  const [protectedBstr, unprotected, payload, signature] = sign1 as unknown[];
  if (!(protectedBstr instanceof Uint8Array)) {
    throw notSign1("the protected header is not a byte string");
  }
  if (!(unprotected instanceof Map)) {
    throw notSign1("the unprotected header is not a map");
  }
  if (payload !== null && !(payload instanceof Uint8Array)) {
    throw notSign1("the payload is neither nil nor a byte string");
  }
  if (!(signature instanceof Uint8Array)) {
    throw notSign1("the signature is not a byte string");
  }
  return {
    protectedBstr,
    unprotected,
    payloadBstr: payload ?? new Uint8Array(0),
    detached: payload === null,
    signature,
  };
}

function untag(
  item: unknown,
  rule: NonNullable<DecodeCoseSign1Options["tag"]>,
): unknown {
  if (item instanceof CborTag) {
    if (item.tag !== COSE_SIGN1_TAG) {
      throw notSign1(`tag ${item.tag} is not tag 18 (COSE_Sign1)`);
    }
    if (rule === "forbidden") {
      throw notSign1("tag 18 where only the untagged array is taken");
    }
    return item.value;
  }
  if (rule === "required") throw notSign1("not tag 18 (COSE_Sign1)");
  return item;
}

function notSign1(why: string): Error {
  return new Error(`not a COSE_Sign1: ${why}`);
}
