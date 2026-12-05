import { describe, expect, it } from "vitest";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";
import { encodeCborDeterministic } from "./encode-cbor-deterministic.js";
import {
  bytesToUuid,
  decodeGrantPayload,
  decodeGrantResponse,
  encodeGrantForResponse,
  encodeGrantPayload,
  encodeGrantPayloadV0Canonical,
  fromPaddedWire32,
  toPaddedWire32,
  uuidToBytes,
  type Grant,
} from "./index.js";

const LOG_ID = "0198c1a2-3b4c-7d5e-8f60-718293a4b5c6";
const OWNER_ID = "0198c1a2-3b4c-7d5e-8f60-718293a4b5c7";

/**
 * GF_DATA_LOG | GF_CREATE | GF_EXTEND 8-byte wire flags. Mirrors
 * grant-builder's `dataLogCreateExtendFlags` — semantic flag constructors
 * stay in @forestrie/grant-builder; only the wire codec lives here.
 */
function dataLogCreateExtendFlags(): Uint8Array {
  const grant = new Uint8Array(8);
  grant[3] = 0x03;
  grant[7] = 0x02;
  return grant;
}

function decodeGrantPayloadMap(bytes: Uint8Array): Map<unknown, unknown> {
  return decodeCborDeterministic(bytes) as Map<unknown, unknown>;
}

function testGrant(): Grant {
  return {
    logId: uuidToBytes(LOG_ID),
    ownerLogId: uuidToBytes(OWNER_ID),
    grant: dataLogCreateExtendFlags(),
    maxHeight: 14,
    minGrowth: 2,
    grantData: new Uint8Array(64).fill(7),
  };
}

describe("grant payload codec (keys 1-6)", () => {
  it("round-trips encodeGrantPayload -> decodeGrantPayload", () => {
    const grant = testGrant();
    const decoded = decodeGrantPayload(encodeGrantPayload(grant));
    expect(bytesToUuid(decoded.logId)).toBe(LOG_ID);
    expect(bytesToUuid(decoded.ownerLogId)).toBe(OWNER_ID);
    expect(decoded.grant).toEqual(dataLogCreateExtendFlags());
    expect(decoded.maxHeight).toBe(14);
    expect(decoded.minGrowth).toBe(2);
    expect(decoded.grantData).toEqual(new Uint8Array(64).fill(7));
  });

  it("canonical payload decodes identically to cbor-x payload", () => {
    const grant = testGrant();
    const canonical = decodeGrantPayload(encodeGrantPayloadV0Canonical(grant));
    const tagged = decodeGrantPayload(encodeGrantPayload(grant));
    expect(canonical).toEqual(tagged);
  });

  it("rejects obsolete wire keys 7 (signer) and 8 (kind)", () => {
    const bytes = new Uint8Array(
      encodeCborDeterministic(
        new Map<number, unknown>([[7, new Uint8Array(20)]]),
      ),
    );
    expect(() => decodeGrantPayload(bytes)).toThrow(/obsolete CBOR keys/);
  });

  // V42: a grant is an integer-keyed payload map. A text key is refused,
  // even beside the six integer keys, rather than read or ignored.
  it.each<[string, (m: Map<unknown, unknown>) => unknown]>([
    ["an extra text key", (m) => m.set("x", 1)],
    ['the text key "1"', (m) => m.set("1", m.get(1))],
  ])("refuses a grant map with %s", (_name, edit) => {
    const m = new Map<unknown, unknown>([
      ...decodeGrantPayloadMap(encodeGrantPayload(testGrant())),
    ]);
    edit(m);
    const bytes = encodeCborDeterministic(m);
    expect(() => decodeGrantPayload(bytes)).toThrow(/not an integer/);
    const idts = new Map<unknown, unknown>([[0, new Uint8Array(8)], ...m]);
    expect(() => decodeGrantResponse(encodeCborDeterministic(idts))).toThrow(
      /not an integer/,
    );
  });

  it("refuses a payload that is not a map", () => {
    const bytes = encodeCborDeterministic(new Uint8Array(4));
    expect(() => decodeGrantPayload(bytes)).toThrow(/must be a CBOR map/);
  });
});

/**
 * Keys 1 and 2 are 32-byte byte strings whose high 16 bytes are zero, the
 * UUID in the low 16 (protocol ADR-0076). One wire form per log id: a field
 * off that form is refused on decode and on encode, never padded or
 * truncated into it.
 */
describe("grant log-id wire form (ADR-0076)", () => {
  const uuid = uuidToBytes(LOG_ID);
  const highOne = Uint8Array.from([1, ...new Uint8Array(15), ...uuid]);
  const zeroHigh = Uint8Array.from([...new Uint8Array(16), ...uuid]);

  function withKey(key: 1 | 2, value: Uint8Array): Map<unknown, unknown> {
    const m = new Map<unknown, unknown>([
      ...decodeGrantPayloadMap(encodeGrantPayload(testGrant())),
    ]);
    m.set(key, value);
    return m;
  }

  it.each<[string, Uint8Array]>([
    ["16 bytes", uuid],
    ["20 bytes", new Uint8Array(20).fill(0x11)],
    ["33 bytes", new Uint8Array(33)],
    ["32 bytes, high half 01 ‖ 0¹⁵", highOne],
  ])("refuses key 1 or 2 of %s", (_name, value) => {
    for (const key of [1, 2] as const) {
      const m = withKey(key, value);
      expect(() => decodeGrantPayload(encodeCborDeterministic(m))).toThrow(
        /log id/,
      );
      const idts = new Map<unknown, unknown>([[0, new Uint8Array(8)], ...m]);
      expect(() => decodeGrantResponse(encodeCborDeterministic(idts))).toThrow(
        /log id/,
      );
    }
  });

  it("encodes a 32-byte log id with a zero high half as its UUID", () => {
    const fromUuid = encodeGrantPayload(testGrant());
    const fromWire = encodeGrantPayload({
      ...testGrant(),
      logId: zeroHigh,
      ownerLogId: Uint8Array.from([
        ...new Uint8Array(16),
        ...uuidToBytes(OWNER_ID),
      ]),
    });
    expect(fromWire).toEqual(fromUuid);
    expect(decodeGrantPayload(fromWire).logId).toEqual(uuid);
  });

  it.each<[string, Partial<Grant>]>([
    ["logId", { logId: highOne }],
    ["ownerLogId", { ownerLogId: highOne }],
    ["a 20-byte logId", { logId: new Uint8Array(20) }],
  ])("refuses to encode %s off the wire form", (_name, edit) => {
    expect(() => encodeGrantPayload({ ...testGrant(), ...edit })).toThrow(
      /log id/,
    );
  });
});

describe("toPaddedWire32 / fromPaddedWire32 (ADR-0076)", () => {
  const uuid = uuidToBytes(LOG_ID);
  const wire = Uint8Array.from([...new Uint8Array(16), ...uuid]);

  it("pads a UUID into the high-zero wire form and reads it back", () => {
    expect(toPaddedWire32(uuid)).toEqual(wire);
    expect(toPaddedWire32(wire)).toEqual(wire);
    expect(fromPaddedWire32(wire)).toEqual(uuid);
  });

  it.each<[string, Uint8Array]>([
    ["16 bytes", uuid],
    ["20 bytes", new Uint8Array(20)],
    ["a non-zero high half", Uint8Array.from([0, 0, 0, 9, ...wire.slice(4)])],
  ])("fromPaddedWire32 refuses %s", (_name, value) => {
    expect(() => fromPaddedWire32(value)).toThrow(/log id/);
  });

  it.each<[string, Uint8Array]>([
    ["20 bytes", new Uint8Array(20)],
    ["a non-zero high half", Uint8Array.from([0xff, ...wire.slice(1)])],
  ])("toPaddedWire32 refuses %s", (_name, value) => {
    expect(() => toPaddedWire32(value)).toThrow(/log id/);
  });
});

describe("grant response codec (keys 0-6)", () => {
  it("round-trips encodeGrantForResponse -> decodeGrantResponse", () => {
    const grant = testGrant();
    const idts = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const { grant: decoded, idtimestamp } = decodeGrantResponse(
      encodeGrantForResponse(grant, idts),
    );
    expect(idtimestamp).toEqual(idts);
    expect(bytesToUuid(decoded.logId)).toBe(LOG_ID);
    expect(decoded.grantData).toEqual(new Uint8Array(64).fill(7));
  });
});
