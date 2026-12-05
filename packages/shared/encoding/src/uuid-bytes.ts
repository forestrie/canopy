/**
 * UUID (logId) as 16-byte representation. Grant and genesis CBOR and the
 * grant's inner hash use the 32-byte wire form at those boundaries only: the
 * UUID in the low 16 bytes, the high 16 zero (protocol
 * [ADR-0076](https://github.com/forestrie/protocol/blob/main/adr/adr-0076-sec-grant-log-ids-have-a-zero-high-half.md)).
 */

export const LOG_ID_BYTES = 16;

/** Wire format fixed length for grant/genesis CBOR and commitment preimage. */
export const WIRE_LOG_ID_BYTES = 32;

/** Semantic log id: 16-byte UUID. */
export type LogId = Uint8Array;

/**
 * Encode a UUID string to 16 bytes (big-endian hex).
 */
export function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  if (hex.length !== 32) {
    throw new Error(`Invalid UUID length: ${hex.length}`);
  }
  const bytes = new Uint8Array(LOG_ID_BYTES);
  for (let i = 0; i < LOG_ID_BYTES; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Decode bytes to a UUID string. Accepts 16 bytes (semantic) or 32-byte padded wire.
 */
export function bytesToUuid(bytes: Uint8Array): string {
  const u =
    bytes.length === WIRE_LOG_ID_BYTES ? bytes.slice(-LOG_ID_BYTES) : bytes;
  if (u.length !== LOG_ID_BYTES) {
    throw new Error(
      `Expected ${LOG_ID_BYTES} or ${WIRE_LOG_ID_BYTES} bytes for UUID, got ${bytes.length}`,
    );
  }
  const hex = Array.from(u)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Parse a route or storage path segment to 16-byte log id. Accepts canonical UUID
 * or 32-char hex; rejects 64-char padded wire hex.
 */
export function parseLogIdSegment(segment: string): Uint8Array {
  const s = segment.replace(/-/g, "").trim().toLowerCase();
  if (s.length === 64) {
    throw new Error("logId segment must be UUID or 32 hex chars, not 64");
  }
  if (s.length === 32 && /^[0-9a-f]+$/.test(s)) {
    return uuidToBytes(segment.includes("-") ? segment : formatDashedUuid(s));
  }
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      segment.trim(),
    )
  ) {
    return uuidToBytes(segment);
  }
  throw new Error("logId must be a canonical UUID or 32 hex chars");
}

function formatDashedUuid(hex32: string): string {
  return `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-${hex32.slice(12, 16)}-${hex32.slice(16, 20)}-${hex32.slice(20, 32)}`;
}

/** Canonical dashed UUID for R2 / HTTP storage path segments. */
export function logIdToStorageSegment(logId: Uint8Array): string {
  return bytesToUuid(logId);
}

/**
 * A log id in its 32-byte wire form, for grant and genesis CBOR: the UUID
 * in the low 16 bytes, the high 16 zero (ADR-0076). A 32-byte id is taken
 * only in that form, never truncated into it.
 *
 * @param logId - the 16-byte UUID, or the 32-byte wire form
 * @throws When `logId` is neither, or a 32-byte id's high half is not zero
 */
export function toPaddedWire32(logId: Uint8Array): Uint8Array {
  const uuid =
    logId.length === WIRE_LOG_ID_BYTES ? fromPaddedWire32(logId) : logId;
  if (uuid.length !== LOG_ID_BYTES) {
    throw new Error(
      `log id must be ${LOG_ID_BYTES} or ${WIRE_LOG_ID_BYTES} bytes, got ${logId.length}`,
    );
  }
  const out = new Uint8Array(WIRE_LOG_ID_BYTES);
  out.set(uuid, WIRE_LOG_ID_BYTES - LOG_ID_BYTES);
  return out;
}

/**
 * The 16-byte UUID of a 32-byte wire log id (grant keys 1 and 2, genesis).
 *
 * @throws When `wire` is not 32 bytes, or its high 16 bytes are not zero
 *   (ADR-0076): a grant verifier refuses such a grant
 */
export function fromPaddedWire32(wire: Uint8Array): Uint8Array {
  if (wire.length !== WIRE_LOG_ID_BYTES) {
    throw new Error(
      `wire log id must be ${WIRE_LOG_ID_BYTES} bytes, got ${wire.length}`,
    );
  }
  if (wire.subarray(0, WIRE_LOG_ID_BYTES - LOG_ID_BYTES).some((b) => b !== 0)) {
    throw new Error("wire log id's high 16 bytes are not zero (ADR-0076)");
  }
  return wire.slice(WIRE_LOG_ID_BYTES - LOG_ID_BYTES);
}

/**
 * 32-char lowercase hex for Custodian `GET …/curator/log-key?logId=` (no hyphens).
 */
export function logIdBytesToCustodianLowerHex(bytes: Uint8Array): string {
  const u = bytes.length === LOG_ID_BYTES ? bytes : fromPaddedWire32(bytes);
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
