/**
 * Resolve Receipt operation for SCRAPI.
 *
 * Permanent receipt URL shape:
 *   /logs/{bootstrapLogId}/{logId}/{massifHeight}/entries/{entryId}/receipt
 *
 * entryId is a 16-byte value encoded as 32 hex characters:
 *   entryId = hex( idtimestamp_be8 || mmrIndex_be8 )
 *
 * A -01 receipt of inclusion (protocol ADR-0072 D9, D10) is minted the way
 * go-merklelog's `massifs.NewReceipt` mints one, from replicated log data
 * alone:
 * - the entry id's mmrIndex must name a leaf; an interior node is refused;
 * - the latest checkpoint for the leaf's massif gives the sealed size and
 *   the pre-signed peak receipts (label -65931);
 * - the massif gives the leaf→peak path and, from its Urkle leaf table, the
 *   idtimestamp the leaf was indexed under: the ts-leaf-data (D1) comes from
 *   there, never from the entry id the client sent;
 * - the peak receipt for the peak the path reaches gets the one proof
 *   `[index, path, ts-leaf-data]` at 396 and the checkpoint's label-1000
 *   delegation certificate (`assembleReceiptFromProof`, shared with the
 *   offline CLI receipt builder).
 *
 * Success `Content-Type` (FOR-559): the receipt media type
 * draft-ietf-scitt-scrapi-05 §6.3 registers, `application/scitt.receipt+cose`,
 * for every request regardless of `Accept`. The 404/problem path is
 * unaffected.
 */

import {
  MAX_MASSIF_INDEX,
  Urkle,
  indexHeight,
  inclusionProof,
  leafCountForMassifHeight,
  massifIndexFromMMRIndex,
  openMassifNodeStore,
  peaksBitmap,
  urkleLeafTableStartByteOffset,
  v2CheckpointObjectKey,
  v2MassifObjectKey,
} from "@forestrie/merklelog";
import {
  assembleReceiptFromProof,
  encodeTsLeafData,
  parseCheckpoint,
} from "@forestrie/receipt-verify";
import { CBOR_CONTENT_TYPES } from "../cbor-api/cbor-content-types.js";
import { NO_STORE_HEADERS } from "../cbor-api/cache-policy.js";
import { decodeEntryId, isEntryIdHex } from "./entry-id";
import { ClientErrors, ServerErrors } from "../cbor-api/problem-details.js";
import { logIdSegmentToCanonicalUuid } from "../grant/log-id-wire.js";
import { getParsedGenesis } from "../forest/genesis-cache.js";

/**
 * Resolve a receipt for a registered statement.
 *
 * @param entrySegments - [bootstrapLogId, logId, massifHeight, 'entries', entryId, 'receipt']
 */
export async function resolveReceipt(
  _request: Request,
  entrySegments: string[],
  mmrs: R2Bucket,
  r2Grants: R2Bucket,
): Promise<Response> {
  const [
    bootstrapSeg,
    logIDRaw,
    massifHeightRaw,
    entriesLiteral,
    entryIdRaw,
    receiptLiteral,
  ] = entrySegments;

  try {
    const genesisLookup = await getParsedGenesis(bootstrapSeg!, {
      R2_GRANTS: r2Grants,
    });
    if ("kind" in genesisLookup && genesisLookup.kind === "bad_segment") {
      return ClientErrors.badRequest("Invalid bootstrap log-id in path");
    }
    if ("kind" in genesisLookup && genesisLookup.kind === "not_found") {
      return ClientErrors.notFound(
        "Not Found",
        "Forest genesis not found for bootstrap log-id in path",
      );
    }
    if ("kind" in genesisLookup && genesisLookup.kind === "corrupt") {
      return ServerErrors.internal("Stored genesis for this forest is invalid");
    }

    let logID: string;
    try {
      logID = logIdSegmentToCanonicalUuid(logIDRaw!);
    } catch {
      return ClientErrors.badRequest("logId in path must be a valid log id");
    }
    if (entriesLiteral !== "entries") {
      return ClientErrors.notFound(`Entry ${logID} not found`);
    }
    if (receiptLiteral !== "receipt") {
      return ClientErrors.notFound(
        `Entry ${logID} not found (missing /receipt suffix)`,
      );
    }

    if (!massifHeightRaw || !/^[0-9]+$/.test(massifHeightRaw)) {
      return ClientErrors.badRequest("massifHeight must be an integer");
    }
    const massifHeight = Number.parseInt(massifHeightRaw, 10);
    if (
      !Number.isInteger(massifHeight) ||
      massifHeight < 1 ||
      massifHeight > 64
    ) {
      return ClientErrors.badRequest("massifHeight must be in range 1..64");
    }

    if (!entryIdRaw || !isEntryIdHex(entryIdRaw)) {
      return ClientErrors.badRequest(
        "entryId must be exactly 16 bytes (32 hex characters)",
      );
    }

    const { mmrIndex } = decodeEntryId(entryIdRaw);
    const built = await buildReceiptForEntry(
      logID,
      massifHeight,
      mmrIndex,
      mmrs,
    );
    if ("refused" in built) {
      return ClientErrors.badRequest(built.refused);
    }
    if ("missing" in built) {
      return ClientErrors.notFound(
        `Entry receipt not found (${built.missing})`,
      );
    }

    // Never cached (ADR-0057). A receipt is derived from the massif AND the
    // latest checkpoint for it; a complete massif freezes only the former. The
    // sealer resumes from the head checkpoint index and re-seals that massif,
    // so even a complete massif's checkpoint can be replaced (ADR-0056:
    // checkpoints are overwritten on re-seal, and only the final retained one
    // is durably addressable). Caching would pin a superseded proof and defeat
    // receipt freshening (FOR-418).
    return new Response(built.receipt, {
      status: 200,
      headers: {
        "content-type": CBOR_CONTENT_TYPES.SCITT_RECEIPT_COSE,
        "content-length": String(built.receipt.byteLength),
        ...NO_STORE_HEADERS,
      },
    });
  } catch (error) {
    // A checkpoint whose protected header breaks ADR-0066 D9 throws from
    // parseCheckpoint (review finding O3): logged here, so a sealer-side
    // defect is attributable, while the caller sees the generic 404.
    console.error("Error resolving receipt:", error);

    return ClientErrors.notFound(
      "Entry receipt not found or error retrieving receipt",
    );
  }
}

/**
 * The outcome of {@link buildReceiptForEntry}: the receipt, or why there is
 * none. `refused` is an entry id no entry can have; `missing` is data the
 * log does not hold (yet).
 */
export type EntryReceipt =
  | { receipt: Uint8Array }
  | { refused: string }
  | { missing: string };

/**
 * Mint the -01 receipt of inclusion for the leaf at `mmrIndex` in `logId`
 * from the checkpoint and massif in R2 (see the module doc).
 *
 * @throws when the checkpoint or the massif is malformed, including a
 *   checkpoint protected header that is not D9-conformant (review finding
 *   O3); the route logs it
 */
export async function buildReceiptForEntry(
  logId: string,
  massifHeight: number,
  mmrIndex: bigint,
  mmrs: R2Bucket,
): Promise<EntryReceipt> {
  if (indexHeight(mmrIndex) !== 0) {
    return { refused: "entryId names an interior MMR node, not a leaf" };
  }
  const massifIndex = massifIndexFromMMRIndex(massifHeight, mmrIndex);
  // entryId is client-supplied; an index Go cannot write cannot exist in R2.
  if (massifIndex > MAX_MASSIF_INDEX) {
    return { missing: "checkpoint missing" };
  }

  const checkpointObject = await mmrs.get(
    v2CheckpointObjectKey(massifHeight, logId, massifIndex),
  );
  if (!checkpointObject) return { missing: "checkpoint missing" };
  const checkpoint = parseCheckpoint(
    new Uint8Array(await checkpointObject.arrayBuffer()),
  );
  if (!checkpoint.peakReceipts) {
    return { missing: "checkpoint missing peak receipts" };
  }
  // Format v3: the sealed size is the SIGNED tree-size-2 (ADR-0066, FOR-568).
  const mmrSize = checkpoint.mmrSize;
  if (mmrSize === null || mmrSize <= 0n) {
    return { missing: "checkpoint carries no consistency proof" };
  }
  if (mmrIndex >= mmrSize) {
    return { missing: "checkpoint does not cover entry" };
  }

  const massifObject = await mmrs.get(
    v2MassifObjectKey(massifHeight, logId, massifIndex),
  );
  if (!massifObject) return { missing: "massif missing" };
  const massifBytes = new Uint8Array(await massifObject.arrayBuffer());
  const store = openMassifNodeStore(massifBytes);
  if (store.massifHeight !== massifHeight) {
    return { missing: "massif height mismatch" };
  }
  if (store.massifIndex !== massifIndex) {
    return { missing: "massif index mismatch" };
  }

  const idtimestamp = leafIdtimestamp(
    massifBytes,
    massifHeight,
    massifIndex,
    mmrIndex,
  );
  if (idtimestamp === null) return { missing: "leaf record missing" };

  const proof = inclusionProof(store.get, mmrSize - 1n, mmrIndex);
  return {
    receipt: assembleReceiptFromProof(
      checkpoint,
      mmrIndex,
      proof,
      encodeTsLeafData(idtimestamp),
    ),
  };
}

/**
 * The idtimestamp the leaf at `mmrIndex` was indexed under: the key of its
 * record in the massif's Urkle leaf table, which is what its ts-leaf-data
 * commits (D1; go-merklelog `MassifContext.LeafIDTimestamp`). `null` when
 * the blob holds no record for it, or an unwritten (zero) one.
 */
function leafIdtimestamp(
  massifBytes: Uint8Array,
  massifHeight: number,
  massifIndex: bigint,
  mmrIndex: bigint,
): bigint | null {
  // A leaf's leaf index is the leaf count of the complete MMR before it.
  const perMassif = leafCountForMassifHeight(massifHeight);
  const ordinal = peaksBitmap(mmrIndex) - massifIndex * perMassif;
  if (ordinal < 0n || ordinal >= perMassif) return null;
  const offset =
    urkleLeafTableStartByteOffset(massifHeight) +
    Number(ordinal) * Urkle.LeafRecordBytes;
  if (offset + Urkle.LeafKeyBytes > massifBytes.byteLength) return null;
  const idtimestamp = new DataView(
    massifBytes.buffer,
    massifBytes.byteOffset + offset,
    Urkle.LeafKeyBytes,
  ).getBigUint64(0, false);
  return idtimestamp === 0n ? null : idtimestamp;
}
