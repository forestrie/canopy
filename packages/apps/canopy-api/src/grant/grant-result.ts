/**
 * Result of decoding a Forestrie-Grant transparent statement: the grant
 * from its -65538 fields, and its one receipt at 394 when it has been
 * sequenced (protocol ADR-0072 D3, D5).
 */

import type { Grant } from "./grant.js";

export interface GrantResult {
  /** Decoded grant (v0 wire: keys 1–6 only). */
  grant: Grant;
  /**
   * The grant's entry-digest (D3): the inner hash of its -65538 fields,
   * which is the payload its owner signed.
   */
  entryDigest: Uint8Array;
  /**
   * The receipt of inclusion at 394 (a -01 COSE_Sign1), absent before the
   * grant is sequenced. Its ts-leaf-data carries the grant's idtimestamp.
   */
  receipt?: Uint8Array;
  /** Raw transparent statement bytes (for the owner's COSE verify). */
  bytes: Uint8Array;
}
