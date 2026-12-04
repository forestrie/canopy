/**
 * Unit tests for query-registration-status byte-range read functionality.
 *
 * Tests the efficient idtimestamp reading from massif using R2 byte-range
 * requests. Verifies correct offset calculation and big-endian parsing.
 */

import { env } from "cloudflare:test";
import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  urkleLeafTableStartByteOffset,
  leafCountForMassifHeight,
  mmrIndex,
  v2MassifObjectKey,
} from "@forestrie/merklelog";

import { encodeCborDeterministic } from "@forestrie/encoding";
import type { Env } from "../src/index";
import { readIdtimestampFromMassif } from "../src/scrapi/sequencing-result.js";
import { queryRegistrationStatus } from "../src/scrapi/query-registration-status.js";
import { decodeEntryId, encodeEntryId } from "../src/scrapi/entry-id.js";
import { FOREST_GENESIS_LABEL_BOOTSTRAP_LOG_ID } from "../src/forest/forest-genesis-labels.js";
import {
  logIdToStorageSegment,
  logIdToWireBytes,
  toPaddedWire32,
} from "../src/grant/log-id-wire.js";
import { validGenesisV2Es256CborMap } from "./helpers/genesis-v2-body.js";

// Cast the test env to our Env type.
const testEnv = env as unknown as Env;

/** Leaf record size in bytes */
const LEAF_RECORD_BYTES = 128;

/** ID timestamp size in bytes */
const IDTIMESTAMP_BYTES = 8;

/**
 * Build a minimal massif blob with specified idtimestamp values at leaf positions.
 *
 * The massif layout follows v2 format:
 * - Fixed header (256 bytes)
 * - Index header (32 bytes)
 * - Bloom bitsets
 * - Urkle frontier (544 bytes)
 * - Leaf table (128 bytes per leaf)
 * - Node store
 * - Peak stack (2048 bytes)
 * - Log data
 */
function buildMassifWithIdtimestamps(
  massifHeight: number,
  massifIndex: number,
  idtimestamps: Map<number, bigint>, // leafOrdinal -> idtimestamp
): Uint8Array {
  const VALUE_BYTES = 32;
  const RESERVED_HEADER_SLOTS = 7;
  const INDEX_HEADER_BYTES = 32;
  const MAX_MMR_HEIGHT = 64;

  const BLOOM_BITS_PER_ELEMENT_V1 = 10;
  const BLOOM_FILTERS = 4;
  const BLOOM_HEADER_BYTES_V1 = 32;

  const URKLE_FRONTIER_STATE_V1_BYTES = 544;
  const URKLE_LEAF_RECORD_BYTES = 128;
  const URKLE_NODE_RECORD_BYTES = 64;

  const leafCount = 1 << (massifHeight - 1);
  const mBits = BLOOM_BITS_PER_ELEMENT_V1 * leafCount;
  const bitsetBytes = Math.ceil(mBits / 8);
  const bloomRegionBytes = BLOOM_HEADER_BYTES_V1 + BLOOM_FILTERS * bitsetBytes;
  const bloomBitsetsBytes = bloomRegionBytes - BLOOM_HEADER_BYTES_V1;

  const leafTableBytes = leafCount * URKLE_LEAF_RECORD_BYTES;
  const nodeStoreBytes = (2 * leafCount - 1) * URKLE_NODE_RECORD_BYTES;
  const indexDataBytes =
    bloomBitsetsBytes +
    URKLE_FRONTIER_STATE_V1_BYTES +
    leafTableBytes +
    nodeStoreBytes;

  const fixedHeaderEnd = VALUE_BYTES + VALUE_BYTES * RESERVED_HEADER_SLOTS; // 256
  const trieHeaderEnd = fixedHeaderEnd + INDEX_HEADER_BYTES; // 288
  const peakStackStart = trieHeaderEnd + indexDataBytes;
  const logStart = peakStackStart + MAX_MMR_HEIGHT * VALUE_BYTES;

  // Minimal log data (just enough for tests)
  const logEntries = leafCount;
  const massifBytes = new Uint8Array(logStart + logEntries * VALUE_BYTES);
  const view = new DataView(massifBytes.buffer);

  // Massif start header fields
  view.setBigUint64(8, 0n, false); // lastID
  view.setUint16(21, 2, false); // version
  view.setUint32(23, 1, false); // commitmentEpoch
  massifBytes[27] = massifHeight;
  view.setUint32(28, massifIndex, false);

  // Write idtimestamps at leaf table positions
  const leafTableStart = urkleLeafTableStartByteOffset(massifHeight);
  for (const [leafOrdinal, idtimestamp] of idtimestamps) {
    const offset = leafTableStart + leafOrdinal * URKLE_LEAF_RECORD_BYTES;
    view.setBigUint64(offset, idtimestamp, false); // big-endian
  }

  return massifBytes;
}

describe("query-registration-status byte-range read", () => {
  const logId = "de305d54-75b4-431b-adb2-eb6b9e546014";

  beforeEach(async () => {
    // Clean up any existing test data
    const listed = await testEnv.R2_MMRS.list({
      prefix: "v2/merklelog/massifs/",
    });
    for (const obj of listed.objects) {
      await testEnv.R2_MMRS.delete(obj.key);
    }
  });

  describe("byte offset calculation", () => {
    it("calculates correct leaf table start for height 3", () => {
      const offset = urkleLeafTableStartByteOffset(3);
      // height 3 => 4 leaves
      // Fixed header: 256, Index header: 32
      // Bloom bitsets: 4 * ceil(10 * 4 / 8) = 4 * 5 = 20
      // Frontier: 544
      // Total: 256 + 32 + 20 + 544 = 852
      expect(offset).toBe(852);
    });

    it("calculates correct leaf table start for height 14", () => {
      const offset = urkleLeafTableStartByteOffset(14);
      // height 14 => 8192 leaves
      // Bloom bitsets: 4 * ceil(10 * 8192 / 8) = 4 * 10240 = 40960
      // Total: 256 + 32 + 40960 + 544 = 41792
      expect(offset).toBe(41792);
    });

    it("calculates correct leaves per massif for various heights", () => {
      expect(Number(leafCountForMassifHeight(1))).toBe(1);
      expect(Number(leafCountForMassifHeight(2))).toBe(2);
      expect(Number(leafCountForMassifHeight(3))).toBe(4);
      expect(Number(leafCountForMassifHeight(14))).toBe(8192);
    });
  });

  describe("mmrIndex for the entry id", () => {
    // These test values match go-merklelog/mmr/mmrindex.go MMRIndex
    const testCases: [bigint, bigint][] = [
      [0n, 0n],
      [1n, 1n],
      [2n, 3n],
      [3n, 4n],
      [4n, 7n],
      [5n, 8n],
      [6n, 10n],
      [7n, 11n],
      [8n, 15n],
      [100n, 197n],
      [1000n, 1994n], // Verified with go-merklelog
    ];

    for (const [leafIndex, expectedMmrIndex] of testCases) {
      it(`converts leaf index ${leafIndex} to MMR index ${expectedMmrIndex}`, () => {
        expect(mmrIndex(leafIndex)).toBe(expectedMmrIndex);
      });
    }
  });

  describe("R2 byte-range read", () => {
    it("reads idtimestamp from first leaf in massif (ordinal 0)", async () => {
      const massifHeight = 3;
      const massifIndex = 0;
      const expectedIdtimestamp = 0x0102030405060708n;

      const massifBytes = buildMassifWithIdtimestamps(
        massifHeight,
        massifIndex,
        new Map([[0, expectedIdtimestamp]]),
      );

      const objectKey = `v2/merklelog/massifs/${massifHeight}/${logId}/0000000000000000.log`;
      await testEnv.R2_MMRS.put(objectKey, massifBytes);

      // Read using byte-range
      const leafTableStart = urkleLeafTableStartByteOffset(massifHeight);
      const object = await testEnv.R2_MMRS.get(objectKey, {
        range: { offset: leafTableStart, length: IDTIMESTAMP_BYTES },
      });

      expect(object).not.toBeNull();
      const data = await object!.arrayBuffer();
      expect(data.byteLength).toBe(IDTIMESTAMP_BYTES);

      const view = new DataView(data);
      const idtimestamp = view.getBigUint64(0, false);
      expect(idtimestamp).toBe(expectedIdtimestamp);
    });

    it("reads idtimestamp from middle leaf in massif (ordinal 2)", async () => {
      const massifHeight = 3;
      const massifIndex = 0;
      const leafOrdinal = 2;
      const expectedIdtimestamp = 0xdeadbeefcafebaben;

      const massifBytes = buildMassifWithIdtimestamps(
        massifHeight,
        massifIndex,
        new Map([[leafOrdinal, expectedIdtimestamp]]),
      );

      const objectKey = `v2/merklelog/massifs/${massifHeight}/${logId}/0000000000000000.log`;
      await testEnv.R2_MMRS.put(objectKey, massifBytes);

      // Read using byte-range
      const leafTableStart = urkleLeafTableStartByteOffset(massifHeight);
      const offset = leafTableStart + leafOrdinal * LEAF_RECORD_BYTES;
      const object = await testEnv.R2_MMRS.get(objectKey, {
        range: { offset, length: IDTIMESTAMP_BYTES },
      });

      expect(object).not.toBeNull();
      const data = await object!.arrayBuffer();
      const view = new DataView(data);
      const idtimestamp = view.getBigUint64(0, false);
      expect(idtimestamp).toBe(expectedIdtimestamp);
    });

    it("reads idtimestamp from last leaf in massif (ordinal 3 for height 3)", async () => {
      const massifHeight = 3;
      const massifIndex = 0;
      const leafOrdinal = 3; // Last leaf for height 3 (4 leaves total)
      const expectedIdtimestamp = 0xffeeddccbbaa9988n;

      const massifBytes = buildMassifWithIdtimestamps(
        massifHeight,
        massifIndex,
        new Map([[leafOrdinal, expectedIdtimestamp]]),
      );

      const objectKey = `v2/merklelog/massifs/${massifHeight}/${logId}/0000000000000000.log`;
      await testEnv.R2_MMRS.put(objectKey, massifBytes);

      // Read using byte-range
      const leafTableStart = urkleLeafTableStartByteOffset(massifHeight);
      const offset = leafTableStart + leafOrdinal * LEAF_RECORD_BYTES;
      const object = await testEnv.R2_MMRS.get(objectKey, {
        range: { offset, length: IDTIMESTAMP_BYTES },
      });

      expect(object).not.toBeNull();
      const data = await object!.arrayBuffer();
      const view = new DataView(data);
      const idtimestamp = view.getBigUint64(0, false);
      expect(idtimestamp).toBe(expectedIdtimestamp);
    });

    it("reads from second massif (massifIndex = 1)", async () => {
      const massifHeight = 3;
      const massifIndex = 1;
      const leafOrdinal = 0;
      const expectedIdtimestamp = 0x1111222233334444n;

      const massifBytes = buildMassifWithIdtimestamps(
        massifHeight,
        massifIndex,
        new Map([[leafOrdinal, expectedIdtimestamp]]),
      );

      // Note: massifIndex 1 should be padded to "0000000000000001"
      const objectKey = `v2/merklelog/massifs/${massifHeight}/${logId}/0000000000000001.log`;
      await testEnv.R2_MMRS.put(objectKey, massifBytes);

      const leafTableStart = urkleLeafTableStartByteOffset(massifHeight);
      const object = await testEnv.R2_MMRS.get(objectKey, {
        range: { offset: leafTableStart, length: IDTIMESTAMP_BYTES },
      });

      expect(object).not.toBeNull();
      const data = await object!.arrayBuffer();
      const view = new DataView(data);
      const idtimestamp = view.getBigUint64(0, false);
      expect(idtimestamp).toBe(expectedIdtimestamp);
    });

    it("computes correct leaf ordinal from global leaf index", () => {
      const massifHeight = 3;
      const leavesPerMassif = Number(leafCountForMassifHeight(massifHeight)); // 4

      // Global leaf indices and expected ordinals
      expect(0 % leavesPerMassif).toBe(0); // First leaf of massif 0
      expect(3 % leavesPerMassif).toBe(3); // Last leaf of massif 0
      expect(4 % leavesPerMassif).toBe(0); // First leaf of massif 1
      expect(7 % leavesPerMassif).toBe(3); // Last leaf of massif 1
      expect(100 % leavesPerMassif).toBe(0); // First leaf of massif 25
    });

    it("returns null for non-existent massif", async () => {
      const objectKey = `v2/merklelog/massifs/3/${logId}/9999999999999999.log`;
      const object = await testEnv.R2_MMRS.get(objectKey, {
        range: { offset: 0, length: 8 },
      });
      expect(object).toBeNull();
    });
  });

  describe("hexToBuffer", () => {
    function hexToBuffer(hex: string): ArrayBuffer {
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < hex.length; i += 2) {
        bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
      }
      return bytes.buffer;
    }

    it("converts 64-char hex to 32-byte ArrayBuffer", () => {
      const hex = "ab".repeat(32);
      const buffer = hexToBuffer(hex);
      expect(buffer.byteLength).toBe(32);
      const arr = new Uint8Array(buffer);
      for (let i = 0; i < 32; i++) {
        expect(arr[i]).toBe(0xab);
      }
    });

    it("converts mixed hex values correctly", () => {
      const hex = "0102030405060708";
      const buffer = hexToBuffer(hex);
      const arr = new Uint8Array(buffer);
      expect(arr).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    });
  });

  describe("massif object key radix (FOR-621)", () => {
    // The Go writer names massifs with a 16-digit DECIMAL index (`%016d`), so
    // massif 10 lives at ...0000000000000010.log, not at hex 0x10 (=16).
    it("reads massif index 10 from the decimal-keyed object", async () => {
      const massifHeight = 3; // 4 leaves per massif
      const massifIndex = 10;
      const leafIndex = 41n; // ordinal 1 in massif 10
      const expectedIdtimestamp = 0x0a0a0a0a0a0a0a0an;

      await testEnv.R2_MMRS.put(
        `v2/merklelog/massifs/${massifHeight}/${logId}/0000000000000010.log`,
        buildMassifWithIdtimestamps(
          massifHeight,
          massifIndex,
          new Map([[1, expectedIdtimestamp]]),
        ),
      );

      await expect(
        readIdtimestampFromMassif(
          testEnv.R2_MMRS,
          logId,
          massifHeight,
          leafIndex,
        ),
      ).resolves.toBe(expectedIdtimestamp);
    });
  });

  describe("massif index derived from leaf index (FOR-620)", () => {
    // A massif of one-based height h holds 2^(h-1) leaves (go-merklelog
    // urkle.LeafCountForMassifHeight). The SequencingQueue used to store a
    // massif index computed with 2^h; for leaves past the first massif that
    // names an earlier massif that exists, so the read silently returned
    // another leaf's idtimestamp. Each case plants a decoy at the 2^h index:
    // the read must place the leaf by 2^(h-1) alone. The route-level test
    // below covers a queue still reporting the stale index.
    const cases: {
      massifHeight: number;
      leafIndex: number;
      massifIndex: number;
      leafOrdinal: number;
    }[] = [
      { massifHeight: 3, leafIndex: 4, massifIndex: 1, leafOrdinal: 0 },
      { massifHeight: 3, leafIndex: 7, massifIndex: 1, leafOrdinal: 3 },
      { massifHeight: 14, leafIndex: 8192, massifIndex: 1, leafOrdinal: 0 },
      { massifHeight: 14, leafIndex: 16383, massifIndex: 1, leafOrdinal: 8191 },
    ];

    for (const { massifHeight, leafIndex, massifIndex, leafOrdinal } of cases) {
      it(`h=${massifHeight} leaf ${leafIndex} reads massif ${massifIndex} ordinal ${leafOrdinal}`, async () => {
        const expectedIdtimestamp = 0x0620062006200620n;
        const decoyIdtimestamp = 0xdec0dec0dec0dec0n;
        const decoyMassifIndex = Math.floor(leafIndex / 2 ** massifHeight);
        const decoyOrdinal = leafIndex % 2 ** (massifHeight - 1);

        await testEnv.R2_MMRS.put(
          v2MassifObjectKey(massifHeight, logId, massifIndex),
          buildMassifWithIdtimestamps(
            massifHeight,
            massifIndex,
            new Map([[leafOrdinal, expectedIdtimestamp]]),
          ),
        );
        await testEnv.R2_MMRS.put(
          v2MassifObjectKey(massifHeight, logId, decoyMassifIndex),
          buildMassifWithIdtimestamps(
            massifHeight,
            decoyMassifIndex,
            new Map([[decoyOrdinal, decoyIdtimestamp]]),
          ),
        );

        await expect(
          readIdtimestampFromMassif(
            testEnv.R2_MMRS,
            logId,
            massifHeight,
            BigInt(leafIndex),
          ),
        ).resolves.toBe(expectedIdtimestamp);
      });
    }

    // The status poll is read-only: it writes nothing, to R2, the queue or
    // univocity, whatever its query string carries.
    it("a status poll carrying ?subject= writes nothing anywhere, and answers as without it", async () => {
      const massifHeight = 14;
      const idtimestamp = 0x0657065706570657n;
      const bootstrapLogId = crypto.randomUUID();
      const genesis = validGenesisV2Es256CborMap();
      genesis.set(
        FOREST_GENESIS_LABEL_BOOTSTRAP_LOG_ID,
        toPaddedWire32(logIdToWireBytes(bootstrapLogId)),
      );
      await testEnv.R2_GRANTS.put(
        `forests/forest/${logIdToStorageSegment(logIdToWireBytes(bootstrapLogId))}/genesis.cbor`,
        encodeCborDeterministic(genesis) as Uint8Array,
      );
      await testEnv.R2_MMRS.put(
        v2MassifObjectKey(massifHeight, logId, 0),
        buildMassifWithIdtimestamps(
          massifHeight,
          0,
          new Map([[3, idtimestamp]]),
        ),
      );
      // Every call the poll makes on the queue and both buckets is recorded;
      // only reads may appear.
      const calls: string[] = [];
      const recording = <T extends object>(name: string, target: T): T =>
        new Proxy(target, {
          get(t, prop, receiver) {
            const v = Reflect.get(t, prop, receiver);
            if (typeof v !== "function") return v;
            return (...args: unknown[]) => {
              calls.push(`${name}.${String(prop)}`);
              return (v as (...a: unknown[]) => unknown).apply(t, args);
            };
          },
        });
      const queue = {
        idFromName: () => ({}) as DurableObjectId,
        get: () =>
          recording("queue", {
            resolveContent: async () => ({ leafIndex: 3n, massifIndex: 0 }),
          }) as never,
      };
      const mmrs = recording("mmrs", testEnv.R2_MMRS);
      const grants = recording("grants", testEnv.R2_GRANTS);
      const contentHash = "cd".repeat(32);
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const poll = (search: string) =>
        queryRegistrationStatus(
          new Request(
            `http://localhost/logs/${bootstrapLogId}/${logId}/entries/${contentHash}${search}`,
          ),
          [bootstrapLogId, logId, "entries", contentHash],
          queue,
          mmrs,
          massifHeight,
          "1",
          grants,
        );

      try {
        const plain = await poll("");
        const withSubject = await poll(`?subject=${crypto.randomUUID()}`);
        const withBadSubject = await poll("?subject=not-a-log-id");

        expect(plain.status).toBe(303);
        for (const r of [withSubject, withBadSubject]) {
          expect(r.status).toBe(303);
          expect(r.headers.get("Location")).toBe(plain.headers.get("Location"));
        }
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(calls.length).toBeGreaterThan(0);
        expect(
          calls.filter(
            (c) =>
              !/^(queue\.resolveContent|mmrs\.(get|head)|grants\.(get|head))$/.test(
                c,
              ),
          ),
        ).toEqual([]);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    // The route itself: a SequencingQueue that still reports the old
    // 2^h-based massifIndex must not steer the read. h=14, leaf 8192 lives
    // in massif 1; the stale index (0) names a decoy that exists.
    it("registration status ignores a stale massifIndex from the queue", async () => {
      const massifHeight = 14;
      const leafIndex = 8192;
      const expectedIdtimestamp = 0x0620062006200620n;
      const bootstrapLogId = crypto.randomUUID();

      const genesis = validGenesisV2Es256CborMap();
      genesis.set(
        FOREST_GENESIS_LABEL_BOOTSTRAP_LOG_ID,
        toPaddedWire32(logIdToWireBytes(bootstrapLogId)),
      );
      const storageSeg = logIdToStorageSegment(
        logIdToWireBytes(bootstrapLogId),
      );
      await testEnv.R2_GRANTS.put(
        `forests/forest/${storageSeg}/genesis.cbor`,
        encodeCborDeterministic(genesis) as Uint8Array,
      );

      await testEnv.R2_MMRS.put(
        v2MassifObjectKey(massifHeight, logId, 1),
        buildMassifWithIdtimestamps(
          massifHeight,
          1,
          new Map([[0, expectedIdtimestamp]]),
        ),
      );
      await testEnv.R2_MMRS.put(
        v2MassifObjectKey(massifHeight, logId, 0),
        buildMassifWithIdtimestamps(
          massifHeight,
          0,
          new Map([[0, 0xdec0dec0dec0dec0n]]),
        ),
      );

      const staleQueue = {
        idFromName: () => ({}) as DurableObjectId,
        get: () =>
          ({
            resolveContent: async () => ({
              leafIndex: BigInt(leafIndex),
              massifIndex: 0,
            }),
          }) as never,
      };
      const contentHash = "ab".repeat(32);
      const response = await queryRegistrationStatus(
        new Request(
          `http://localhost/logs/${bootstrapLogId}/${logId}/entries/${contentHash}`,
        ),
        [bootstrapLogId, logId, "entries", contentHash],
        staleQueue,
        testEnv.R2_MMRS,
        massifHeight,
        "1",
        testEnv.R2_GRANTS,
      );

      expect(response.status).toBe(303);
      // Leaf 8192 is MMR index 16383 (2 * 8192 - popcount(8192)).
      const entryId = encodeEntryId({
        idtimestamp: expectedIdtimestamp,
        mmrIndex: 16383n,
      });
      expect(response.headers.get("Location")).toContain(
        `/entries/${entryId}/receipt`,
      );
    });
  });

  describe("big-endian reading", () => {
    it("reads big-endian uint64 correctly", () => {
      // Create buffer with known big-endian value
      const buffer = new ArrayBuffer(8);
      const view = new DataView(buffer);
      view.setBigUint64(0, 0x0102030405060708n, false); // big-endian

      // Verify raw bytes are in big-endian order
      const bytes = new Uint8Array(buffer);
      expect(bytes).toEqual(
        new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]),
      );

      // Verify reading back
      const readValue = view.getBigUint64(0, false);
      expect(readValue).toBe(0x0102030405060708n);
    });

    it("distinguishes big-endian from little-endian", () => {
      const buffer = new ArrayBuffer(8);
      const view = new DataView(buffer);
      view.setBigUint64(0, 0x0102030405060708n, false); // big-endian

      // Reading as little-endian gives different result
      const leValue = view.getBigUint64(0, true);
      expect(leValue).not.toBe(0x0102030405060708n);
      expect(leValue).toBe(0x0807060504030201n);
    });
  });

  describe("uint64 leaf indices (FOR-619)", () => {
    /** MMR index of leaf L is 2L - popcount(L) (go-merklelog MMRIndex). */
    function expectedMmrIndex(leaf: bigint): bigint {
      const popcount = [...leaf.toString(2)].filter((b) => b === "1").length;
      return 2n * leaf - BigInt(popcount);
    }

    it.each([
      ["2^53+1", (1n << 53n) + 1n],
      ["2^63+12345", (1n << 63n) + 12345n],
      ["2^64-1", (1n << 64n) - 1n],
    ])("maps leaf index %s to its exact MMR index", (_, leaf) => {
      expect(mmrIndex(leaf)).toBe(expectedMmrIndex(leaf));
    });

    // Through the route: a queue resolving leaf 2^53+1 at height 24 gives a
    // 303 whose entryId carries the exact MMR index and idtimestamp.
    it("registration status redirects to the exact entryId for leaf 2^53+1", async () => {
      const massifHeight = 24;
      const leaf = (1n << 53n) + 1n;
      const idtimestamp = 0x0619061906190619n;
      const bootstrapLogId = crypto.randomUUID();

      const genesis = validGenesisV2Es256CborMap();
      genesis.set(
        FOREST_GENESIS_LABEL_BOOTSTRAP_LOG_ID,
        toPaddedWire32(logIdToWireBytes(bootstrapLogId)),
      );
      await testEnv.R2_GRANTS.put(
        `forests/forest/${logIdToStorageSegment(logIdToWireBytes(bootstrapLogId))}/genesis.cbor`,
        encodeCborDeterministic(genesis) as Uint8Array,
      );
      const r2 = {
        async get() {
          const buf = new ArrayBuffer(8);
          new DataView(buf).setBigUint64(0, idtimestamp, false);
          return { arrayBuffer: async () => buf };
        },
      } as unknown as R2Bucket;
      const queue = {
        idFromName: () => ({}) as DurableObjectId,
        get: () =>
          ({ resolveContent: async () => ({ leafIndex: leaf }) }) as never,
      };

      const contentHash = "cd".repeat(32);
      const response = await queryRegistrationStatus(
        new Request(
          `http://localhost/logs/${bootstrapLogId}/${logId}/entries/${contentHash}`,
        ),
        [bootstrapLogId, logId, "entries", contentHash],
        queue,
        r2,
        massifHeight,
        "1",
        testEnv.R2_GRANTS,
      );

      expect(response.status).toBe(303);
      const entryId = response.headers
        .get("Location")!
        .match(/\/entries\/([^/]+)\/receipt/)![1];
      expect(decodeEntryId(entryId)).toEqual({
        idtimestamp,
        mmrIndex: expectedMmrIndex(leaf),
      });
    });

    // A queue serves several logs: the status looks the entry-digest up in
    // the path's log, never in whichever log enqueued it first.
    it("resolves the content hash in the path's log", async () => {
      const bootstrapLogId = crypto.randomUUID();
      const genesis = validGenesisV2Es256CborMap();
      genesis.set(
        FOREST_GENESIS_LABEL_BOOTSTRAP_LOG_ID,
        toPaddedWire32(logIdToWireBytes(bootstrapLogId)),
      );
      await testEnv.R2_GRANTS.put(
        `forests/forest/${logIdToStorageSegment(logIdToWireBytes(bootstrapLogId))}/genesis.cbor`,
        encodeCborDeterministic(genesis) as Uint8Array,
      );
      const calls: { logId: Uint8Array; contentHash: Uint8Array }[] = [];
      const queue = {
        idFromName: () => ({}) as DurableObjectId,
        get: () =>
          ({
            resolveContent: async (
              logIdBuf: ArrayBuffer,
              contentHashBuf: ArrayBuffer,
            ) => {
              calls.push({
                logId: new Uint8Array(logIdBuf),
                contentHash: new Uint8Array(contentHashBuf),
              });
              return null;
            },
          }) as never,
      };

      const contentHash = "ef".repeat(32);
      const response = await queryRegistrationStatus(
        new Request(
          `http://localhost/logs/${bootstrapLogId}/${logId}/entries/${contentHash}`,
        ),
        [bootstrapLogId, logId, "entries", contentHash],
        queue,
        {} as R2Bucket,
        14,
        "1",
        testEnv.R2_GRANTS,
      );

      expect(response.status).toBe(303);
      expect(calls).toEqual([
        {
          logId: logIdToWireBytes(logId),
          contentHash: new Uint8Array(32).fill(0xef),
        },
      ]);
    });

    it("reads the idtimestamp for a leaf index above 2^53 at its exact offset", async () => {
      const massifHeight = 24;
      const leafIndex = (1n << 53n) + 1n;
      const massifIndex = leafIndex >> 23n; // 2^(h-1) = 2^23 leaves per massif
      const calls: { key: string; offset: number }[] = [];
      const r2 = {
        async get(key: string, opts: { range: { offset: number } }) {
          calls.push({ key, offset: opts.range.offset });
          const buf = new ArrayBuffer(8);
          new DataView(buf).setBigUint64(0, 0x0b0b0b0b0b0b0b0bn, false);
          return { arrayBuffer: async () => buf };
        },
      } as unknown as R2Bucket;

      await expect(
        readIdtimestampFromMassif(r2, logId, massifHeight, leafIndex),
      ).resolves.toBe(0x0b0b0b0b0b0b0b0bn);

      // (2^53+1) mod 2^23 = 1: the second leaf record in its massif.
      expect(calls).toEqual([
        {
          key: `v2/merklelog/massifs/24/${logId}/${massifIndex.toString().padStart(16, "0")}.log`,
          offset:
            urkleLeafTableStartByteOffset(massifHeight) + 1 * LEAF_RECORD_BYTES,
        },
      ]);
    });
  });
});
