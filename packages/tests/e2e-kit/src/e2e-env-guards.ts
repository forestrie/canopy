import { custodianCustodySignEnv } from "./custodian-custody-grant.js";
import { hasCoordinatorApiE2eEnv } from "./coordinator-api-env.js";
import { KS256_UNIVOCITY_MANIFEST_PLACEHOLDER } from "./system-test-manifest-constants.js";
import { CONTRACT_POOL_FILE_ENV } from "./univocity-contract-pool.js";
import { rootLogIdFromInstanceAddress } from "./instance-root-log-id.js";
import { univocityProvisionSkipReason } from "./univocity-genesis-e2e.js";

/**
 * Bootstrap root log id for the univocity instance a spec claimed: the id
 * {@link rootLogIdFromInstanceAddress} derives from `contractAddr`, which the
 * `-01` contract requires of a root's first checkpoint.
 *
 * Each pool contract is claimed once (one instance root, set once), so a
 * fresh contract gives a fresh id and the first `POST /register/.../grants`
 * still hits the MMRS-cold bootstrap branch on shared dev. A spec with
 * several roots claims one contract per root.
 */
export function e2eReceiptBootstrapRootLogId(contractAddr: string): string {
  return rootLogIdFromInstanceAddress(contractAddr);
}

const BOOTSTRAP_MINT_E2E_HELP =
  "Run via Doppler (project canopy, config dev or prod), e.g. task test:e2e. " +
  "See packages/tests/canopy-api/README.md.";

/** KS256 bootstrap signing material is required when a real KS256 contract is pinned. */
export function ks256BootstrapMaterialRequired(): boolean {
  const addr = process.env.E2E_UNIVOCITY_ADDRESS_KS256_BOOTSTRAP?.trim();
  if (!addr) return false;
  return (
    addr.toLowerCase() !== KS256_UNIVOCITY_MANIFEST_PLACEHOLDER.toLowerCase()
  );
}

/**
 * Root bootstrap mint requires the ops onboard token and univocity chain
 * binding switched on, plus contracts to root forests on: either a contract
 * pool ({@link CONTRACT_POOL_FILE_ENV}; each pooled variant carries its own
 * key) or one contract per alg pinned by env, with its bootstrap key file.
 */
export function assertBootstrapMintE2eEnv(): void {
  if (!process.env.CANOPY_OPS_ADMIN_TOKEN?.trim()) {
    throw new Error(
      `CANOPY_OPS_ADMIN_TOKEN is required to mint onboard tokens for POST /api/forest/{log-id}/genesis. ${BOOTSTRAP_MINT_E2E_HELP}`,
    );
  }
  if (process.env[CONTRACT_POOL_FILE_ENV]?.trim()) {
    if (process.env.E2E_SKIP_UNIVOCITY_CHAIN_BINDING?.trim() === "true") {
      throw new Error(
        `Univocity provision skipped (SKIP_UNIVOCITY_PROVISION). ${BOOTSTRAP_MINT_E2E_HELP}`,
      );
    }
    return;
  }
  const skip = univocityProvisionSkipReason();
  if (skip) {
    throw new Error(`${skip}. ${BOOTSTRAP_MINT_E2E_HELP}`);
  }
  if (!process.env.E2E_UNIVOCITY_ES256_BOOTSTRAP_PEM_FILE?.trim()) {
    throw new Error(
      `E2E_UNIVOCITY_ES256_BOOTSTRAP_PEM_FILE is required for ES256 root grants. ${BOOTSTRAP_MINT_E2E_HELP}`,
    );
  }
  if (
    ks256BootstrapMaterialRequired() &&
    !process.env.E2E_UNIVOCITY_KS256_BOOTSTRAP_KEY_FILE?.trim()
  ) {
    throw new Error(
      `E2E_UNIVOCITY_KS256_BOOTSTRAP_KEY_FILE is required for KS256 root grants. ${BOOTSTRAP_MINT_E2E_HELP}`,
    );
  }
}

/**
 * Receipt-polling bootstrap specs need coordinator env so Playwright can
 * upload wallet-signed delegation material for contract-bootstrap root logs.
 */
export function assertBootstrapReceiptE2eEnv(): void {
  assertBootstrapMintE2eEnv();
  if (!hasCoordinatorApiE2eEnv()) {
    throw new Error(
      "DELEGATION_COORDINATOR_URL and COORDINATOR_APP_TOKEN are required " +
        "for bootstrap receipt polling (coordinator delegation material loop). " +
        BOOTSTRAP_MINT_E2E_HELP,
    );
  }
}

/**
 * Full **system** e2e (SCRAPI + Custodian for child keys + ops onboard token + Univocity provision).
 */
export function assertSystemE2eEnv(): void {
  assertBootstrapReceiptE2eEnv();
  if (!custodianCustodySignEnv()) {
    throw new Error(
      `CUSTODIAN_URL and CUSTODIAN_APP_TOKEN are required for child custody keys. ${BOOTSTRAP_MINT_E2E_HELP}`,
    );
  }
}
