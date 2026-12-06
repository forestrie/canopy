/**
 * A decoded CBOR float (major type 7, additional information 25/26/27: half,
 * single, double). Wrapped in a class rather than returned as a `number` so a
 * reader can never mistake a float for a major-type-0 unsigned integer — the
 * distinction a signed tree size turns on.
 *
 * Under the D6 reader only the shortest width that represents the value
 * exactly decodes: a `fa` or `fb` whose value fits a shorter width is
 * rejected, as is any NaN other than `f9 7e00`.
 */
export class CborFloat {
  constructor(readonly value: number) {}
}
