/**
 * What a verified receipt of inclusion establishes about its entry
 * (protocol ADR-0072 D1, D10).
 */
export type VerifiedInclusion = {
  /** The node index the leaf is stored at. */
  mmrIndex: bigint;
  /** Read from the proof's ts-leaf-data (D1); the caller never supplies it. */
  idtimestamp: bigint;
  /** The accumulator peak the proof reaches and the signature covers. */
  peak: Uint8Array;
};
