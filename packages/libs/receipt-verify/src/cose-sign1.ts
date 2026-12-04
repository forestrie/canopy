/**
 * A generic COSE_Sign1 as `decodeCborDeterministic` returns it, for the
 * checkpoint (`.sth`) reader. Receipts of inclusion have their own strict
 * codec (`inclusion-receipt.ts`).
 */
export type CoseSign1 = [
  protectedHeader: Uint8Array,
  unprotectedHeader: Map<number, unknown> | Record<string, unknown>,
  payload: Uint8Array | null,
  signature: Uint8Array,
];

export function unwrapCoseSign1Tag(value: unknown): unknown {
  if (value && typeof value === "object" && !(value instanceof Map)) {
    const tagged = value as { tag?: number; value?: unknown };
    if (
      Object.prototype.hasOwnProperty.call(tagged, "value") &&
      tagged.tag === 18
    ) {
      return tagged.value;
    }
  }
  return value;
}

export function requireCoseSign1(value: unknown): CoseSign1 {
  if (!Array.isArray(value) || value.length !== 4) {
    throw new Error("Receipt is not a COSE Sign1 array");
  }
  const [p, u, payload, sig] = value as unknown[];
  if (!(p instanceof Uint8Array) || !(sig instanceof Uint8Array)) {
    throw new Error("Invalid COSE Sign1 structure");
  }
  if (!(payload === null || payload instanceof Uint8Array)) {
    throw new Error("Invalid COSE Sign1 payload");
  }
  return [
    p,
    u as Map<number, unknown> | Record<string, unknown>,
    payload,
    sig,
  ] as CoseSign1;
}

export function toHeaderMap(
  value: Map<number, unknown> | Record<string, unknown>,
): Map<number, unknown> {
  if (value instanceof Map) return value as Map<number, unknown>;
  const out = new Map<number, unknown>();
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const n = Number(k);
      if (Number.isFinite(n)) out.set(n, v);
    }
  }
  return out;
}
