/**
 * Admission over REAL-authenticator bytes, at the version 3 cutover
 * (protocol ADR-0071 §2, §4, §6).
 *
 * The golden is a v2 session-key endorsement captured from Safari 26.2 /
 * macOS Touch ID via thinker scribe-ui's /goldens harness, plus one
 * per-turn leaf the endorsed session key signed with the endorsement at
 * unprotected -65801. It is frozen in receipt-verify, with its provenance.
 * Through {@link resolveEndorsedStatementSigner}, the resolver
 * register-signed-statement uses, the real leaf is now refused for its
 * endorsement's placement under every grant and clock, never falling back
 * to `grantData`. A v3 golden is recaptured from a real authenticator by
 * thinker.
 */

import { describe, expect, it } from "vitest";
import golden from "../../../libs/receipt-verify/test/fixtures/golden/session-key-endorsement-v2-real-authenticator.json";
import type { Grant } from "../src/grant";
import { uuidToBytes } from "../src/grant";
import { resolveEndorsedStatementSigner } from "../src/scrapi/endorsed-signer.js";

const DATA_LOG_ID = "de305d54-75b4-431b-adb2-eb6b9e546014";
const OWNER_LOG_ID = "660e8400-e29b-41d4-a716-446655440001";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Data-log statement grant rooted at `grantData`, UV required (byte 2). */
function uvDataLogGrant(grantData: Uint8Array): Grant {
  const flags = new Uint8Array(8);
  flags[2] = 0x01; // GF_REQUIRES_USER_VERIFICATION
  flags[3] = 0x03; // GF_CREATE | GF_EXTEND
  flags[7] = 0x02; // GF_DATA_LOG
  return {
    logId: uuidToBytes(DATA_LOG_ID),
    ownerLogId: uuidToBytes(OWNER_LOG_ID),
    grant: flags,
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

const leaf = hexToBytes(golden.leaf.coseSign1);
const rootXy = hexToBytes(golden.rootX + golden.rootY);
const sessionXy = hexToBytes(golden.sessionX + golden.sessionY);
const insideV2Window = Number(golden.notBefore) + 60_000;

describe("endorsed-signer: real-authenticator v2 endorsement golden", () => {
  it.each([
    ["the passkey root", rootXy],
    ["any other root", sessionXy],
  ])(
    "refuses the leaf's -65801 endorsement under %s → endorsement_invalid",
    async (_name, grantData) => {
      const resolved = await resolveEndorsedStatementSigner(
        leaf,
        uvDataLogGrant(grantData),
        { nowMs: insideV2Window },
      );
      expect(resolved.kind).toBe("rejected");
      if (resolved.kind !== "rejected") return;
      expect(resolved.reason).toBe("endorsement_invalid");
    },
  );
});
