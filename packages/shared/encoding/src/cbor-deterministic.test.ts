/**
 * Correctness gate for the @forestrie/encoding CBOR codec: cross-check the
 * encoder and decoder against the INDEPENDENT `cbor` reference library (not
 * cbor-x) over a corpus, plus round-trips and §4.2/M-L behaviours.
 * status-2607-03-remove-cbor-x-for-scitt-cose-canonicity.
 */
import cbor from "cbor";
import { describe, expect, it } from "vitest";
import { encodeCborDeterministic } from "./encode-cbor-deterministic.js";
import { CborTag } from "./cbor-tag.js";
import { decodeCborDeterministic } from "./decode-cbor-deterministic.js";

const hex = (u8: Uint8Array) => Buffer.from(u8).toString("hex");

function assertNoTags(value: unknown): void {
  if (value instanceof cbor.Tagged) throw new Error(`tag ${value.tag}`);
  if (Array.isArray(value)) value.forEach(assertNoTags);
  else if (value instanceof Map)
    for (const [k, v] of value) {
      assertNoTags(k);
      assertNoTags(v);
    }
}

/** Structural deep-equal that treats our Map output and cbor's object/Map alike. */
function normalize(v: unknown): unknown {
  if (v instanceof Uint8Array || Buffer.isBuffer(v))
    return hex(new Uint8Array(v as Uint8Array));
  if (Array.isArray(v)) return v.map(normalize);
  if (v instanceof Map) {
    const o: Record<string, unknown> = {};
    for (const [k, val] of v) o[String(k)] = normalize(val);
    return { __map: o };
  }
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) o[k] = normalize(val);
    return { __map: o };
  }
  if (typeof v === "bigint") return `bi:${v}`;
  return v;
}

const CORPUS: unknown[] = [
  0,
  23,
  24,
  255,
  256,
  65535,
  65536,
  1000000,
  Number.MAX_SAFE_INTEGER,
  -1,
  -24,
  -256,
  -65931,
  true,
  false,
  null,
  "application/forestrie.delegation+cbor",
  new Uint8Array([]),
  new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
  new Uint8Array(64).fill(0x11),
  [1, 2, 3],
  [
    new Uint8Array([1]),
    new Map([[4, new Uint8Array([9])]]),
    null,
    new Uint8Array([2]),
  ],
  new Map<number, unknown>([
    [1, -7],
    [3, "ct"],
    [4, new Uint8Array([0xaa])],
  ]),
  // Key 2 (`02`) beside the 3-byte uint key 396: the encoder and the decoder
  // share one comparator (bytewise, canonical-key-order.ts), so mixed-length
  // keys round-trip. Keys whose bytewise and length-first orders differ are
  // pinned on their own below.
  new Map<number, unknown>([
    [2, new Uint8Array([1, 2])],
    [
      396,
      new Map<number, unknown>([
        [
          -1,
          [
            new Map<number, unknown>([
              [1, 0],
              [2, [new Uint8Array(32).fill(3)]],
            ]),
          ],
        ],
      ]),
    ],
  ]),
  { type: "about:blank", title: "x", status: 404 },
];

describe("@forestrie/encoding CBOR codec vs reference `cbor`", () => {
  it.each(CORPUS.map((v, i): [number, unknown] => [i, v]))(
    "encode #%i decodes tag-free under reference cbor",
    (_i, value) => {
      const bytes = encodeCborDeterministic(value);
      expect(hex(bytes)).not.toContain("d840");
      expect(hex(bytes)).not.toContain("d90103");
      const ref = cbor.decodeFirstSync(Buffer.from(bytes));
      assertNoTags(ref);
      expect(normalize(ref)).toEqual(normalize(value));
    },
  );

  it.each(CORPUS.map((v, i): [number, unknown] => [i, v]))(
    "own encode→decode round-trips #%i",
    (_i, value) => {
      const rt = decodeCborDeterministic(encodeCborDeterministic(value));
      expect(normalize(rt)).toEqual(normalize(value));
    },
  );

  it("decodes reference-`cbor`-canonical bytes identically", () => {
    // Independent canonical encoder → our decoder. Use Buffer (not Uint8Array)
    // so `cbor` emits a plain bstr — `cbor`, like cbor-x, tags a Uint8Array.
    const value = new Map<number, unknown>([
      [1, -7],
      [4, Buffer.from([1, 2, 3])],
    ]);
    const refBytes = cbor.encodeCanonical(value);
    const ours = decodeCborDeterministic(new Uint8Array(refBytes));
    expect(ours).toBeInstanceOf(Map);
    expect(hex((ours as Map<number, Uint8Array>).get(4)!)).toBe("010203");
  });

  it("decodes maps to JS Map (not object) so .get(label) works", () => {
    const bytes = encodeCborDeterministic(new Map([[-65931, "peaks"]]));
    const m = decodeCborDeterministic(bytes) as Map<number, unknown>;
    expect(m).toBeInstanceOf(Map);
    expect(m.get(-65931)).toBe("peaks");
  });

  it("round-trips a COSE tag(18) via CborTag / unwrap", () => {
    const inner = encodeCborDeterministic([
      new Uint8Array([1]),
      new Map(),
      null,
      new Uint8Array([2]),
    ]);
    const tagged = new Uint8Array([0xd2, ...inner]); // 0xd2 = tag(18)
    const decoded = decodeCborDeterministic(tagged);
    expect(decoded).toBeInstanceOf(CborTag);
    expect((decoded as CborTag).tag).toBe(18);
  });

  it("shortest-form integers (no 8-byte bignum for small values)", () => {
    expect(hex(encodeCborDeterministic(0))).toBe("00");
    expect(hex(encodeCborDeterministic(0n))).toBe("00");
    expect(hex(encodeCborDeterministic(1000000))).toBe("1a000f4240");
  });

  it("§4.2.1 map key ordering round-trips for single-byte keys", () => {
    // `02`, `0a`, `20`: all one byte, so the bytewise order of the encodings
    // is simply 2, 10, -1.
    const bytes = encodeCborDeterministic(
      new Map([
        [10, 1],
        [2, 2],
        [-1, 3],
      ]),
    );
    const m = decodeCborDeterministic(bytes) as Map<number, number>;
    expect([...m.keys()]).toEqual([2, 10, -1]);
  });

  it("sorts keys bytewise where length-first order differs: {100, -1}", () => {
    // RFC 8949 §4.2.1 sorts keys in the bytewise order of their encodings
    // (ADR-0072 D6). -1 is `20` (1 byte), 100 is `1864` (2 bytes): bytewise
    // puts 100 first, where RFC 7049's length-first order put -1 first.
    const bytes = encodeCborDeterministic(
      new Map([
        [-1, 2],
        [100, 1],
      ]),
    );
    expect(hex(bytes)).toBe("a21864012002");
    expect([
      ...(decodeCborDeterministic(bytes) as Map<number, number>).entries(),
    ]).toEqual([
      [100, 1],
      [-1, 2],
    ]);
    // The length-first order of the same map is out of order.
    expect(() =>
      decodeCborDeterministic(
        new Uint8Array(Buffer.from("a22002186401", "hex")),
      ),
    ).toThrow(
      expect.objectContaining({
        reason: "key_order",
        message: expect.stringMatching(/out of canonical order/),
      }),
    );
  });

  it("sorts text keys bytewise, after every integer key", () => {
    // A text key's head is `6x`/`78`, above every integer head, and text keys
    // of 24 bytes or more (`78 18 ...`) sort after the shorter ones.
    const long = "a".repeat(24);
    const bytes = encodeCborDeterministic(
      new Map<number | string, number>([
        [long, 3],
        ["b", 2],
        [-65933, 1],
        [1, 0],
      ]),
    );
    const m = decodeCborDeterministic(bytes) as Map<number | string, number>;
    expect([...m.keys()]).toEqual([1, -65933, "b", long]);
  });

  // V42: a text string that is not UTF-8 is malformed, the reason the
  // protocol reference gives it; there is no separate UTF-8 reason.
  it.each([
    ["0xff", "61ff"],
    ["a lone continuation byte", "6180"],
    ["a truncated two-byte sequence", "61c3"],
    ["an overlong encoding of /", "62c0af"],
    ["a UTF-16 surrogate", "63eda080"],
  ])("refuses a text string that is not UTF-8 (%s) as malformed", (_n, h) => {
    expect(() =>
      decodeCborDeterministic(new Uint8Array(Buffer.from(h, "hex"))),
    ).toThrow(
      expect.objectContaining({
        reason: "malformed",
        message: expect.stringMatching(/UTF-8/),
      }),
    );
  });

  it("nests arrays, maps and tags at most 16 deep (ADR-0072 D6)", () => {
    // The top item is depth 0, so sixteen arrays put the integer at depth 16.
    const nest = (depth: number): unknown =>
      depth === 0 ? 0 : [nest(depth - 1)];
    const deepest = encodeCborDeterministic(nest(16));
    expect(hex(deepest)).toBe("81".repeat(16) + "00");
    expect(normalize(decodeCborDeterministic(deepest))).toEqual(
      normalize(nest(16)),
    );
    // A map and a tag each count as a level too: {0: 1([0])} is depth 3.
    expect(() =>
      decodeCborDeterministic(
        new Uint8Array(Buffer.from("81".repeat(13) + "a100c18100", "hex")),
      ),
    ).not.toThrow();

    const tooDeep = new Uint8Array(Buffer.from("81".repeat(17) + "00", "hex"));
    expect(() => decodeCborDeterministic(tooDeep)).toThrow(
      expect.objectContaining({ reason: "nesting_too_deep" }),
    );
    expect(() =>
      decodeCborDeterministic(
        new Uint8Array(Buffer.from("81".repeat(14) + "a100c18100", "hex")),
      ),
    ).toThrow(expect.objectContaining({ reason: "nesting_too_deep" }));
    expect(() => encodeCborDeterministic(nest(17))).toThrow(/nesting/);
  });

  it("rejects duplicate map keys (§4.2 unique-keys)", () => {
    expect(() =>
      encodeCborDeterministic(
        new Map<unknown, unknown>([
          [1, "a"],
          [1n, "b"],
        ]),
      ),
    ).toThrow(/duplicate/);
  });

  it("skips undefined object properties; throws on top-level undefined", () => {
    const bytes = encodeCborDeterministic({ a: 1, b: undefined });
    const m = decodeCborDeterministic(bytes) as Map<string, unknown>;
    expect([...m.keys()]).toEqual(["a"]);
    expect(() => encodeCborDeterministic(undefined)).toThrow();
  });

  it("throws on non-integer numbers and deep nesting / indefinite input", () => {
    expect(() => encodeCborDeterministic(1.5)).toThrow();
    expect(() => decodeCborDeterministic(new Uint8Array([0x9f, 0xff]))).toThrow(
      /indefinite/,
    );
    expect(() => decodeCborDeterministic(new Uint8Array([0x00, 0x00]))).toThrow(
      /trailing/,
    );
  });

  it("round-trips a map with a 5-byte negative key (tree-size label range) and an 8-byte uint value", () => {
    // -65933 is COSE_LABEL_TREE_SIZE_2 (ADR-0066 D3 as amended 2026-09-20):
    // encodes as a 5-byte negative int (`3a 00 01 01 8c`). Pair it with a uint
    // value above Number.MAX_SAFE_INTEGER so the decoder must return a bigint
    // (ai=27, 8-byte argument, `1b ...`).
    const bigValue = 2n ** 60n; // > 2^53, forces bigint on decode
    const bytes = encodeCborDeterministic(new Map([[-65933, bigValue]]));
    expect(hex(bytes)).toBe(
      `a13a0001018c1b${bigValue.toString(16).padStart(16, "0")}`,
    );
    const decoded = decodeCborDeterministic(bytes) as Map<number, bigint>;
    expect(decoded).toBeInstanceOf(Map);
    expect(decoded.get(-65933)).toBe(bigValue);
  });
});
