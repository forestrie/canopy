/**
 * The one grant inner-hash pre-image (protocol ADR-0072 D3, ADR-0076):
 * receipt-verify's `grantFieldsInnerHash` and grant-builder's
 * `grantPayloadInnerHash` hash what this returns, so they refuse the same
 * fields.
 */
import { describe, expect, it } from "vitest";
import { encodeCborDeterministic } from "./encode-cbor-deterministic.js";
import { GrantPayloadMismatchError, grantInnerHashPreimage } from "./index.js";
import { hexToBytes } from "./hex-test.js";

const UUID = hexToBytes("0198c1a23b4c7d5e8f60718293a4b5c6");
const WIRE = Uint8Array.from([...new Uint8Array(16), ...UUID]);
const FLAGS = Uint8Array.from([0, 0, 0, 3, 0, 0, 0, 2]);
const DATA = new Uint8Array(64).fill(7);

function fields(edit: (m: Map<number, unknown>) => void = () => {}) {
  const m = new Map<number, unknown>([
    [1, WIRE],
    [2, WIRE],
    [3, FLAGS],
    [4, 14],
    [5, 300],
    [6, DATA],
  ]);
  edit(m);
  return encodeCborDeterministic(m);
}

describe("grantInnerHashPreimage", () => {
  it("is logId ‖ flags32 ‖ maxHeight_be8 ‖ minGrowth_be8 ‖ ownerLogId ‖ grantData", () => {
    expect(grantInnerHashPreimage(fields())).toEqual(
      Uint8Array.from([
        ...WIRE,
        ...new Uint8Array(24),
        ...FLAGS,
        ...[0, 0, 0, 0, 0, 0, 0, 14],
        ...[0, 0, 0, 0, 0, 0, 1, 44],
        ...WIRE,
        ...DATA,
      ]),
    );
  });

  it.each<[string, Uint8Array]>([
    ["bytes that are not deterministic CBOR", new Uint8Array([0xa1])],
    ["an empty map", new Uint8Array([0xa0])],
    ["a seventh key", fields((m) => m.set(7, new Uint8Array(0)))],
    ["key 1 of 20 bytes", fields((m) => m.set(1, new Uint8Array(20)))],
    ["key 3 of 9 bytes", fields((m) => m.set(3, new Uint8Array(9)))],
    ["key 4 negative", fields((m) => m.set(4, -1))],
    ["key 5 a byte string", fields((m) => m.set(5, new Uint8Array(8)))],
    ["key 6 an integer", fields((m) => m.set(6, 0))],
    [
      "key 1 = 01 ‖ 0¹⁵ ‖ uuid (ADR-0076)",
      fields((m) =>
        m.set(1, Uint8Array.from([1, ...new Uint8Array(15), ...UUID])),
      ),
    ],
    [
      "key 2 = 01 ‖ 0¹⁵ ‖ uuid (ADR-0076)",
      fields((m) =>
        m.set(2, Uint8Array.from([1, ...new Uint8Array(15), ...UUID])),
      ),
    ],
  ])("refuses %s as grant_payload_mismatch", (_name, bytes) => {
    let thrown: unknown;
    try {
      grantInnerHashPreimage(bytes);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(GrantPayloadMismatchError);
    expect((thrown as Error).message).toMatch(/^grant_payload_mismatch: /);
  });
});
