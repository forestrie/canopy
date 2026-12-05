/**
 * The shared -01 vectors (protocol `vectors/fixtures/mmr-profile-01.json`
 * at rules-v3.0.0), every row that applies to a TypeScript verifier: entry
 * digests (D2, D3), receipts of inclusion, peak receipts (D9) and
 * transparent statements (D5, ADR-0073).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { buildSync } from "esbuild";
import { describe, expect, it } from "vitest";
import {
  decodeCborDeterministic,
  encodeCborDeterministic,
} from "@forestrie/encoding";
import { indexHeight } from "@forestrie/merklelog";
import {
  decodeInclusionReceipt,
  encodeInclusionReceipt,
} from "../src/inclusion-receipt.js";
import {
  extractLeafEndorsement,
  grantCommitmentHashFromGrant,
  HEADER_FORESTRIE_GRANT_V0,
  HEADER_RECEIPTS,
  readStatementEnvelope,
  readUnprotectedHeader,
  readUnprotectedLabel,
  statementEntryDigest,
  ReceiptRefusal,
  type StatementEnvelope,
  verifyInclusionReceipt,
  verifyPeakReceipt,
  verifyTransparentStatement,
} from "../src/index.js";
import {
  grantFromVector,
  hex,
  importVectorKey,
  loadProfile01,
  toHex,
  type Entry,
  type Verdict,
} from "./helpers/profile-01-vectors.js";

const v = loadProfile01();
const sealer = await importVectorKey(v.keys.sealer);
const grantOwner = await importVectorKey(v.keys.grant_owner);

async function entryDigestOf(entry: Entry): Promise<Uint8Array> {
  return entry.kind === "grant"
    ? grantCommitmentHashFromGrant(grantFromVector(entry.grant))
    : statementEntryDigest(hex(entry.statement_hex));
}

/** A library result as the vectors write a verdict. */
function verdict(
  r: { ok: boolean; reason?: string },
  accept: Record<string, unknown>,
): Verdict {
  return r.ok
    ? { result: "accept", ...accept }
    : { result: "reject", reason: r.reason! };
}

const rows = <T extends { name: string }>(xs: T[]) =>
  xs.map((x) => [x.name, x] as const);

describe("statements: entry-digest (D2, V33)", () => {
  it.each(rows(v.statements))("%s", async (_n, row) => {
    let got: Verdict;
    try {
      got = {
        result: "accept",
        entry_digest_hex: toHex(
          await statementEntryDigest(hex(row.statement_hex)),
        ),
      };
    } catch (err) {
      if (!(err instanceof ReceiptRefusal)) throw err;
      got = { result: "reject", reason: err.reason };
    }
    expect(got).toEqual(row.expect);
  });

  it.each(rows(v.statements.filter((r) => r.expect.result === "accept")))(
    "%s: endorsement extraction leaves the unprotected header undecoded",
    (_n, row) => {
      expect(extractLeafEndorsement(hex(row.statement_hex))).toEqual({
        kind: "missing",
      });
    },
  );

  it("compares text labels by value, a leading BOM included", async () => {
    // Protected {"\u{feff}a": 1, "a": 2}: two labels, not one twice.
    const protectedHeader = [
      0xa2, 0x64, 0xef, 0xbb, 0xbf, 0x61, 0x01, 0x61, 0x61, 0x02,
    ];
    const statement = new Uint8Array([
      0xd2,
      0x84,
      0x4a,
      ...protectedHeader,
      0xa0,
      0xf6,
      0x40,
    ]);
    await expect(statementEntryDigest(statement)).resolves.toHaveLength(32);
  });

  it.each([
    [
      "a text label repeated by value, one head indefinite",
      "a2616101" + "7f6161ff02",
      "protected_header_invalid",
    ],
    ["text label 1 is not integer label 1", "a2012661310" + "2", undefined],
  ])("%s", async (_n, protectedHex, reason) => {
    const prot = hex(protectedHex);
    const statement = new Uint8Array([
      0xd2,
      0x84,
      0x40 + prot.length,
      ...prot,
      0xa0,
      0xf6,
      0x40,
    ]);
    const got = statementEntryDigest(statement);
    if (reason) {
      await expect(got).rejects.toMatchObject({ reason });
    } else {
      await expect(got).resolves.toHaveLength(32);
    }
  });
});

describe("log entries: entry-digests and leaves", () => {
  it.each(v.log.entries.map((e) => [e.mmr_index, e] as const))(
    "entry at %i",
    async (_i, e) => {
      expect(toHex(await entryDigestOf(e))).toBe(e.entry_digest_hex);
    },
  );
});

describe("inclusion_receipts", () => {
  it.each(rows(v.inclusion_receipts))("%s", async (_n, row) => {
    const entryDigest = await entryDigestOf(row.entry);
    expect(toHex(entryDigest)).toBe(row.entry.entry_digest_hex);
    const r = await verifyInclusionReceipt({
      receiptCbor: hex(row.receipt_hex),
      entryDigest,
      verifyKeys: [sealer],
    });
    expect(
      verdict(r, { peak_hex: r.inclusion && toHex(r.inclusion.peak) }),
    ).toEqual(row.expect);
  });

  it.each(rows(v.inclusion_receipts.filter((r) => r.peak_index !== undefined)))(
    "%s, as the receipt of its peak (D9)",
    async (_n, row) => {
      const p = row.peak_index!;
      const r = await verifyPeakReceipt({
        receiptCbor: hex(row.receipt_hex),
        peak: hex(v.log.nodes_hex[p]!),
        verifyKeys: [sealer],
        leafEntryDigest:
          indexHeight(BigInt(p)) === 0
            ? await entryDigestOf(row.entry)
            : undefined,
      });
      expect(
        verdict(r, {
          peak_hex: r.ok ? v.log.nodes_hex[Number(r.mmrIndex)] : "",
        }),
      ).toEqual(row.expect);
    },
  );
});

describe("peak_receipts", () => {
  it.each(rows(v.peak_receipts))("%s", async (_n, row) => {
    expect(row.peak_hex).toBe(
      v.log.accumulator.peaks_hex[
        v.log.accumulator.peak_indices.indexOf(row.peak_index)
      ],
    );
    const leaf = v.log.entries.find((e) => e.mmr_index === row.peak_index);
    const r = await verifyPeakReceipt({
      receiptCbor: hex(row.receipt_hex),
      peak: hex(row.peak_hex),
      verifyKeys: [sealer],
      leafEntryDigest: leaf && (await entryDigestOf(leaf)),
    });
    expect(r).toMatchObject({ ok: true, mmrIndex: BigInt(row.peak_index) });
  });

  // V35: index 2^64-1 is refused as path_too_long. The proof is unprotected,
  // so anyone can rewrite a genuine peak receipt's index to it; with the
  // entry-digest the leaf cannot even be built.
  it.each([
    ["without the entry-digest", false],
    ["with the entry-digest", true],
  ] as const)(
    "refuses a peak receipt at index 2^64-1 as path_too_long, %s",
    async (_n, withDigest) => {
      const row = v.peak_receipts.find((r) =>
        v.log.entries.some((e) => e.mmr_index === r.peak_index),
      )!;
      const leaf = v.log.entries.find((e) => e.mmr_index === row.peak_index)!;
      const receipt = decodeInclusionReceipt(hex(row.receipt_hex));
      receipt.proofs[0]!.mmrIndex = (1n << 64n) - 1n;
      const r = await verifyPeakReceipt({
        receiptCbor: encodeInclusionReceipt(receipt),
        peak: hex(row.peak_hex),
        verifyKeys: [sealer],
        leafEntryDigest: withDigest ? await entryDigestOf(leaf) : undefined,
      });
      expect(r).toMatchObject({
        ok: false,
        stage: "parse",
        reason: "path_too_long",
      });
    },
  );

  it("refuses a peak receipt under a key that did not sign it", async () => {
    const row = v.peak_receipts[0]!;
    const r = await verifyPeakReceipt({
      receiptCbor: hex(row.receipt_hex),
      peak: hex(row.peak_hex),
      verifyKeys: [grantOwner],
    });
    expect(r).toMatchObject({ ok: false, reason: "signature_invalid" });
  });
});

describe("transparent_statements (D5, ADR-0073, V32)", () => {
  it.each(rows(v.transparent_statements))("%s", async (_n, row) => {
    const r = await verifyTransparentStatement({
      transparentStatement: hex(row.transparent_statement_hex),
      kind: row.kind,
      minted: row.minted ?? false,
      trustKeys: [sealer],
      grantOwnerKeys: [grantOwner],
    });
    expect(
      verdict(r, {
        receipt_index: r.receiptIndex,
        entry_digest_hex: r.entryDigest && toHex(r.entryDigest),
      }),
    ).toEqual(row.expect);
  });

  it.each([
    ...rows(v.transparent_statements),
    // 394 holds a value 16 levels below it: at the bound, so both read it.
    [
      "394 at the nesting bound",
      {
        transparent_statement_hex: toHex(
          (() => {
            const env = readStatementEnvelope(
              hex(v.transparent_statements[0]!.transparent_statement_hex),
            );
            return new Uint8Array([
              0xd2,
              0x84,
              ...env.protectedItem,
              0xa1,
              0x19,
              0x01,
              0x8a,
              ...new Uint8Array(16).fill(0x81),
              0x00,
              ...env.payloadItem,
              ...env.signatureItem,
            ]);
          })(),
        ),
      },
    ] as const,
    // A key 17 levels deep is skipped as a label no reader asks for (V42,
    // D4): it must not stop either reader returning the receipts at 394.
    [
      "a 17-deep key beside 394",
      {
        transparent_statement_hex: toHex(
          (() => {
            const env = readStatementEnvelope(
              hex(v.transparent_statements[0]!.transparent_statement_hex),
            );
            const receipts = readUnprotectedLabel(env, HEADER_RECEIPTS);
            return new Uint8Array([
              0xd2,
              0x84,
              ...env.protectedItem,
              0xa2,
              ...new Uint8Array(17).fill(0x81),
              0x00,
              0x00,
              0x19,
              0x01,
              0x8a,
              ...encodeCborDeterministic(receipts),
              ...env.payloadItem,
              ...env.signatureItem,
            ]);
          })(),
        ),
      },
    ] as const,
  ])(
    "%s: the whole unprotected header and a one-label read agree",
    (_n, row) => {
      let env: StatementEnvelope;
      try {
        env = readStatementEnvelope(hex(row.transparent_statement_hex));
      } catch (err) {
        if (!(err instanceof ReceiptRefusal)) throw err;
        return;
      }
      const read = (f: () => unknown) => {
        try {
          return f();
        } catch (err) {
          if (!(err instanceof ReceiptRefusal)) throw err;
          return err.reason;
        }
      };
      for (const label of [HEADER_RECEIPTS, HEADER_FORESTRIE_GRANT_V0]) {
        expect(read(() => readUnprotectedLabel(env, label))).toEqual(
          read(() => readUnprotectedHeader(env).get(label)),
        );
      }
    },
  );

  // The unprotected value is read as the reference reads it: tags are
  // dropped and add no depth, and a 394 or -65538 value nested deeper than
  // the bound is refused by its own rule (receipt_count,
  // grant_payload_mismatch), not as an unreadable envelope.
  it.each([
    [
      "accept/statement-one-receipt",
      "17 tags around the receipt",
      (r: Uint8Array) => [
        0xa1,
        0x19,
        0x01,
        0x8a,
        0x81,
        ...new Uint8Array(17).fill(0xc1),
        ...encodeCborDeterministic(r),
      ],
      undefined,
    ],
    [
      "accept/statement-one-receipt",
      "a 394 value 17 arrays deep",
      () => [0xa1, 0x19, 0x01, 0x8a, ...new Uint8Array(17).fill(0x81), 0x00],
      "receipt_count",
    ],
    [
      "accept/grant-one-receipt",
      "a -65538 value 17 arrays deep",
      (r: Uint8Array) => [
        0xa2,
        0x19,
        0x01,
        0x8a,
        ...encodeCborDeterministic([r]),
        0x3a,
        0x00,
        0x01,
        0x00,
        0x01,
        ...new Uint8Array(17).fill(0x81),
        0x00,
      ],
      "grant_payload_mismatch",
    ],
    [
      "accept/statement-one-receipt",
      "a later duplicate 394 that is not an array",
      (r: Uint8Array) => [
        0xa2,
        0x19,
        0x01,
        0x8a,
        ...encodeCborDeterministic([r]),
        0x19,
        0x01,
        0x8a,
        0x00,
      ],
      "receipt_count",
    ],
    [
      "accept/statement-one-receipt",
      "a later duplicate 394 that is the receipts",
      (r: Uint8Array) => [
        0xa2,
        0x19,
        0x01,
        0x8a,
        0x00,
        0x19,
        0x01,
        0x8a,
        ...encodeCborDeterministic([r]),
      ],
      undefined,
    ],
    [
      "accept/statement-one-receipt",
      "a text key that is not UTF-8 beside 394",
      (r: Uint8Array) => [
        0xa2,
        0x62,
        0xff,
        0xfe,
        0x00,
        0x19,
        0x01,
        0x8a,
        ...encodeCborDeterministic([r]),
      ],
      "envelope_malformed",
    ],
  ] as const)(
    "%s: %s reads as the reference reads it",
    async (name, _n, unprotected, reason) => {
      const row = v.transparent_statements.find((r) => r.name === name)!;
      const env = readStatementEnvelope(hex(row.transparent_statement_hex));
      const receipt = (
        readUnprotectedLabel(env, HEADER_RECEIPTS) as Uint8Array[]
      )[0]!;
      const statement = new Uint8Array([
        0xd2,
        0x84,
        ...env.protectedItem,
        ...unprotected(receipt),
        ...env.payloadItem,
        ...env.signatureItem,
      ]);
      const r = await verifyTransparentStatement({
        transparentStatement: statement,
        kind: row.kind,
        minted: row.minted ?? false,
        trustKeys: [sealer],
        grantOwnerKeys: [grantOwner],
      });
      expect(
        verdict(r, {
          receipt_index: r.receiptIndex,
          entry_digest_hex: r.entryDigest && toHex(r.entryDigest),
        }),
      ).toEqual(
        reason === undefined ? row.expect : { result: "reject", reason },
      );
    },
  );

  it("readUnprotectedLabel: a receipt at 394 is a view onto the statement", () => {
    const row = v.transparent_statements.find(
      (r) => r.name === "accept/statement-one-receipt",
    )!;
    const statement = hex(row.transparent_statement_hex);
    const env = readStatementEnvelope(statement);
    const [receipt] = readUnprotectedLabel(
      env,
      HEADER_RECEIPTS,
    ) as Uint8Array[];
    expect(receipt!.buffer).toBe(statement.buffer);
  });

  // D4: the unprotected header is not committed, so a label beside 394,
  // however deep (2000 arrays, as the statements row
  // accept/unprotected-label-deeply-nested), changes nothing. Only 394 is
  // decoded; the rest is skipped without recursion.
  it("accept/statement-one-receipt: a deeply nested label beside 394 changes nothing", async () => {
    const row = v.transparent_statements.find(
      (r) => r.name === "accept/statement-one-receipt",
    )!;
    const env = readStatementEnvelope(hex(row.transparent_statement_hex));
    expect(env.unprotectedItem[0]).toBe(0xa1);
    const statement = new Uint8Array([
      0xd2,
      0x84,
      ...env.protectedItem,
      0xa2,
      ...env.unprotectedItem.subarray(1),
      ...[0x3a, 0x00, 0x01, 0x11, 0x6f], // -70000
      ...new Uint8Array(2000).fill(0x81),
      0x00,
      ...env.payloadItem,
      ...env.signatureItem,
    ]);
    const r = await verifyTransparentStatement({
      transparentStatement: statement,
      kind: row.kind,
      minted: row.minted ?? false,
      trustKeys: [sealer],
      grantOwnerKeys: [grantOwner],
    });
    expect(
      verdict(r, {
        receipt_index: r.receiptIndex,
        entry_digest_hex: r.entryDigest && toHex(r.entryDigest),
      }),
    ).toEqual(row.expect);
  });

  // The envelope skips the unprotected header in constant memory: a 4 MiB
  // statement whose one label nests arrays to the byte limit is admitted
  // inside a Worker capped at 64 MB of old generation (a frame per level
  // would need hundreds of MB).
  it("accept/statement-one-receipt: a 4 MiB nested label is skipped in constant memory", async () => {
    const row = v.transparent_statements.find(
      (r) => r.name === "accept/statement-one-receipt",
    )!;
    const env = readStatementEnvelope(hex(row.transparent_statement_hex));
    const tail = new Uint8Array([
      0x00,
      ...env.payloadItem,
      ...env.signatureItem,
    ]);
    const head = new Uint8Array([
      0xd2,
      0x84,
      ...env.protectedItem,
      0xa1,
      0x3a,
      0x00,
      0x01,
      0x11,
      0x6f, // -70000
    ]);
    const statement = new Uint8Array(4 * 1024 * 1024);
    statement.set(head);
    statement.fill(0x81, head.length, statement.length - tail.length);
    statement.set(tail, statement.length - tail.length);
    const dir = mkdtempSync(join(tmpdir(), "envelope-nesting-"));
    const bundle = join(dir, "bundle.mjs");
    buildSync({
      entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: bundle,
      logLevel: "silent",
    });
    const worker = new Worker(
      `import { parentPort, workerData } from "node:worker_threads";
       import { readStatementEnvelope } from ${JSON.stringify(bundle)};
       parentPort.postMessage(
         readStatementEnvelope(workerData).unprotectedItem.length,
       );`,
      {
        eval: true,
        workerData: statement,
        resourceLimits: { maxOldGenerationSizeMb: 64 },
      },
    );
    const length = await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    // the map head, the label, the arrays and the leaf 0x00
    expect(length).toBe(
      1 + 5 + (statement.length - head.length - tail.length) + 1,
    );
  }, 60_000);

  // D2: the envelope's skip of the unprotected header still holds every
  // item in it to shortest heads, definite lengths and well-formed heads.
  it.each([
    ["a head that is not shortest", [0x18, 0x01], "envelope_not_shortest_form"],
    ["an indefinite length", [0x9f, 0xff], "envelope_not_shortest_form"],
    ["a two-byte simple value below 32", [0xf8, 0x10], "envelope_malformed"],
    ["a reserved head", [0x1c], "envelope_malformed"],
    ["a stray break", [0xff], "envelope_malformed"],
  ] as const)(
    "refuses %s inside an unprotected label as %s",
    (_n, bad, reason) => {
      const row = v.transparent_statements.find(
        (r) => r.name === "accept/statement-one-receipt",
      )!;
      const env = readStatementEnvelope(hex(row.transparent_statement_hex));
      const statement = new Uint8Array([
        0xd2,
        0x84,
        ...env.protectedItem,
        0xa1,
        0x00,
        0x81, // an array holding the bad item
        ...bad,
        ...env.payloadItem,
        ...env.signatureItem,
      ]);
      expect(() => readStatementEnvelope(statement)).toThrowError(
        expect.objectContaining({ reason }),
      );
    },
  );

  // readUnprotectedLabel keeps nothing per nesting level either: a key that
  // cannot equal an integer label is skipped in constant memory, tags in
  // front of an integer key are stepped over, and the matched value is read
  // under the nesting bound, so a value nested to the byte limit is
  // skipped and read as null. Each runs in a Worker capped at 64 MB.
  it.each([
    ["a value at 394 nested to the byte limit", "deepValue", null],
    ["a key of nested arrays beside 394", "deepKey", 0],
    ["a key of nested tags on 394", "deepTags", 0],
    // The protected header is read in constant memory too: a 1 MB alg or
    // label of empty maps must not be built as 1M maps.
    ["a 1 MB protected alg of empty maps", "protectedAlg", 0],
    [
      "a 1 MB protected label of empty maps",
      "protectedLabel",
      "protected_header_invalid",
    ],
  ] as const)(
    "readUnprotectedLabel: %s in constant memory",
    async (_n, shape, expected) => {
      const row = v.transparent_statements.find(
        (r) => r.name === "accept/statement-one-receipt",
      )!;
      const env = readStatementEnvelope(hex(row.transparent_statement_hex));
      const label394 = [0x19, 0x01, 0x8a];
      const N = 4 * 1024 * 1024;
      const unprotected = new Uint8Array(N);
      let at = 0;
      const put = (...b: number[]) => {
        unprotected.set(b, at);
        at += b.length;
      };
      const fill = (byte: number, n: number) => {
        unprotected.fill(byte, at, at + n);
        at += n;
      };
      if (shape === "deepValue") {
        put(0xa1, ...label394);
        fill(0x81, N - at - 1);
        put(0x00);
      } else if (shape === "protectedAlg" || shape === "protectedLabel") {
        put(0xa1, ...label394, 0x00);
      } else if (shape === "deepKey") {
        put(0xa2);
        fill(0x81, N - at - 1 - 1 - label394.length - 1);
        put(0x00, 0x00, ...label394, 0x00);
      } else {
        put(0xa1);
        fill(0xc1, N - at - label394.length - 1);
        put(...label394, 0x00);
      }
      let protectedItem: Uint8Array = env.protectedItem;
      if (shape === "protectedAlg" || shape === "protectedLabel") {
        const M = 1024 * 1024;
        const maps = new Uint8Array(M).fill(0xa0);
        const arrayHead = [
          0x9a,
          M >>> 24,
          (M >>> 16) & 255,
          (M >>> 8) & 255,
          M & 255,
        ];
        const body =
          shape === "protectedAlg"
            ? [0xa1, 0x01, ...arrayHead]
            : [0xa1, ...arrayHead];
        // a label is followed by its value 0; an alg ends the map
        const content = new Uint8Array(
          body.length + M + (shape === "protectedLabel" ? 1 : 0),
        );
        content.set(body);
        content.set(maps, body.length);
        const len = content.length;
        protectedItem = new Uint8Array([
          0x5a,
          len >>> 24,
          (len >>> 16) & 255,
          (len >>> 8) & 255,
          len & 255,
          ...content,
        ]);
      }
      const statement = new Uint8Array([
        0xd2,
        0x84,
        ...protectedItem,
        ...unprotected.subarray(0, at),
        ...env.payloadItem,
        ...env.signatureItem,
      ]);
      const dir = mkdtempSync(join(tmpdir(), "unprotected-nesting-"));
      const bundle = join(dir, "bundle.mjs");
      buildSync({
        entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
        bundle: true,
        format: "esm",
        platform: "node",
        outfile: bundle,
        logLevel: "silent",
      });
      const worker = new Worker(
        `import { parentPort, workerData } from "node:worker_threads";
         import { readStatementEnvelope, readUnprotectedLabel } from ${JSON.stringify(bundle)};
         try {
           parentPort.postMessage(
             readUnprotectedLabel(readStatementEnvelope(workerData), 394),
           );
         } catch (err) {
           parentPort.postMessage(err.reason);
         }`,
        {
          eval: true,
          workerData: statement,
          resourceLimits: { maxOldGenerationSizeMb: 64 },
        },
      );
      const got = await new Promise((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
      });
      expect(got).toBe(expected);
    },
    60_000,
  );

  // ADR-0077: every path that reads a log entry's envelope refuses a
  // protected -65801, a grant's included. The row is re-headed without
  // re-signing, as the envelope is read before any signature.
  it.each(
    ["accept/statement-one-receipt", "accept/grant-one-receipt"].map(
      (n) => [n, v.transparent_statements.find((r) => r.name === n)!] as const,
    ),
  )(
    "%s: refuses a protected -65801 as endorsement_invalid",
    async (_n, row) => {
      const env = readStatementEnvelope(hex(row.transparent_statement_hex));
      const header = new Map(
        decodeCborDeterministic(env.protectedHeader) as Map<number, unknown>,
      );
      header.set(-65801, new Uint8Array(8).fill(7));
      const protectedBytes = encodeCborDeterministic(header);
      const head =
        protectedBytes.length < 24
          ? [0x40 | protectedBytes.length]
          : [0x58, protectedBytes.length];
      const statement = new Uint8Array([
        0xd2,
        0x84,
        ...head,
        ...protectedBytes,
        ...env.unprotectedItem,
        ...env.payloadItem,
        ...env.signatureItem,
      ]);
      const r = await verifyTransparentStatement({
        transparentStatement: statement,
        kind: row.kind,
        minted: row.minted ?? false,
        trustKeys: [sealer],
        grantOwnerKeys: [grantOwner],
      });
      expect(r).toMatchObject({
        ok: false,
        stage: "binding",
        reason: "endorsement_invalid",
      });
    },
  );
});
