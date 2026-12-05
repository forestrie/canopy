/**
 * The one integer-keyed map normaliser, for the COSE headers and payload
 * maps whose labels RFC 9052 makes integers (COSE_Key, delegation
 * certificate and grant payloads, genesis bodies, unprotected headers).
 *
 * A label is an integer as decoded: a `number`, or a `bigint` beyond 2^53,
 * kept exact. A text label is a different label (RFC 9052 §3.1), never an
 * integer spelled as text, so `"1"` is not `1` and `"-65800"` is not the
 * WebAuthn envelope label.
 */

/**
 * Copy a decoded CBOR map, keeping its integer keys.
 *
 * @param raw - A decoded CBOR map
 * @param otherKeys - `refuse` (the default) throws on a key that is not an
 *   integer, for a payload map or protected header; `skip` drops it, for
 *   an unprotected header, whose other labels ADR-0072 D4 ignores
 * @returns A new map of the integer keys and their values
 * @throws When `raw` is not a map, or under `refuse` it has a key that is
 *   not an integer
 */
export function intKeyedMap(
  raw: unknown,
  otherKeys: "refuse" | "skip" = "refuse",
): Map<number | bigint, unknown> {
  if (!(raw instanceof Map)) {
    throw new Error("integer-keyed map: not a map");
  }
  const out = new Map<number | bigint, unknown>();
  for (const [key, value] of raw as Map<unknown, unknown>) {
    if (isIntegerKey(key)) {
      out.set(key, value);
    } else if (otherKeys === "refuse") {
      throw new Error(
        `integer-keyed map: key ${describeKey(key)} is not an integer`,
      );
    }
  }
  return out;
}

function isIntegerKey(key: unknown): key is number | bigint {
  return (
    typeof key === "bigint" ||
    (typeof key === "number" && Number.isInteger(key))
  );
}

function describeKey(key: unknown): string {
  return typeof key === "string" ? JSON.stringify(key) : String(key);
}
