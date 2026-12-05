/**
 * Canonical (tag-free) byte and text string emission into a growing byte
 * list, for the COSE protected-header writer
 * ({@link ./encode-cose-protected.ts}). The heads come from
 * {@link ./cbor-head.ts}; whole values go through the deterministic writer
 * ({@link ./encode-cbor-deterministic.ts}).
 */

import { appendHead, MAJOR_BSTR, MAJOR_TSTR } from "./cbor-head.js";

/** Append a CBOR byte string (major type 2) with canonical length prefix. */
export function appendCborBstr(out: number[], bytes: Uint8Array): void {
  appendHead(out, MAJOR_BSTR, bytes.length);
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]!);
}

/** Append a CBOR text string (major type 3) with canonical length prefix. */
export function appendCborText(out: number[], s: string): void {
  const bytes = new TextEncoder().encode(s);
  appendHead(out, MAJOR_TSTR, bytes.length);
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]!);
}
