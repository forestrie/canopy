/**
 * The protocol's draft -01 vectors (`vectors/fixtures/mmr-profile-01.json`
 * at 8c4495e, rules-v3.0.0), vendored once, byte for byte, beside the
 * merklelog tests that also run them. Regenerate in forestrie/protocol,
 * never here; the pin below is the one its `vectors/SHA256SUMS` lists.
 */
import type { Grant } from "@forestrie/encoding";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROFILE_01_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "merklelog",
  "test",
  "testdata",
  "mmr-profile-01.json",
);

export const PROFILE_01_SHA256 =
  "6c384f5efbbd7b79c50afbb9b62a45afcf22d48581d4c56a531a6ffcdfae82ec";

export type Verdict =
  | ({ result: "accept" } & Record<string, unknown>)
  | { result: "reject"; reason: string };

export type Key = {
  label: string;
  private_hex: string;
  public_x_hex: string;
  public_y_hex: string;
  kid_hex: string;
};

export type GrantFields = {
  log_id_hex: string;
  grant_flags_hex: string;
  max_height: number;
  min_growth: number;
  owner_log_id_hex: string;
  grant_data_hex: string;
};

export type Entry =
  | { kind: "grant"; grant: GrantFields; entry_digest_hex: string }
  | { kind: "statement"; statement_hex: string; entry_digest_hex: string };

export type Profile01 = {
  keys: Record<
    | "sealer"
    | "statement_signer"
    | "grant_owner"
    | "another_service"
    | "endorsement_root",
    Key
  >;
  ts_leaf_data: { name: string; ts_leaf_data_hex: string; expect: Verdict }[];
  statements: { name: string; statement_hex: string; expect: Verdict }[];
  log: {
    entries: ({
      leaf_ordinal: number;
      mmr_index: number;
      idtimestamp_hex: string;
      ts_leaf_data_hex: string;
      entry_digest_hex: string;
      leaf_hex: string;
    } & Entry)[];
    size: number;
    nodes_hex: string[];
    accumulator: { peak_indices: number[]; peaks_hex: string[] };
  };
  checkpoint: { receipt_hex: string };
  peak_receipts: {
    name: string;
    peak_index: number;
    peak_hex: string;
    receipt_hex: string;
  }[];
  inclusion_receipts: {
    name: string;
    entry: Entry;
    receipt_hex: string;
    peak_index?: number;
    expect: Verdict;
  }[];
  transparent_statements: {
    name: string;
    kind: "statement" | "grant";
    minted?: boolean | null;
    transparent_statement_hex: string;
    expect: Verdict;
  }[];
};

export function loadProfile01Raw(): Buffer {
  return readFileSync(PROFILE_01_PATH);
}

export function loadProfile01(): Profile01 {
  return JSON.parse(loadProfile01Raw().toString("utf8")) as Profile01;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export const hex = (s: string): Uint8Array =>
  new Uint8Array(Buffer.from(s, "hex"));
export const toHex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

/** Import a vector key's public half as an ES256 verify key. */
export async function importVectorKey(k: Key): Promise<CryptoKey> {
  const raw = new Uint8Array(65);
  raw[0] = 0x04;
  raw.set(hex(k.public_x_hex.padStart(64, "0")), 1);
  raw.set(hex(k.public_y_hex.padStart(64, "0")), 33);
  return crypto.subtle.importKey(
    "raw",
    raw,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
}

/** A vector's grant fields as the `Grant` the library hashes (D3). */
export function grantFromVector(g: GrantFields): Grant {
  return {
    logId: hex(g.log_id_hex),
    ownerLogId: hex(g.owner_log_id_hex),
    grant: hex(g.grant_flags_hex),
    maxHeight: g.max_height,
    minGrowth: g.min_growth,
    grantData: hex(g.grant_data_hex),
  };
}
