/**
 * Read the signed `tree-size-2` from a checkpoint's protected header
 * (ADR-0066 D1 as amended 2026-09-20: only tree-size-2 is signed).
 *
 * The input is the protected header MAP bytes, i.e. the contents of the
 * COSE Sign1 element-0 byte string, not the byte string itself. The header is
 * walked under
 * [protocol ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D6 as
 * [ADR-0075](https://github.com/forestrie/protocol/blob/main/adr/adr-0075-receipt-header-values-are-stepped-over.md)
 * amends it ({@link decodeProtectedHeader}), as a receipt of consistency's
 * verifier reads it: implementing `alg`, `vds` and `tree-size-2`, so `crit` may name
 * only those. Comparing `vds` (D7) is the verifier's, against its trusted
 * value.
 */
import {
  COSE_LABEL_ALG,
  COSE_LABEL_TREE_SIZE_2,
  COSE_LABEL_VDS,
} from "./cose-labels.js";
import { CborDecodeError } from "./cbor-decode-error.js";
import { CborFloat } from "./cbor-float.js";
import { CborSimple } from "./cbor-simple.js";
import { CborTag } from "./cbor-tag.js";
import { decodeProtectedHeader } from "./decode-protected-header.js";

/** The labels a receipt of consistency's verifier implements. */
const CHECKPOINT_HEADER_LABELS = [
  COSE_LABEL_ALG,
  COSE_LABEL_VDS,
  COSE_LABEL_TREE_SIZE_2,
] as const;

/**
 * Decode `tree-size-2` (label {@link COSE_LABEL_TREE_SIZE_2}) from protected
 * header map bytes.
 *
 * @returns the signed size as a bigint, or `null` when the label is absent
 * @throws {@link CborDecodeError} when the header breaks ADR-0072 D6 as ADR-0075
 *   amends it, or with `size_not_uint` when the label's value is not a CBOR unsigned integer
 *   (major type 0): a negative integer, byte string, float, simple value or
 *   tagged value under the label is rejected, never reinterpreted
 */
export function readProtectedTreeSize2(
  protectedMapBytes: Uint8Array,
): bigint | null {
  const header = decodeProtectedHeader(
    protectedMapBytes,
    CHECKPOINT_HEADER_LABELS,
  );
  if (!header.has(COSE_LABEL_TREE_SIZE_2)) return null;
  const raw = header.get(COSE_LABEL_TREE_SIZE_2);
  if (typeof raw === "bigint" && raw >= 0n) return raw;
  if (typeof raw === "number" && raw >= 0) return BigInt(raw);
  throw new CborDecodeError(
    "size_not_uint",
    `readProtectedTreeSize2: tree-size-2 is not an unsigned integer (got ${describeValue(
      raw,
    )})`,
  );
}

/** Name the CBOR shape found under the label, for the rejection message. */
function describeValue(raw: unknown): string {
  if (raw === null) return "null";
  if (raw instanceof CborFloat) return `float ${raw.value}`;
  if (raw instanceof CborSimple) return `simple value ${raw.value}`;
  if (raw instanceof CborTag) return `tag ${raw.tag}`;
  if (typeof raw === "string") return `text string ${JSON.stringify(raw)}`;
  if (raw instanceof Uint8Array) return "byte string";
  if (raw instanceof Map) return "map";
  if (Array.isArray(raw)) return "array";
  if (typeof raw === "number" || typeof raw === "bigint") {
    return `integer ${raw}`;
  }
  return typeof raw;
}
