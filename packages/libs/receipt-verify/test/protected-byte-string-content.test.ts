/**
 * {@link protectedByteStringContent} joins an indefinite byte string's
 * chunks however many there are (spec section 5.5).
 */
import { describe, expect, it } from "vitest";
import { protectedByteStringContent } from "../src/index.js";

describe("protectedByteStringContent", () => {
  it("joins 200k empty chunks of an indefinite kid, past a spread's limit", () => {
    const chunks = 200_000;
    const item = new Uint8Array(chunks + 3);
    item[0] = 0x5f;
    item.fill(0x40, 1, 1 + chunks);
    item[1 + chunks] = 0x41; // one chunk holding one byte
    item[2 + chunks] = 0x07;
    // the break goes last, after the one-byte chunk
    const withBreak = new Uint8Array(item.length + 1);
    withBreak.set(item);
    withBreak[item.length] = 0xff;
    expect(protectedByteStringContent(withBreak)).toEqual(
      new Uint8Array([0x07]),
    );
  });
});
