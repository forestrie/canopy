import { statementEntryDigest } from "@forestrie/receipt-verify";

/** SHA-256 hex digest of bytes (lowercase, no prefix). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const hashBuffer = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hashBuffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * A statement's entry-digest as lowercase hex (protocol ADR-0072 D2): the
 * content hash canopy enqueues and the status id in its `Location`. One
 * statement has one, tagged or untagged and under any unprotected header.
 */
export async function entryDigestHex(statement: Uint8Array): Promise<string> {
  return [...(await statementEntryDigest(statement))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
