/**
 * The k6 statement encoder as k6 runs it: lib/cose.js bundled by esbuild
 * with the flags of `pnpm perf:k6:bundle-canopy-api` (es2020, neutral) and
 * run in a bare V8 context, which, like k6, has no TextEncoder. Its bytes
 * must be the bytes of `@forestrie/encoding`'s `encodeCoseSign1Statement`
 * with a 64-byte placeholder signature, which canopy-api's
 * grant-auth-cose.test.ts decodes as the k6 statement.
 */
import { encodeCoseSign1Statement } from "@forestrie/encoding";
import { build } from "esbuild";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";

interface BundledK6Cose {
  encodeCoseSign1WithKid(payload: Uint8Array, kid: Uint8Array): Uint8Array;
  generateUniquePayloadBytes(counter: number, size?: number): Uint8Array;
  utf8Encode(s: string): Uint8Array;
}

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

/** `[h'a1 04 58 20 01..20', {}, h'', h'00' * 64]`. */
const KID_STATEMENT_GOLDEN =
  "845824a1045820" +
  "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20" +
  "a0" +
  "40" +
  "5840" +
  "00".repeat(64);

const hex = (b: ArrayLike<number>): string =>
  Buffer.from(Array.from(b)).toString("hex");

describe("k6 COSE bundle", () => {
  let k6: BundledK6Cose;
  let context: Record<string, unknown>;

  beforeAll(async () => {
    const out = await build({
      stdin: {
        contents:
          'export * from "./cose.js";\nexport { utf8Encode } from "./text-encoder.js";\n',
        resolveDir: LIB_DIR,
        loader: "js",
      },
      bundle: true,
      platform: "neutral",
      target: "es2020",
      format: "iife",
      globalName: "k6Cose",
      write: false,
      logLevel: "silent",
    });
    context = createContext({});
    runInContext(out.outputFiles[0]!.text, context);
    k6 = context.k6Cose as BundledK6Cose;
  });

  it("installs a TextEncoder where the runtime has none", () => {
    expect(typeof context.TextEncoder).toBe("function");
  });

  it("writes the pinned statement for an empty payload", () => {
    const kid = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const got = hex(k6.encodeCoseSign1WithKid(new Uint8Array(0), kid));
    expect(got).toBe(KID_STATEMENT_GOLDEN);
    expect(
      hex(encodeCoseSign1Statement(new Uint8Array(0), kid, new Uint8Array(64))),
    ).toBe(got);
  });

  it.each([0, 1, 23, 24, 255, 256, 65_536])(
    "matches encodeCoseSign1Statement for a %s-byte payload",
    (size) => {
      const kid = new Uint8Array(32).fill(0xab);
      const payload = Uint8Array.from({ length: size }, (_, i) => i & 0xff);
      const bundled = k6.encodeCoseSign1WithKid(payload, kid);
      expect(hex(bundled)).toBe(
        hex(encodeCoseSign1Statement(payload, kid, new Uint8Array(64))),
      );
    },
  );

  it("builds a payload of the requested size", () => {
    expect(k6.generateUniquePayloadBytes(7, 64).length).toBe(64);
    expect(k6.generateUniquePayloadBytes(7, 4).length).toBe(4);
  });

  // The k6 helper this replaces dropped an unpaired high surrogate's
  // neighbour and wrote a lone surrogate as three bytes; TextEncoder writes
  // U+FFFD (ef bf bd) for any unpaired surrogate.
  it.each([
    ["empty", ""],
    ["ASCII", "k6-1700000000-1-"],
    ["two-byte", "é"],
    ["three-byte", "€"],
    ["a surrogate pair", "😀"],
    ["a lone high surrogate", "\ud800"],
    ["a lone low surrogate", "\udc00"],
    ["a high surrogate before a non-surrogate", "a\ud83dz"],
    ["a high surrogate at the end", "z\ud83d"],
  ])("encodes %s as TextEncoder does", (_name, s) => {
    expect(hex(k6.utf8Encode(s))).toBe(hex(new TextEncoder().encode(s)));
  });
});
