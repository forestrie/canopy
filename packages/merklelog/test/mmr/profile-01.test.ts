/**
 * Draft -01 vectors (protocol `vectors/fixtures`, rules-v3.0.0): the leaf
 * rule (ADR-0072 D1), the checked inclusion walk (D10.4, D10.9) and the
 * producer's refusal of incomplete sizes (D10.6).
 *
 * The three files under `test/testdata/` are copied byte for byte from
 * forestrie/protocol: `mmr-profile-01.json` at 8c4495e, the other two
 * unchanged since a81bbd4 (their pins still match 8c4495e). The SHA-256
 * pins below are the ones its `vectors/SHA256SUMS` lists. Regenerate
 * them there, never here.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EntryDigestLength,
  IncompleteTreeSize,
  LeafIndexOverflow,
  PathElementLength,
  PathTooLong,
  consistentRootsForSizes,
  includedRootChecked,
  inclusionProof,
  inclusionProofPath,
  indexHeight,
  leafValue,
  verifyInclusion,
} from "../../src/index.js";
import {
  Sha256Hasher,
  bytesToHex,
  hexToBytes,
} from "../helpers/sha256-hasher.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "testdata");

const PINNED_SHA256: Record<string, string> = {
  "mmr-profile-01.json":
    "6c384f5efbbd7b79c50afbb9b62a45afcf22d48581d4c56a531a6ffcdfae82ec",
  "mmr-profile-01-known-answers.json":
    "967d01f7b1c4beff2faffcc9a3c3e8e334d23c786c6efe189efd2eb2b1e10368",
  "leaf_vectors.json":
    "45910190f1301dff748f0925dc5b02a7d15be3c09db800d1c4e68bcefa0bcfac",
};

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(dir, name), "utf8")) as T;
}

type Profile01 = {
  leaf_values: {
    name: string;
    mmr_index: number;
    ts_leaf_data_hex: string;
    entry_bytes_utf8: string;
    entry_digest_hex: string;
    leaf_hex: string;
  }[];
  inclusion_paths: {
    name: string;
    index: number;
    tree_size: number;
    expect:
      | { result: "accept"; path_indices: number[] }
      | { result: "reject"; reason: string };
  }[];
  path_bounds: {
    name: string;
    index: number;
    node_hex: string;
    path_hex: string[];
    expect:
      | { result: "accept"; root_hex: string }
      | { result: "reject"; reason: string };
  }[];
};

type KnownAnswers = {
  mmr39: { leaves: number; nodes: string[]; heights: number[] };
  consistency: {
    sizefrom: number;
    sizeto: number;
    accumulatorfrom: string[];
    proofs: string[][];
    roots: string[];
    right_peaks_required: number;
  }[];
  inclusion: {
    index: number;
    size: number;
    node: string;
    path_indices: number[];
    path: string[];
    root: string;
  }[];
};

type LeafVector = {
  description: string;
  expected_inner_hex: string;
  mmr_index: number;
  ts_leaf_data_hex: string;
  expected_leaf_hex: string;
};

const sha256 = (b: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(b).digest());

const be8 = (n: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, false);
  return out;
};

const zeros = (n: number): Uint8Array => new Uint8Array(n);
const path = (n: number): Uint8Array[] =>
  Array.from({ length: n }, () => zeros(32));

const MAX_U64 = (1n << 64n) - 1n;

describe("vendored -01 vectors", () => {
  it.each(Object.entries(PINNED_SHA256))(
    "%s matches the protocol SHA256SUMS pin",
    (name, want) => {
      const raw = readFileSync(join(dir, name));
      expect(createHash("sha256").update(raw).digest("hex")).toBe(want);
    },
  );
});

describe("leafValue (ADR-0072 D1, draft -01 section 4.3)", () => {
  const v = load<Profile01>("mmr-profile-01.json");

  it.each(v.leaf_values.map((r) => [r.name, r] as const))(
    "leaf_values %s",
    async (_name, row) => {
      const digest = hexToBytes(row.entry_digest_hex);
      expect(
        bytesToHex(sha256(new TextEncoder().encode(row.entry_bytes_utf8))),
      ).toBe(row.entry_digest_hex);
      const got = await leafValue(
        new Sha256Hasher(),
        BigInt(row.mmr_index),
        hexToBytes(row.ts_leaf_data_hex),
        digest,
      );
      expect(bytesToHex(got)).toBe(row.leaf_hex);
    },
  );

  it.each(
    load<LeafVector[]>("leaf_vectors.json").map(
      (r) => [r.description, r] as const,
    ),
  )("leaf_vectors.json %s", async (_d, row) => {
    const got = await leafValue(
      new Sha256Hasher(),
      BigInt(row.mmr_index),
      hexToBytes(row.ts_leaf_data_hex),
      hexToBytes(row.expected_inner_hex),
    );
    expect(bytesToHex(got)).toBe(row.expected_leaf_hex);
  });

  it("refuses the index whose position wraps", async () => {
    await expect(
      leafValue(new Sha256Hasher(), MAX_U64, new Uint8Array(), zeros(32)),
    ).rejects.toBeInstanceOf(LeafIndexOverflow);
    await expect(
      leafValue(new Sha256Hasher(), MAX_U64 - 1n, new Uint8Array(), zeros(32)),
    ).resolves.toHaveLength(32);
  });

  it.each([0, 31, 33])("refuses a %i-byte entry digest", async (n) => {
    await expect(
      leafValue(new Sha256Hasher(), 0n, new Uint8Array(), zeros(n)),
    ).rejects.toBeInstanceOf(EntryDigestLength);
  });

  it("builds the known-answer MMR's leaves", async () => {
    const k = load<KnownAnswers>("mmr-profile-01-known-answers.json");
    let n = 0n;
    for (let i = 0n; i < BigInt(k.mmr39.nodes.length); i++) {
      if (indexHeight(i) !== 0) continue;
      const got = await leafValue(
        new Sha256Hasher(),
        i,
        new Uint8Array(),
        sha256(be8(n)),
      );
      expect(bytesToHex(got)).toBe(k.mmr39.nodes[Number(i)]);
      n += 1n;
    }
    expect(n).toBe(BigInt(k.mmr39.leaves));
  });
});

describe("known-answer MMR (draft -01 python blocks)", () => {
  const k = load<KnownAnswers>("mmr-profile-01-known-answers.json");

  it("node heights", () => {
    k.mmr39.heights.forEach((h, i) => expect(indexHeight(BigInt(i))).toBe(h));
  });

  it.each(k.consistency.map((r) => [r.sizefrom, r.sizeto, r] as const))(
    "consistency %i -> %i",
    async (_from, _to, row) => {
      const { roots, expectedRight } = await consistentRootsForSizes(
        new Sha256Hasher(),
        BigInt(row.sizefrom),
        BigInt(row.sizeto),
        row.accumulatorfrom.map(hexToBytes),
        row.proofs.map((p) => p.map(hexToBytes)),
      );
      expect(roots.map(bytesToHex)).toEqual(row.roots);
      expect(expectedRight).toBe(row.right_peaks_required);
    },
  );
});

describe("includedRootChecked (ADR-0072 D10.4)", () => {
  const v = load<Profile01>("mmr-profile-01.json");

  it.each(v.path_bounds.map((r) => [r.name, r] as const))(
    "path_bounds %s",
    async (_name, row) => {
      const run = includedRootChecked(
        new Sha256Hasher(),
        BigInt(row.index),
        hexToBytes(row.node_hex),
        row.path_hex.map(hexToBytes),
      );
      if (row.expect.result === "accept") {
        expect(bytesToHex(await run)).toBe(row.expect.root_hex);
        return;
      }
      expect(row.expect.reason).toBe("path_too_long");
      await expect(run).rejects.toBeInstanceOf(PathTooLong);
    },
  );

  it("reproduces the known-answer inclusion roots", async () => {
    const k = load<KnownAnswers>("mmr-profile-01-known-answers.json");
    expect(k.inclusion.length).toBeGreaterThan(0);
    for (const row of k.inclusion) {
      const got = await includedRootChecked(
        new Sha256Hasher(),
        BigInt(row.index),
        hexToBytes(row.node),
        row.path.map(hexToBytes),
      );
      expect(bytesToHex(got)).toBe(row.root);
      const nodes = k.mmr39.nodes.map(hexToBytes);
      expect(
        inclusionProof(
          (i) => nodes[Number(i)]!,
          BigInt(row.size) - 1n,
          BigInt(row.index),
        ).map(bytesToHex),
      ).toEqual(row.path);
    }
  });

  it("accepts height plus path 62 and refuses 63", async () => {
    await expect(
      includedRootChecked(new Sha256Hasher(), 0n, zeros(32), path(62)),
    ).resolves.toHaveLength(32);
    const err = await includedRootChecked(
      new Sha256Hasher(),
      0n,
      zeros(32),
      path(63),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PathTooLong);
    expect((err as PathTooLong).reason).toBe("path_too_long");
  });

  it("does not wrap at the top of the index range", async () => {
    for (const p of [[], path(1)]) {
      await expect(
        includedRootChecked(new Sha256Hasher(), MAX_U64, zeros(32), p),
      ).rejects.toBeInstanceOf(PathTooLong);
    }
    // the position of the last index is a peak of height 63
    await expect(
      includedRootChecked(new Sha256Hasher(), MAX_U64 - 1n, zeros(32), []),
    ).rejects.toBeInstanceOf(PathTooLong);
    // the largest height-62 index is accepted with an empty path
    await expect(
      includedRootChecked(new Sha256Hasher(), MAX_U64 - 2n, zeros(32), []),
    ).resolves.toHaveLength(32);
  });

  it.each([0, 31, 33])("refuses a %i-byte path element", async (n) => {
    const p = path(2);
    p[1] = zeros(n);
    const err = await includedRootChecked(
      new Sha256Hasher(),
      0n,
      zeros(32),
      p,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PathElementLength);
    expect((err as PathElementLength).reason).toBe("receipt_malformed");
  });

  it("verifyInclusion walks the checked path", async () => {
    await expect(
      verifyInclusion(
        new Sha256Hasher(),
        zeros(32),
        { path: path(63), mmrIndex: 0n },
        zeros(32),
      ),
    ).rejects.toBeInstanceOf(PathTooLong);
  });
});

describe("inclusionProofPath (ADR-0072 D10.6)", () => {
  const v = load<Profile01>("mmr-profile-01.json");

  it.each(v.inclusion_paths.map((r) => [r.name, r] as const))(
    "inclusion_paths %s",
    (_name, row) => {
      const run = () =>
        inclusionProofPath(BigInt(row.tree_size) - 1n, BigInt(row.index));
      if (row.expect.result === "accept") {
        expect(run()).toEqual(row.expect.path_indices.map(BigInt));
        return;
      }
      expect(row.expect.reason).toBe("incomplete_tree_size");
      expect(run).toThrow(IncompleteTreeSize);
      expect(() =>
        inclusionProof(
          () => zeros(32),
          BigInt(row.tree_size) - 1n,
          BigInt(row.index),
        ),
      ).toThrow(IncompleteTreeSize);
    },
  );
});
