/**
 * The one CBOR head reader: major type, additional information and
 * argument (RFC 8949 §3), with a policy's head rules applied.
 */
import type { CborReaderPolicy } from "./cbor-reader-policy.js";

/** A head as read. `arg` is null for an indefinite length (ai 31). */
export interface CborHead {
  readonly major: number;
  readonly ai: number;
  readonly arg: bigint | null;
  /** The offset just past the head. */
  readonly end: number;
}

/** The least argument each width holds in shortest form. */
const SHORTEST_FLOOR: Record<number, bigint> = {
  1: 24n,
  2: 0x100n,
  4: 0x10000n,
  8: 0x100000000n,
};

/**
 * Read the head at `pos`.
 *
 * Well-formedness first: reserved additional information (28 to 30), ai 31
 * on a major type with no indefinite form, and a head cut short are faults
 * under every policy. Then the policy: an indefinite length, and a head of
 * major type 0 to 6 not in shortest form. A simple value's or float's
 * argument is its value, so major type 7 is never "not shortest".
 *
 * @throws the policy's fault: `truncated`, `malformed`,
 *   `indefinite_length` or `shortest_form`
 */
export function readCborHead(
  buf: Uint8Array,
  pos: number,
  policy: CborReaderPolicy,
): CborHead {
  if (pos >= buf.length) {
    throw policy.fault("truncated", "unexpected end of input");
  }
  const major = buf[pos]! >> 5;
  const ai = buf[pos]! & 0x1f;
  let end = pos + 1;
  if (ai === 31) {
    if (major < 2 || major > 5) {
      throw policy.fault(
        "malformed",
        major === 7
          ? "break code (0xff) is not a well-formed item"
          : `additional info 31 on major type ${major}`,
      );
    }
    if (!policy.indefinite) {
      throw policy.fault("indefinite_length", "indefinite lengths not allowed");
    }
    return { major, ai, arg: null, end };
  }
  if (ai < 24) return { major, ai, arg: BigInt(ai), end };
  if (ai > 27) {
    throw policy.fault(
      "malformed",
      `malformed additional info ${ai} (major type ${major})`,
    );
  }
  const width = 1 << (ai - 24);
  if (end + width > buf.length) {
    throw policy.fault("truncated", "unexpected end of input");
  }
  let arg = 0n;
  for (let i = 0; i < width; i++) arg = (arg << 8n) | BigInt(buf[end + i]!);
  end += width;
  if (policy.shortestHeads && major !== 7 && arg < SHORTEST_FLOOR[width]!) {
    throw policy.fault(
      "shortest_form",
      `argument ${arg} is not in shortest form (RFC 8949 4.2.1)`,
    );
  }
  return { major, ai, arg, end };
}
