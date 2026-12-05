import { getAddress } from "viem";

/**
 * Root log id of an `-01` ImutableUnivocity instance: the instance
 * address's first 16 bytes as a UUID (lower-case hex chars 0-31, 8-4-4-4-12).
 *
 * The contract reverts the first checkpoint with
 * `RootLogIdNotDerived(expected, given)` for any other root (protocol
 * ADR-0078, univocity v0.7.0). Same derivation as univocity-tools
 * `genesisLogIdFromImutableAddress` and forestrie-cli
 * `deploy-genesis-log-id.ts`. Child and data log ids stay random.
 *
 * @throws when `address` is not a 20-byte hex address.
 */
export function rootLogIdFromInstanceAddress(address: string): string {
  let normalized: string;
  try {
    normalized = getAddress(address);
  } catch {
    throw new Error(`expected 20-byte address, got ${address}`);
  }
  const h = normalized.slice(2).toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
