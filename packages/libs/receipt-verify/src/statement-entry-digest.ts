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
 * is -65800 is `webauthn_entry_unsupported` (D4).
 *
 * Mirrors `statement_envelope` in protocol `scripts/check-vectors.py`.
 */
import { COSE_ALG_ES256_WEBAUTHN } from "@forestrie/encoding";
import { ReceiptRefusal } from "./receipt-refusal.js";

/** Nesting below a protected-header label's value (ADR-0072 D6). */
const NESTING_LIMIT = 16;
const COSE_LABEL_ALG = 1;

/** The four elements of a Signed Statement, each as submitted. */
export type StatementEnvelope = {
  tagged: boolean;
  protectedItem: Uint8Array;
  /** The protected header map bytes (the byte string's content). */
  protectedHeader: Uint8Array;
  unprotectedItem: Uint8Array;
  payloadItem: Uint8Array;
  signatureItem: Uint8Array;
};

/**
 * The statement's entry-digest (D2).
 *
 * @throws {ReceiptRefusal} `envelope_not_shortest_form`,
 *   `envelope_malformed`, `protected_header_invalid` or
 *   `webauthn_entry_unsupported`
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
  const parts = [
    new Uint8Array([0xd2, 0x84]),
    envelope.protectedItem,
    new Uint8Array([0xa0]),
    envelope.payloadItem,
    envelope.signatureItem,
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/**
 * The content of an admitted envelope element that is a byte string, or
 * `null` for a nil (detached) payload.
 */
export function byteStringContent(item: Uint8Array): Uint8Array | null {
  const h = envelopeHead(item, 0);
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
  try {
    const r = new LenientReader(item);
    if (r.data[0]! >> 5 !== 2) return null;
    const content = r.byteStringContent();
    return r.pos === item.length ? content : null;
  } catch {
    return null;
  }
}

/**
 * Admit a Signed Statement under D2's strict envelope and D4's alg rule and
 * return its elements as submitted.
 *
 * @throws {ReceiptRefusal} as {@link statementEntryDigest}
 */
export function readStatementEnvelope(data: Uint8Array): StatementEnvelope {
  let h = envelopeHead(data, 0);
  const tagged = h.major === 6;
  if (tagged) {
    if (h.arg !== 18n) envelopeMalformed(`tag ${h.arg}`);
    h = envelopeHead(data, h.end);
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
    const start = off;
    const e = envelopeHead(data, off);
    off = e.end;
    if (element === "unprotected") {
      if (e.major !== 5)
        envelopeMalformed("the unprotected header is not a map");
      for (let i = 0n; i < 2n * e.arg; i++) off = envelopeSkip(data, off);
    } else if (element === "payload" && e.major === 7 && e.ai === 22) {
      // nil: a detached payload
    } else if (e.major !== 2) {
      envelopeMalformed(`the ${element} is not a byte string`);
    } else {
      if (BigInt(off) + e.arg > BigInt(data.length)) {
        envelopeMalformed("truncated");
      }
      off += Number(e.arg);
    }
    items.push(data.subarray(start, off));
  }
  if (off !== data.length) envelopeMalformed("bytes after the statement");
  const [protectedItem, unprotectedItem, payloadItem, signatureItem] =
    items as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const protectedHeader = protectedItem.subarray(
    envelopeHead(protectedItem, 0).end,
  );
  const alg = submittedProtectedAlg(protectedHeader);
  if (alg === BigInt(COSE_ALG_ES256_WEBAUTHN)) {
    throw new ReceiptRefusal(
      "webauthn_entry_unsupported",
      "the entry's own alg is -65800 (D4)",
    );
  }
  return {
    tagged,
    protectedItem,
    protectedHeader,
    unprotectedItem,
    payloadItem,
    signatureItem,
  };
}

/**
 * The unprotected header, read as the signer wrote it: any key order, tags
 * stripped, simple values and floats as null, a later duplicate label
 * winning. Text must be valid UTF-8 (`envelope_malformed`).
 */
export function readUnprotectedHeader(
  envelope: StatementEnvelope,
): Map<unknown, unknown> {
  const r = { data: envelope.unprotectedItem, pos: 0 };
  try {
    return lenientValue(r) as Map<unknown, unknown>;
  } catch (err) {
    throw new ReceiptRefusal(
      "envelope_malformed",
      `the unprotected header cannot be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * The integer labels of the unprotected header, and nothing else read: each
 * value is stepped over, never decoded, so nesting depth and text validity
 * below a label cannot fail it (spec 5.5; V33). A tag on a key is
 * stripped, as {@link readUnprotectedHeader} strips it.
 *
 * @throws {ReceiptRefusal} `envelope_malformed` or
 *   `envelope_not_shortest_form` for a head the strict envelope refuses
 */
export function unprotectedIntegerLabels(
  envelope: StatementEnvelope,
): Set<number | bigint> {
  const data = envelope.unprotectedItem;
  const map = envelopeHead(data, 0);
  const labels = new Set<number | bigint>();
  let off = map.end;
  for (let i = 0n; i < map.arg; i++) {
    let k = envelopeHead(data, off);
    while (k.major === 6) k = envelopeHead(data, k.end);
    if (k.major === 0 || k.major === 1) {
      const n = k.major === 0 ? k.arg : -1n - k.arg;
      labels.add(
        n >= BigInt(Number.MIN_SAFE_INTEGER) &&
          n <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(n)
          : n,
      );
    }
    off = envelopeSkip(data, off);
    off = envelopeSkip(data, off);
  }
  return labels;
}

/**
 * One item with definite, shortest heads (the envelope has checked them).
 * Integers are numbers when safe, else bigints.
 */
function lenientValue(r: { data: Uint8Array; pos: number }): unknown {
  const b = r.data[r.pos++]!;
  const major = b >> 5;
  const ai = b & 0x1f;
  let arg = BigInt(ai);
  if (ai >= 24 && ai <= 27) {
    const width = 1 << (ai - 24);
    arg = 0n;
    for (let i = 0; i < width; i++)
      arg = (arg << 8n) | BigInt(r.data[r.pos++]!);
  }
  const int = (n: bigint) =>
    n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(n)
      : n;
  switch (major) {
    case 0:
      return int(arg);
    case 1:
      return int(-1n - arg);
    case 2:
    case 3: {
      const bytes = r.data.subarray(r.pos, r.pos + Number(arg));
      r.pos += Number(arg);
      return major === 2 ? bytes : utf8.decode(bytes);
    }
    case 4:
      return Array.from({ length: Number(arg) }, () => lenientValue(r));
    case 5: {
      const m = new Map<unknown, unknown>();
      for (let i = 0n; i < arg; i++) {
        const k = lenientValue(r);
        const v = lenientValue(r);
        if (!(Array.isArray(k) || k instanceof Map)) m.set(k, v);
      }
      return m;
    }
    case 6:
      return lenientValue(r);
    default:
      return null;
  }
}

type Head = { major: number; ai: number; arg: bigint; end: number };

/** A definite head in shortest form, refused as the envelope's reasons. */
function envelopeHead(data: Uint8Array, off: number): Head {
  if (off >= data.length) envelopeMalformed("truncated");
  const major = data[off]! >> 5;
  const ai = data[off]! & 0x1f;
  off += 1;
  if (ai < 24) return { major, ai, arg: BigInt(ai), end: off };
  if (ai >= 24 && ai <= 27) {
    const width = 1 << (ai - 24);
    if (off + width > data.length) envelopeMalformed("truncated");
    const arg = readUint(data, off, width);
    const least = width === 1 ? 24n : 1n << BigInt(4 * width);
    if (major !== 7 && arg < least) {
      throw new ReceiptRefusal(
        "envelope_not_shortest_form",
        `argument ${arg} in ${width} bytes`,
      );
    }
    return { major, ai, arg, end: off + width };
  }
  if (ai === 31 && major >= 2 && major <= 5) {
    throw new ReceiptRefusal("envelope_not_shortest_form", "indefinite length");
  }
  return envelopeMalformed(
    `additional information ${ai} on major type ${major}`,
  );
}

/**
 * Skip one item with definite, shortest heads. It counts the items still to
 * skip instead of recursing, so an unprotected label's nesting is bounded by
 * nothing but the bytes.
 */
function envelopeSkip(data: Uint8Array, off: number): number {
  let pending = 1n;
  while (pending > 0n) {
    pending -= 1n;
    const h = envelopeHead(data, off);
    off = h.end;
    if (h.major === 2 || h.major === 3) {
      if (BigInt(off) + h.arg > BigInt(data.length)) {
        envelopeMalformed("truncated");
      }
      off += Number(h.arg);
    } else if (h.major === 4) {
      pending += h.arg;
    } else if (h.major === 5) {
      pending += 2n * h.arg;
    } else if (h.major === 6) {
      pending += 1n;
    } else if (h.major === 7 && h.ai === 24 && h.arg < 32n) {
      envelopeMalformed("a two-byte simple value below 32");
    }
  }
  return off;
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
  return walkProtectedHeader(envelope.protectedHeader).get(`i${label}`) ?? null;
}

/**
 * The protected header's alg when that is an untagged integer, else `null`
 * (D4: a tagged alg is left out).
 */
function submittedProtectedAlg(content: Uint8Array): bigint | null {
  const item = walkProtectedHeader(content).get(`i${COSE_LABEL_ALG}`);
  if (item === undefined || item[0]! >> 5 === 6) return null;
  const value = new LenientReader(item).validItem(0);
  return typeof value === "bigint" ? value : null;
}

/**
 * Walk the protected header as submitted (V33) and return each label's
 * value as its own encoded item, keyed `i<n>` for an integer label and
 * `t<s>` for a text one.
 *
 * @throws {ReceiptRefusal} `protected_header_invalid`
 */
function walkProtectedHeader(content: Uint8Array): Map<string, Uint8Array> {
  try {
    const r = new LenientReader(content);
    const h = r.head();
    if (h.major !== 5) {
      throw new ReceiptRefusal("protected_header_invalid", "not a map");
    }
    const values = new Map<string, Uint8Array>();
    for (let i = 0n; h.arg === null || i < h.arg; i++) {
      if (h.arg === null && r.peekBreak()) {
        r.pos += 1;
        break;
      }
      const label = r.validItem(0);
      if (label === undefined) {
        throw new ReceiptRefusal(
          "protected_header_invalid",
          "a label that is not an integer or a text string",
        );
      }
      const key = typeof label === "bigint" ? `i${label}` : `t${label}`;
      if (values.has(key)) {
        throw new ReceiptRefusal("protected_header_invalid", "a label twice");
      }
      const valueAt = r.pos;
      r.validItem(0);
      values.set(key, content.subarray(valueAt, r.pos));
    }
    if (r.pos !== content.length) {
      throw new ReceiptRefusal(
        "protected_header_invalid",
        "bytes after the map",
      );
    }
    return values;
  } catch (err) {
    if (err instanceof ReceiptRefusal) throw err;
    throw new ReceiptRefusal(
      "protected_header_invalid",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** Text kept exactly: a leading BOM is part of the string, as in Python. */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Reads valid CBOR with heads as written, definite or indefinite. */
class LenientReader {
  pos = 0;
  constructor(readonly data: Uint8Array) {}

  peekBreak(): boolean {
    if (this.pos >= this.data.length) throw new Error("truncated");
    return this.data[this.pos] === 0xff;
  }

  /** A head; `arg` is null for an indefinite length. */
  head(): { major: number; ai: number; arg: bigint | null } {
    if (this.pos >= this.data.length) throw new Error("truncated");
    const b = this.data[this.pos++]!;
    const major = b >> 5;
    const ai = b & 0x1f;
    if (ai < 24) return { major, ai, arg: BigInt(ai) };
    if (ai >= 24 && ai <= 27) {
      const width = 1 << (ai - 24);
      if (this.pos + width > this.data.length)
        throw new Error("truncated head");
      const arg = readUint(this.data, this.pos, width);
      this.pos += width;
      return { major, ai, arg };
    }
    if (ai === 31) return { major, ai, arg: null };
    throw new Error("a reserved head");
  }

  /**
   * One valid item `depth` below a label's value: the item if it is an
   * integer (as a bigint) or a text string, else `undefined`.
   */
  validItem(depth: number): bigint | string | undefined {
    if (depth > NESTING_LIMIT) throw new Error(`an item at depth ${depth}`);
    const start = this.pos;
    const h = this.head();
    if (h.major === 0 || h.major === 1) {
      if (h.arg === null) throw new Error("an indefinite-length integer");
      return h.major === 0 ? h.arg : -1n - h.arg;
    }
    if (h.major === 2 || h.major === 3) {
      const chunks: Uint8Array[] = [];
      if (h.arg !== null) {
        chunks.push(this.take(h.arg));
      } else {
        while (!this.peekBreak()) {
          const c = this.head();
          if (c.major !== h.major || c.arg === null) {
            throw new Error("a bad chunk of an indefinite string");
          }
          chunks.push(this.take(c.arg));
        }
        this.pos += 1;
      }
      if (h.major === 2) return undefined;
      // Each chunk on its own is valid UTF-8 (RFC 8949 section 3.2.3).
      return chunks.map((c) => utf8.decode(c)).join("");
    }
    if (h.major === 4 || h.major === 5) {
      const per = h.major === 5 ? 2n : 1n;
      let read = 0n;
      for (;;) {
        if (h.arg === null) {
          if (this.peekBreak()) {
            if (h.major === 5 && read % 2n === 1n) {
              throw new Error(
                "an indefinite-length map with a key and no value",
              );
            }
            this.pos += 1;
            break;
          }
        } else if (read >= h.arg * per) {
          break;
        }
        this.validItem(depth + 1);
        read += 1n;
      }
      return undefined;
    }
    if (h.arg === null) throw new Error("a break where an item belongs");
    if (h.major === 6) {
      this.validItem(depth + 1);
      return undefined;
    }
    if ((this.data[start]! & 0x1f) === 24 && h.arg < 32n) {
      throw new Error("a two-byte simple value below 32 is not well-formed");
    }
    return undefined;
  }

  /** The content of the byte string at the position, chunks joined. */
  byteStringContent(): Uint8Array {
    const h = this.head();
    if (h.arg !== null) return this.take(h.arg);
    const chunks: Uint8Array[] = [];
    while (!this.peekBreak()) {
      const c = this.head();
      if (c.major !== 2 || c.arg === null) {
        throw new Error("a bad chunk of an indefinite string");
      }
      chunks.push(this.take(c.arg));
    }
    this.pos += 1;
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  private take(n: bigint): Uint8Array {
    if (BigInt(this.pos) + n > BigInt(this.data.length)) {
      throw new Error("truncated string");
    }
    const out = this.data.subarray(this.pos, this.pos + Number(n));
    this.pos += Number(n);
    return out;
  }
}

function readUint(data: Uint8Array, off: number, width: number): bigint {
  let v = 0n;
  for (let i = 0; i < width; i++) v = (v << 8n) | BigInt(data[off + i]!);
  return v;
}
