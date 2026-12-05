/**
 * UTF-8 for k6.
 *
 * k6's JavaScript runtime has no `TextEncoder`, which `@forestrie/encoding`
 * uses for CBOR text. Importing this module installs a WHATWG-conformant one
 * when the global is absent, and must come before any code that encodes
 * text. An unpaired surrogate encodes as U+FFFD, as `TextEncoder` does.
 *
 * Reference: WHATWG Encoding Standard §9.1 (UTF-8 encoder).
 */

/**
 * Encode a string as UTF-8.
 * @param {string} str - Any string, including unpaired surrogates
 * @returns {Uint8Array} - The UTF-8 bytes
 */
export function utf8Encode(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      const low = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      } else {
        code = 0xfffd;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

/** The `TextEncoder` installed when the runtime lacks one. */
class Utf8TextEncoder {
  get encoding() {
    return "utf-8";
  }

  encode(input = "") {
    return utf8Encode(String(input));
  }
}

if (typeof globalThis.TextEncoder === "undefined") {
  globalThis.TextEncoder = Utf8TextEncoder;
}
