/**
 * Major type 7 under the decoder's ADR-0072 D6 profile: every well-formed
 * simple value decodes, `undefined` included, each to its own type, and a
 * float only in the shortest width that preserves its value, with NaN only as
 * `f9 7e00` (RFC 8949 §4.2.2). The shared vectors pin the same rules under an
 * unread protected-header label (checkpoint-receipt-kat39.test.ts).
 */
import { describe, expect, it } from "vitest";
import { CborFloat } from "./cbor-float.js";
import { CborSimple } from "./cbor-simple.js";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";

const fromHex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

describe("major type 7 decoding", () => {
  it("decodes simple values and floats to their own types, never to a number", () => {
    // A float must not arrive as a JS number: a reader has to be able to tell
    // `f9 4800` (half 8.0) from `08` (the uint 8) before it trusts a size.
    const header = decodeCborDeterministic(
      fromHex("a4012607f93c0019018b033a0001018c08"),
    ) as Map<number, unknown>;
    const skipped = header.get(7);
    expect(skipped).toBeInstanceOf(CborFloat);
    expect((skipped as CborFloat).value).toBe(1);
    expect(header.get(-65933)).toBe(8);

    const simple = decodeCborDeterministic(fromHex("f828"));
    expect(simple).toBeInstanceOf(CborSimple);
    expect((simple as CborSimple).value).toBe(40);

    // Immediate simple values 0–19; 20–22 are false/true/null.
    expect((decodeCborDeterministic(fromHex("f0")) as CborSimple).value).toBe(
      16,
    );
    expect(decodeCborDeterministic(fromHex("f4"))).toBe(false);
    expect(decodeCborDeterministic(fromHex("f5"))).toBe(true);
    expect(decodeCborDeterministic(fromHex("f6"))).toBeNull();

    // `f7` (undefined) is simple value 23, so a map entry holding it is never
    // mistaken for an absent one.
    const undef = decodeCborDeterministic(fromHex("f7"));
    expect(undef).toBeInstanceOf(CborSimple);
    expect((undef as CborSimple).value).toBe(23);
    expect(
      (decodeCborDeterministic(fromHex("a107f7")) as Map<number, unknown>).has(
        7,
      ),
    ).toBe(true);

    // 1.0 is exact as a half, so only `f9 3c00` decodes; the single and the
    // double forms have a shorter exact form and are rejected.
    const one = decodeCborDeterministic(fromHex("f93c00"));
    expect(one).toBeInstanceOf(CborFloat);
    expect((one as CborFloat).value).toBe(1);
    for (const h of ["fa3f800000", "fb3ff0000000000000"]) {
      expect(() => decodeCborDeterministic(fromHex(h))).toThrow(
        /not in shortest form/,
      );
    }
  });

  it("accepts a float only in its shortest exactly-representable width", () => {
    // RFC 8949 §4.2.2 preferred serialization: the shortest width that
    // preserves the value, and every NaN as `f9 7e00` (ADR-0072 D6.3).
    const SHORTEST: readonly (readonly [string, string, number])[] = [
      // half is enough: normals, subnormals, ±0, ±Inf, the canonical NaN
      ["half 1.0", "f93c00", 1],
      ["half 1.5", "f93e00", 1.5],
      ["half 3.5", "f94300", 3.5],
      ["half -2.0", "f9c000", -2],
      ["half 65504 (largest finite half)", "f97bff", 65504],
      ["half 2^-24 (smallest half subnormal)", "f90001", 2 ** -24],
      ["half +0.0", "f90000", 0],
      ["half -0.0", "f98000", -0],
      ["half +Inf", "f97c00", Infinity],
      ["half -Inf", "f9fc00", -Infinity],
      // single is the shortest exact width
      ["single 2^-25 (below the half subnormal floor)", "fa33000000", 2 ** -25],
      ["single 65536 (beyond the half range)", "fa47800000", 65536],
      ["single 3.4028234663852886e38", "fa7f7fffff", 3.4028234663852886e38],
      // double is the shortest exact width
      ["double 0.1", "fb3fb999999999999a", 0.1],
      ["double 1/3", "fb3fd5555555555555", 1 / 3],
      // These bytes are 1.0000000000671607e300, not 1e300 exactly (1e300 is
      // `fb 7e37e43c8800759c`). Same class either way: exact in neither half
      // nor single.
      [
        "double 1.0000000000671607e300",
        "fb7e37e43c880759db",
        1.0000000000671607e300,
      ],
      ["double 16777217 (not exact in single)", "fb4170000010000000", 16777217],
    ];
    for (const [name, h, value] of SHORTEST) {
      const f = decodeCborDeterministic(fromHex(h));
      expect(f, name).toBeInstanceOf(CborFloat);
      expect((f as CborFloat).value, name).toBe(value);
    }

    const NOT_SHORTEST: readonly (readonly [string, string])[] = [
      ["single 1.0 → half", "fa3f800000"],
      ["double 1.0 → half", "fb3ff0000000000000"],
      ["single 0.125 → half", "fa3e000000"],
      ["single +0.0 → half", "fa00000000"],
      ["single +Inf → half", "fa7f800000"],
      ["double +Inf → half", "fb7ff0000000000000"],
      ["double 2^-25 → single", "fb3e60000000000000"],
      ["double 3.4028234663852886e38 → single", "fb47efffffe0000000"],
      // every NaN re-encodes as f9 7e00, so only f9 7e00 itself survives
      ["single NaN → f97e00", "fa7fc00000"],
      ["double NaN → f97e00", "fb7ff8000000000000"],
      ["half NaN payload 7e01 → f97e00", "f97e01"],
    ];
    for (const [name, h] of NOT_SHORTEST) {
      expect(() => decodeCborDeterministic(fromHex(h)), name).toThrow(
        /not in shortest form/,
      );
    }

    // ...and the one NaN that is preferred decodes.
    expect(
      (decodeCborDeterministic(fromHex("f97e00")) as CborFloat).value,
    ).toBeNaN();
  });

  it("rejects the malformed major-type-7 forms as bare items too", () => {
    expect(() => decodeCborDeterministic(fromHex("fc"))).toThrow(
      /malformed additional info 28/,
    );
    expect(() => decodeCborDeterministic(fromHex("fd"))).toThrow(
      /malformed additional info 29/,
    );
    expect(() => decodeCborDeterministic(fromHex("fe"))).toThrow(
      /malformed additional info 30/,
    );
    expect(() => decodeCborDeterministic(fromHex("ff"))).toThrow(/break code/);
    expect(() => decodeCborDeterministic(fromHex("f81f"))).toThrow(/below 32/);
    expect(() => decodeCborDeterministic(fromHex("f93c"))).toThrow(
      /unexpected end of input/,
    );
  });
});
