/**
 * Real-authenticator v2 session-key endorsement golden (devdocs
 * plan-2608-14 1.3; ADR-0065 §3), kept as the cutover's evidence (protocol
 * ADR-0071 §2, §6).
 *
 * test/fixtures/golden/session-key-endorsement-v2-real-authenticator.json was
 * captured from a REAL platform authenticator (Safari 26.2 / macOS Touch ID)
 * through thinker scribe-ui's dev-only /goldens harness
 * (`captureEndorsementGolden`): a throwaway passkey endorses a throwaway
 * session key, and the session key signs one canonical per-turn leaf
 * carrying the endorsement at unprotected -65801. Provenance:
 * session-key-endorsement-v2-real-authenticator.provenance.md.
 *
 * Version 3 refuses the v2 token by its type, and finds no endorsement in
 * the leaf: an entry's unprotected header is ignored (plan decision V45),
 * so the leaf is only an entry the session key signed. What a real device
 * emits is still pinned where
 * v3 reuses it unchanged: the WebAuthn envelope (BE|BS flags, Safari's
 * clientDataJSON) verifies under the root through the shared -65800
 * branch. A v3 golden is recaptured from a real authenticator by thinker.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  base64UrlEncode,
  verifyCoseSign1WithParsedKey,
} from "@forestrie/encoding";
import { verifySessionKeyEndorsement } from "../src/session-key-endorsement.js";
import { extractLeafEndorsement } from "../src/verify-endorsed-leaf.js";

interface EndorsementGolden {
  origin: string;
  rpId: string;
  contentType: string;
  rootX: string;
  rootY: string;
  sessionX: string;
  sessionY: string;
  notBefore: string;
  notAfter: string;
  endorsement: {
    coseSign1: string;
    payload: string;
    sigStructure: string;
    challengeB64u: string;
    authenticatorData: string;
    clientDataJSON: string;
  };
  leaf: { coseSign1: string; kid: string };
}

const golden = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "fixtures/golden/session-key-endorsement-v2-real-authenticator.json",
    ),
    "utf8",
  ),
) as EndorsementGolden;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const rootKey = {
  x: hexToBytes(golden.rootX),
  y: hexToBytes(golden.rootY),
  curve: "P-256" as const,
};
const sessionKey = {
  x: hexToBytes(golden.sessionX),
  y: hexToBytes(golden.sessionY),
  curve: "P-256" as const,
};
const endorsement = hexToBytes(golden.endorsement.coseSign1);
const leaf = hexToBytes(golden.leaf.coseSign1);

/** WebAuthn authenticatorData flag bits (byte 32). */
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;

describe("real-authenticator v2 session-key endorsement golden", () => {
  it("is the v2 artifact a real device produced for this origin", () => {
    expect(golden.contentType).toBe(
      "application/vnd.forestrie.session-key-endorsement.v2+cbor",
    );
    expect(golden.rpId).toBe("localhost");

    const clientData = JSON.parse(
      new TextDecoder().decode(hexToBytes(golden.endorsement.clientDataJSON)),
    ) as { type: string; challenge: string; origin: string };
    expect(clientData.type).toBe("webauthn.get");
    expect(clientData.origin).toBe(golden.origin);

    // UP|UV|BE|BS: a synced platform passkey, user-verified. No synthetic
    // vector sets BE|BS.
    const flags = hexToBytes(golden.endorsement.authenticatorData)[32]!;
    expect(flags & FLAG_UP).toBe(FLAG_UP);
    expect(flags & FLAG_UV).toBe(FLAG_UV);
    expect(flags & FLAG_BE).toBe(FLAG_BE);
    expect(flags & FLAG_BS).toBe(FLAG_BS);
  });

  it("binds the WebAuthn challenge to sha256(Sig_structure) (ADR-0063 §3)", async () => {
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        hexToBytes(golden.endorsement.sigStructure),
      ),
    );
    expect(base64UrlEncode(digest)).toBe(golden.endorsement.challengeB64u);
  });

  it("its assertion verifies under the passkey root with UV, through the shared -65800 branch", async () => {
    expect(
      await verifyCoseSign1WithParsedKey(endorsement, rootKey, {
        requireUserVerification: true,
      }),
    ).toBe(true);
    expect(await verifyCoseSign1WithParsedKey(endorsement, sessionKey)).toBe(
      false,
    );
  });

  it("is refused when one payload byte changes", async () => {
    const tampered = endorsement.slice();
    const payloadAt = golden.endorsement.coseSign1.indexOf(
      golden.endorsement.payload,
    );
    expect(payloadAt).toBeGreaterThan(0);
    // Flip the last byte of the endorsed session key (inside the payload).
    const at = payloadAt / 2 + golden.endorsement.payload.length / 2 - 1;
    tampered[at] = tampered[at]! ^ 0x01;
    expect(await verifyCoseSign1WithParsedKey(tampered, rootKey)).toBe(false);
  });

  it("is refused as a token: v2 is not grandfathered", async () => {
    expect(
      await verifySessionKeyEndorsement(endorsement, rootKey, {
        requireUserVerification: true,
      }),
    ).toEqual({ ok: false, reason: "wrong_typ" });
  });

  it("the leaf's endorsement at unprotected -65801 is ignored (V45): no endorsement, and the leaf is signed by the session key, not the root", async () => {
    expect(extractLeafEndorsement(leaf)).toEqual({ kind: "missing" });
    expect(await verifyCoseSign1WithParsedKey(leaf, sessionKey)).toBe(true);
    expect(await verifyCoseSign1WithParsedKey(leaf, rootKey)).toBe(false);
  });
});
