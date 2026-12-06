/** A decoded CBOR tag (major type 6): `tag(number)` wrapping `value`. */
export class CborTag {
  constructor(
    readonly tag: number,
    readonly value: unknown,
  ) {}
}
