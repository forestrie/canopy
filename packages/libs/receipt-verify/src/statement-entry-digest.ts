/**
 * A Signed Statement's entry-digest (protocol
 * [ADR-0072](https://github.com/forestrie/protocol/blob/main/adr/adr-0072-mmr-profile-01-adoption.md)
 * D2): the SHA-256 of the data-hash input
 *
 * ```
 * 0xd2 0x84 ‖ protected ‖ 0xa0 ‖ payload ‖ signature
 * ```
 *
 * with each element exactly as submitted, head included, and the
 * unprotected header replaced by the empty map. Tag 18 or none gives one
 * digest; an unprotected label is not committed (D4).
 *
 * The envelope is strict: tag 18 or none, an array of four, definite
 * lengths and shortest heads throughout (`envelope_not_shortest_form`
 * otherwise), no trailing bytes (`envelope_malformed`). The protected
 * header as submitted is valid CBOR (V33): a map whose labels are integers
 * or text strings, compared by value for duplicates, text valid UTF-8,
 * nothing nested deeper than 16; its head lengths and key order are the
 * signer's (`protected_header_invalid` otherwise). An entry whose own alg
 * is -65800 is `webauthn_entry_unsupported` (D4), and a protected -65801
 * is `endorsement_invalid` (ADR-0077).
 *
 * Every walk here is `@forestrie/encoding`'s {@link walkCborItem}, under
 * this module's policies: the envelope's ({@link ENVELOPE_POLICY}), V33's
 * ({@link V33_POLICY}) and the unprotected lookup's
 * ({@link UNPROTECTED_POLICY}).
 *
 * Mirrors `statement_envelope` in protocol `scripts/check-vectors.py`.
 */
import {
  COSE_ALG_ES256_WEBAUTHN,
  concatBytes,
  COSE_LABEL_ALG,
  COSE_LABEL_SESSION_KEY_ENDORSEMENT,
  MAX_NESTING_DEPTH,
  readCborHead,
  walkCborItem,
  type CborReaderPolicy,
} from "@forestrie/encoding";
import { ReceiptRefusal } from "./receipt-refusal.js";

/** The four elements of a Signed Statement, each as submitted. */
export type StatementEnvelope = {
  tagged: boolean;
  protectedItem: Uint8Array;
  /** The protected header map bytes (the byte string's content). */
  protectedHeader: Uint8Array;
  /**
   * The protected header as admission walked it (V33): each label's value
   * as its own encoded item, keyed `i<n>` for an integer label and `t<s>`
   * for a text one. {@link protectedHeaderItem} reads it.
   */
  protectedLabels: ReadonlyMap<string, Uint8Array>;
  unprotectedItem: Uint8Array;
  payloadItem: Uint8Array;
  signatureItem: Uint8Array;
};

/**
 * D2's envelope: definite lengths and shortest heads (a simple value's or
 * float's argument is its value, so major type 7 is exempt), text not read,
 * nesting bounded by nothing but the bytes, as the walk is iterative.
 */
const ENVELOPE_POLICY: CborReaderPolicy = {
  shortestHeads: true,
  indefinite: false,
  checkCounts: false,
  keyOrder: false,
  utf8: "skip",
  preferredFloats: false,
  maxDepth: Infinity,
  tags: "wrap",
  emit: "span",
  fault: (kind, detail) =>
    new ReceiptRefusal(
      kind === "shortest_form" || kind === "indefinite_length"
        ? "envelope_not_shortest_form"
        : "envelope_malformed",
      detail,
    ),
};

/**
 * V33: the protected header as submitted is valid CBOR. Heads as the signer
 * wrote them, definite or indefinite, text valid UTF-8 (each chunk on its
 * own), nothing deeper than 16 below a label's value.
 */
const V33_POLICY: CborReaderPolicy = {
  shortestHeads: false,
  indefinite: true,
  checkCounts: false,
  keyOrder: false,
  utf8: "fatal",
  preferredFloats: false,
  maxDepth: MAX_NESTING_DEPTH,
  tags: "wrap",
  emit: "span",
  fault: (_kind, detail) =>
    new ReceiptRefusal("protected_header_invalid", detail),
};

const V33_VALUE: CborReaderPolicy = { ...V33_POLICY, emit: "value" };

/**
 * The unprotected header, read as the signer wrote it and as the reference
 * reads it (`_lenient_item`): the envelope's heads, text valid UTF-8, tags
 * dropped.
 */
const UNPROTECTED_POLICY: CborReaderPolicy = {
  ...ENVELOPE_POLICY,
  utf8: "fatal",
  tags: "strip",
  fault: (_kind, detail) =>
    new ReceiptRefusal(
      "envelope_malformed",
      `the unprotected header cannot be read: ${detail}`,
    ),
};

/** A value read out of the unprotected header nests deeper than the bound. */
class TooDeep extends Error {}

/**
 * A value read out of the unprotected header is decoded under the V33
 * nesting bound: what is kept per level is bounded by it, not by the
 * bytes. A deeper value throws {@link TooDeep}, for the reader to skip.
 */
const UNPROTECTED_VALUE: CborReaderPolicy = {
  ...UNPROTECTED_POLICY,
  emit: "value",
  maxDepth: MAX_NESTING_DEPTH,
  // As the reference and main read 394: a byte string is a view onto the
  // statement, not a second copy of a million receipts.
  viewBytes: true,
  fault: (kind, detail) =>
    kind === "nesting_too_deep"
      ? new TooDeep(detail)
      : UNPROTECTED_POLICY.fault(kind, detail),
};

/**
 * The value at `pos` as {@link UNPROTECTED_VALUE} reads it, or `null` with
 * the value skipped in constant memory (by the policy's own rules) when it
 * nests deeper than the bound, so the caller refuses it by its own reason:
 * 394 holding no receipts, or a -65538 that is not a byte string.
 */
function readBoundedValue(
  data: Uint8Array,
  pos: number,
): { end: number; value: unknown } {
  try {
    return walkCborItem(data, pos, 0, UNPROTECTED_VALUE);
  } catch (err) {
    if (!(err instanceof TooDeep)) throw err;
    return {
      end: walkCborItem(data, pos, 0, UNPROTECTED_POLICY).end,
      value: null,
    };
  }
}

/**
 * The statement's entry-digest (D2).
 *
 * @throws {ReceiptRefusal} `envelope_not_shortest_form`,
 *   `envelope_malformed`, `protected_header_invalid`,
 *   `webauthn_entry_unsupported` or `endorsement_invalid`
 */
export async function statementEntryDigest(
  statement: Uint8Array,
): Promise<Uint8Array> {
  const input = dataHashInput(readStatementEnvelope(statement));
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", input as BufferSource),
  );
}

/** D2's data-hash input for an admitted envelope. */
export function dataHashInput(envelope: StatementEnvelope): Uint8Array {
  return concatBytes(
    new Uint8Array([0xd2, 0x84]),
    envelope.protectedItem,
    new Uint8Array([0xa0]),
    envelope.payloadItem,
    envelope.signatureItem,
  );
}

/**
 * The content of an admitted envelope element that is a byte string, or
 * `null` for a nil (detached) payload.
 */
export function byteStringContent(item: Uint8Array): Uint8Array | null {
  const h = readCborHead(item, 0, ENVELOPE_POLICY);
  return h.major === 2 ? item.subarray(h.end) : null;
}

/**
 * The content of a value read out of the protected header, which keeps the
 * signer's head lengths (spec section 5.5): a byte string with any definite
 * head or an indefinite one, else `null`.
 */
export function protectedByteStringContent(
  item: Uint8Array,
): Uint8Array | null {
  if (item.length === 0 || item[0]! >> 5 !== 2) return null;
  try {
    const { end, value } = walkCborItem(item, 0, 0, V33_VALUE);
    return end === item.length ? (value as Uint8Array) : null;
  } catch {
    return null;
  }
}

/**
 * Admit a Signed Statement under D2's strict envelope and D4's alg rule and
 * return its elements as submitted, with the protected header walked once.
 *
 * @throws {ReceiptRefusal} as {@link statementEntryDigest}
 */
export function readStatementEnvelope(data: Uint8Array): StatementEnvelope {
  let h = readCborHead(data, 0, ENVELOPE_POLICY);
  const tagged = h.major === 6;
  if (tagged) {
    if (h.arg !== 18n) envelopeMalformed(`tag ${h.arg}`);
    h = readCborHead(data, h.end, ENVELOPE_POLICY);
  }
  if (h.major !== 4 || h.arg !== 4n) {
    envelopeMalformed("not an array of four elements");
  }
  let off = h.end;
  const items: Uint8Array[] = [];
  for (const element of [
    "protected",
    "unprotected",
    "payload",
    "signature",
  ] as const) {
    const e = readCborHead(data, off, ENVELOPE_POLICY);
    if (element === "unprotected") {
      if (e.major !== 5)
        envelopeMalformed("the unprotected header is not a map");
    } else if (element === "payload" && e.major === 7 && e.ai === 22) {
      // nil: a detached payload
    } else if (e.major !== 2) {
      envelopeMalformed(`the ${element} is not a byte string`);
    }
    const end = walkCborItem(data, off, 0, ENVELOPE_POLICY).end;
    items.push(data.subarray(off, end));
    off = end;
  }
  if (off !== data.length) envelopeMalformed("bytes after the statement");
  const [protectedItem, unprotectedItem, payloadItem, signatureItem] =
    items as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const protectedHeader = protectedItem.subarray(
    readCborHead(protectedItem, 0, ENVELOPE_POLICY).end,
  );
  const protectedLabels = walkSubmittedProtectedHeader(protectedHeader);
  if (protectedAlgOf(protectedLabels) === BigInt(COSE_ALG_ES256_WEBAUTHN)) {
    throw new ReceiptRefusal(
      "webauthn_entry_unsupported",
      "the entry's own alg is -65800 (D4)",
    );
  }
  // ADR-0077: the retired endorsement label is refused for every log
  // entry, a grant's included, once the whole protected header is walked.
  if (protectedLabels.has(`i${COSE_LABEL_SESSION_KEY_ENDORSEMENT}`)) {
    throw new ReceiptRefusal(
      "endorsement_invalid",
      "the retired -65801 in the protected header (ADR-0077)",
    );
  }
  return {
    tagged,
    protectedItem,
    protectedHeader,
    protectedLabels,
    unprotectedItem,
    payloadItem,
    signatureItem,
  };
}

/**
 * The value at integer `label` of an admitted envelope's unprotected
 * header, read as the signer wrote it, or `undefined` when the label is
 * absent. Only that value is decoded, but every label is read, so text that
 * is not valid UTF-8 anywhere in the header is refused, as the reference
 * refuses it. Any key order; a later duplicate label wins; tags are
 * dropped, so a tagged key or value reads as its content. Keys that
 * cannot be an integer label and values at other labels are skipped in
 * constant memory, whatever their nesting; a value nested deeper than
 * {@link MAX_NESTING_DEPTH} is skipped the same way and read as `null`, for
 * the caller to refuse by its own reason.
 *
 * @throws {ReceiptRefusal} `envelope_malformed` when the header cannot be
 *   read
 */
export function readUnprotectedLabel(
  envelope: StatementEnvelope,
  label: number,
): unknown {
  const data = envelope.unprotectedItem;
  const map = readCborHead(data, 0, UNPROTECTED_POLICY);
  let pos = map.end;
  let value: unknown;
  for (let i = 0n; i < map.arg!; i++) {
    // A key equals an integer label only when its first non-tag head is
    // an integer; any other key is skipped without decoding it.
    let at = pos;
    let head = readCborHead(data, at, UNPROTECTED_POLICY);
    while (head.major === 6) {
      at = head.end;
      head = readCborHead(data, at, UNPROTECTED_POLICY);
    }
    let match = false;
    let keyEnd: number;
    if (head.major === 0 || head.major === 1) {
      const key = walkCborItem(data, at, 0, UNPROTECTED_VALUE);
      match = key.value === label;
      keyEnd = key.end;
    } else {
      keyEnd = walkCborItem(data, pos, 0, UNPROTECTED_POLICY).end;
    }
    const item = match
      ? readBoundedValue(data, keyEnd)
      : walkCborItem(data, keyEnd, 0, UNPROTECTED_POLICY);
    if (match) value = item.value;
    pos = item.end;
  }
  return value;
}

/**
 * An admitted envelope's whole unprotected header, read as
 * {@link readUnprotectedLabel} reads one label's value: any key order, a
 * later duplicate label winning, tags dropped, text valid UTF-8, nesting
 * bounded by {@link MAX_NESTING_DEPTH} for each label's value, which reads
 * as `null` when deeper, as there. Major type 7 values read as what they
 * are, not as `null` as the reference does: `false`, `true`, a
 * `CborSimple` and a `CborFloat` (only CBOR null reads as `null`), as a
 * key or a value, so float and simple keys no longer share one entry. A key that is an array or a map is
 * skipped with its value, as there and in the reference. For a caller that
 * reads several labels; reading one, {@link readUnprotectedLabel} decodes
 * nothing else.
 *
 * @throws {ReceiptRefusal} `envelope_malformed` when the header cannot be
 *   read
 */
export function readUnprotectedHeader(
  envelope: StatementEnvelope,
): Map<unknown, unknown> {
  const data = envelope.unprotectedItem;
  const map = readCborHead(data, 0, UNPROTECTED_POLICY);
  const out = new Map<unknown, unknown>();
  let pos = map.end;
  for (let i = 0n; i < map.arg!; i++) {
    // As readUnprotectedLabel reads a key: an array or map key, however
    // deep, is skipped with its value and set nothing, as the reference
    // drops it.
    let at = pos;
    let head = readCborHead(data, at, UNPROTECTED_POLICY);
    while (head.major === 6) {
      at = head.end;
      head = readCborHead(data, at, UNPROTECTED_POLICY);
    }
    if (head.major === 4 || head.major === 5) {
      const keyEnd = walkCborItem(data, pos, 0, UNPROTECTED_POLICY).end;
      pos = walkCborItem(data, keyEnd, 0, UNPROTECTED_POLICY).end;
      continue;
    }
    const key = walkCborItem(data, pos, 0, UNPROTECTED_VALUE);
    const value = readBoundedValue(data, key.end);
    out.set(key.value, value.value);
    pos = value.end;
  }
  return out;
}

function envelopeMalformed(detail: string): never {
  throw new ReceiptRefusal("envelope_malformed", detail);
}

/**
 * The value at integer `label` of an admitted envelope's protected header,
 * as its own encoded item with its head as submitted, or `null` when the
 * label is absent.
 */
export function protectedHeaderItem(
  envelope: StatementEnvelope,
  label: number,
): Uint8Array | null {
  return envelope.protectedLabels.get(`i${label}`) ?? null;
}

/**
 * An admitted envelope's protected alg by value, as admission reads it:
 * `null` when absent, tagged or not an integer (D4), whatever head length
 * the signer wrote.
 */
export function protectedHeaderAlg(envelope: StatementEnvelope): bigint | null {
  return protectedAlgOf(envelope.protectedLabels);
}

/**
 * The protected header's alg when that is an untagged integer, else `null`
 * (D4: a tagged alg is left out).
 */
function protectedAlgOf(
  labels: ReadonlyMap<string, Uint8Array>,
): bigint | null {
  const item = labels.get(`i${COSE_LABEL_ALG}`);
  if (item === undefined || item[0]! >> 5 === 6) return null;
  // Only an integer is read, from its head, so any other value is left
  // unbuilt (a 1 MB array of maps would cost a Map per byte).
  const head = readCborHead(item, 0, V33_POLICY);
  if (head.major === 0) return head.arg!;
  if (head.major === 1) return -1n - head.arg!;
  return null;
}

/**
 * Walk the protected header as submitted (V33) and return each label's
 * value as its own encoded item, keyed `i<n>` for an integer label and
 * `t<s>` for a text one. Not `@forestrie/encoding`'s `walkProtectedHeader`,
 * which applies the receipt rule (ADR-0075) to a receipt's header.
 *
 * @throws {ReceiptRefusal} `protected_header_invalid`
 */
function walkSubmittedProtectedHeader(
  content: Uint8Array,
): Map<string, Uint8Array> {
  const h = readCborHead(content, 0, V33_POLICY);
  if (h.major !== 5) refuseHeader("not a map");
  const values = new Map<string, Uint8Array>();
  let pos = h.end;
  for (let i = 0n; h.arg === null || i < h.arg; i++) {
    if (h.arg === null) {
      if (pos >= content.length) refuseHeader("truncated");
      if (content[pos] === 0xff) {
        pos += 1;
        break;
      }
    }
    // The label's type is read from its first byte, so a label that is
    // neither an integer nor a text string is refused before it is walked.
    const lead = readCborHead(content, pos, V33_POLICY);
    let key: string;
    let labelEnd: number;
    if (lead.major === 0 || lead.major === 1) {
      key = `i${lead.major === 0 ? lead.arg! : -1n - lead.arg!}`;
      labelEnd = lead.end;
    } else if (lead.major === 3) {
      const label = walkCborItem(content, pos, 0, V33_VALUE);
      key = `t${label.value as string}`;
      labelEnd = label.end;
    } else {
      refuseHeader("a label that is not an integer or a text string");
    }
    if (values.has(key)) refuseHeader("a label twice");
    const value = walkCborItem(content, labelEnd, 0, V33_POLICY);
    values.set(key, content.subarray(labelEnd, value.end));
    pos = value.end;
  }
  if (pos !== content.length) refuseHeader("bytes after the map");
  return values;
}

function refuseHeader(detail: string): never {
  throw new ReceiptRefusal("protected_header_invalid", detail);
}
