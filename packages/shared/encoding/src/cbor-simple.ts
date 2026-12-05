/**
 * A decoded CBOR simple value (major type 7) other than false/true/null: the
 * immediate simple values 0–19, `undefined` (23) and the two-byte simple
 * values 32–255. Wrapped in a class rather than returned as a `number` so a
 * reader can never mistake a simple value for an integer, nor `undefined` for
 * an absent map entry.
 */
export class CborSimple {
  constructor(readonly value: number) {}
}
