/**
 * Passkey session-key endorsement, version 3: a CWT carried at an endorsed
 * entry's protected `kcwt` (protocol
 * [ADR-0071](https://github.com/forestrie/protocol/blob/main/adr/adr-0071-session-key-endorsement-in-kcwt.md)
 * §2, §3, amending ADR-0064 and ADR-0065).
 *
 * A passkey log root signs ceremonies only; the per-turn entry signer is a
 * separate session key, endorsed by the root in a COSE Sign1 under the
 * ADR-0063 WebAuthn envelope. This module owns both sides of that token's
 * byte-exact shape:
 *
 * - build/assemble: the client constructs the TBS, hashes its Sig_structure
 *   into the WebAuthn challenge, and attaches the assertion + signature;
 * - verify: given the passkey root as trust anchor, validate the token
 *   (typed, challenge-bound, fail-closed) and yield the session public key
 *   and its validity window.
 *
 * The token is an untagged COSE Sign1 whose protected header is
 * `{1: -65800, 4: root x, 16: typ}` and whose payload is the claims set
 * `{4: exp, 5: nbf, 8: {1: COSE_Key}}`: exactly those claims, the session
 * key as an EC2 P-256 COSE_Key of exactly four labels, and the dates as
 * NumericDate seconds, all core deterministic. `typ` names version 3;
 * versions 2 and 1 are refused, not grandfathered.
 *
 * The window itself is NOT checked here: the reference time differs per
 * verifier (canopy's clock at admission; the receipted idtimestamp offline).
 * Callers apply {@link checkEndorsementWindow} with the time they hold.
 */

import {
  COSE_ALG_ES256_WEBAUTHN,
  COSE_LABEL_TYP,
  coseUnprotectedToMap,
  decodeCborDeterministic,
  encodeCborDeterministic,
  encodeSigStructure,
  verifyCoseSign1WithParsedKey,
  WEBAUTHN_ENVELOPE_LABEL,
  type ParsedVerifyKey,
} from "@forestrie/encoding";
import { importEs256PublicKeyFromGrantDataXy64 } from "./decode-trust-root-cbor.js";

/**
 * `typ` (label 16, RFC 9596) naming the version 3 token. Signed via the
 * Sig_structure, so the token's type and version are non-malleable.
 */
export const SESSION_KEY_ENDORSEMENT_TYP =
  "application/vnd.forestrie.session-key-endorsement.v3+cwt";

/** CWT claim keys (RFC 8392, RFC 8747) the token carries, and no others. */
const CLAIM_EXP = 4;
const CLAIM_NBF = 5;
const CLAIM_CNF = 8;
/** `cnf` confirmation method: a COSE_Key (RFC 8747 §3.1). */
const CNF_COSE_KEY = 1;

/** Default client window length: 7 days, in seconds (ADR-0071 §3). */
export const DEFAULT_ENDORSEMENT_WINDOW_SECONDS = 7 * 24 * 60 * 60;

/** WebAuthn authenticatorData UV flag bit (WebAuthn L2 §6.1). */
const AUTH_FLAG_UV = 0x04;

/**
 * Validity window of a token: NumericDate seconds, `nbf` inclusive and
 * `exp` exclusive.
 */
export interface EndorsementWindow {
  nbf: number;
  exp: number;
}

/** To-be-signed token halves plus the challenge preimage. */
export interface SessionKeyEndorsementTbs {
  /** Protected header map bytes `{1: -65800, 4: root x, 16: typ}`. */
  protectedBstr: Uint8Array;
  /** Payload bytes: the deterministic CBOR claims set. */
  payloadBstr: Uint8Array;
  /**
   * `Sig_structure` over the halves. The WebAuthn challenge MUST be
   * `base64url(sha256(sigStructureBytes))` (ADR-0063 §3).
   */
  sigStructureBytes: Uint8Array;
}

function isNumericDate(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

/**
 * Build the v3 TBS. The caller hashes `sigStructureBytes` into the
 * `navigator.credentials.get` challenge, then assembles with the assertion.
 *
 * @param input.rootPublicKeyX - Passkey root x coordinate (kid, 32 bytes)
 * @param input.sessionPublicKeyXY - Endorsed session public key x‖y (64 bytes)
 * @param input.nbf - Window start, NumericDate seconds, inclusive
 * @param input.exp - Window end, NumericDate seconds, exclusive; above nbf
 */
export function buildSessionKeyEndorsementTbs(
  input: {
    rootPublicKeyX: Uint8Array;
    sessionPublicKeyXY: Uint8Array;
  } & EndorsementWindow,
): SessionKeyEndorsementTbs {
  if (input.rootPublicKeyX.length !== 32) {
    throw new Error("endorsement kid must be the 32-byte root x coordinate");
  }
  if (input.sessionPublicKeyXY.length !== 64) {
    throw new Error("endorsed session key must be 64 bytes (x||y)");
  }
  if (
    !isNumericDate(input.nbf) ||
    !isNumericDate(input.exp) ||
    input.exp <= input.nbf
  ) {
    throw new Error(
      "endorsement window must be unsigned safe-integer seconds with exp > nbf",
    );
  }
  const protectedBstr = encodeCborDeterministic(
    new Map<number, unknown>([
      [1, COSE_ALG_ES256_WEBAUTHN],
      [4, input.rootPublicKeyX],
      [COSE_LABEL_TYP, SESSION_KEY_ENDORSEMENT_TYP],
    ]),
  );
  const coseKey = new Map<number, unknown>([
    [1, 2], // kty: EC2
    [-1, 1], // crv: P-256
    [-2, input.sessionPublicKeyXY.subarray(0, 32)],
    [-3, input.sessionPublicKeyXY.subarray(32, 64)],
  ]);
  const payloadBstr = encodeCborDeterministic(
    new Map<number, unknown>([
      [CLAIM_EXP, input.exp],
      [CLAIM_NBF, input.nbf],
      [CLAIM_CNF, new Map([[CNF_COSE_KEY, coseKey]])],
    ]),
  );
  const sigStructureBytes = encodeSigStructure(
    protectedBstr,
    new Uint8Array(0),
    payloadBstr,
  );
  return { protectedBstr, payloadBstr, sigStructureBytes };
}

/**
 * Assemble the token: an untagged COSE Sign1, the assertion in its
 * unprotected header at -65800 (ADR-0063 §2), the signature the
 * assertion's, converted to low-s P1363 r‖s by the caller. An endorsed
 * entry carries the token at protected `kcwt` as this CBOR value, not as a
 * byte string.
 */
export function assembleSessionKeyEndorsement(input: {
  tbs: SessionKeyEndorsementTbs;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** Low-s P1363 r‖s (64 bytes). */
  signature: Uint8Array;
}): Uint8Array {
  if (input.signature.length !== 64) {
    throw new Error("endorsement signature must be 64-byte P1363 r||s");
  }
  return encodeCborDeterministic([
    input.tbs.protectedBstr,
    new Map<number, unknown>([
      [
        WEBAUTHN_ENVELOPE_LABEL,
        [input.authenticatorData, input.clientDataJSON],
      ],
    ]),
    input.tbs.payloadBstr,
    input.signature,
  ]);
}

/** Verification failure reasons; the first check that broke. */
export type SessionKeyEndorsementFailureReason =
  | "endorsement_malformed"
  | "wrong_alg"
  | "wrong_typ"
  | "kid_invalid"
  | "kid_mismatch"
  | "payload_invalid"
  | "window_invalid"
  | "uv_required"
  | "signature_invalid"
  | "session_key_import_failed";

/** Verification outcome; failures name the first check that broke. */
export type SessionKeyEndorsementVerifyResult =
  | ({
      ok: true;
      /** Endorsed session public key, raw x‖y (64 bytes). */
      sessionPublicKeyXY: Uint8Array;
      /** The same key imported for ES256 verify of per-turn entries. */
      sessionKey: CryptoKey;
    } & EndorsementWindow)
  | { ok: false; reason: SessionKeyEndorsementFailureReason };

/** Options for {@link verifySessionKeyEndorsement}. */
export interface VerifySessionKeyEndorsementOptions {
  /**
   * Require the assertion's UV flag. At admission this is the grant's
   * `GF_REQUIRES_USER_VERIFICATION` (ADR-0065 §4); at DO onboarding, where
   * no grant exists yet, deployment config (ADR-0064 §3). User presence is
   * always required regardless.
   */
  requireUserVerification?: boolean;
  /** Emit JSON warning lines on failure paths (no secrets). */
  logFailures?: boolean;
  /** Included in JSON log lines. */
  logPrefix?: string;
}

/**
 * Verify a v3 token under the passkey root and yield the endorsed session
 * key plus its window. All the ADR-0063 envelope checks (challenge binding
 * to this token's `Sig_structure`, UP flag, ceremony type, low-s, both
 * fail-closed directions) run inside the shared `-65800` verify branch;
 * this function adds the ADR-0071 typing rules on top and reports a
 * missing-UV rejection under its own reason so admission can name it
 * (`endorsement_uv_required`).
 *
 * @param endorsementCbor - The token, as the CBOR item `kcwt` carries
 * @param rootKeys - Passkey root trust anchor(s), tried in order. Raw
 *   coordinate anchors additionally pin `kid == root x`.
 * @param opts - UV requirement and failure logging
 */
export async function verifySessionKeyEndorsement(
  endorsementCbor: Uint8Array,
  rootKeys: ParsedVerifyKey | ParsedVerifyKey[],
  opts?: VerifySessionKeyEndorsementOptions,
): Promise<SessionKeyEndorsementVerifyResult> {
  const anchors = Array.isArray(rootKeys) ? rootKeys : [rootKeys];

  const token = decodeToken(endorsementCbor);
  if (!token) return { ok: false, reason: "endorsement_malformed" };
  const header = token.protectedHeader;

  if (header.get(1) !== COSE_ALG_ES256_WEBAUTHN) {
    return { ok: false, reason: "wrong_alg" };
  }
  if (header.get(COSE_LABEL_TYP) !== SESSION_KEY_ENDORSEMENT_TYP) {
    return { ok: false, reason: "wrong_typ" };
  }
  const kid = header.get(4);
  if (!(kid instanceof Uint8Array) || kid.length !== 32) {
    return { ok: false, reason: "kid_invalid" };
  }

  const claims = decodeClaims(token.payload);
  if (claims.kind !== "ok") return { ok: false, reason: claims.kind };

  if (opts?.requireUserVerification) {
    const flags = envelopeFlags(token.unprotected);
    // A malformed envelope is left to the shared branch to reject; only a
    // well-shaped assertion that plainly lacks UV gets the distinct reason.
    if (flags !== null && (flags & AUTH_FLAG_UV) === 0) {
      return { ok: false, reason: "uv_required" };
    }
  }

  let kidMismatch = false;
  for (const anchor of anchors) {
    // When the anchor exposes raw coordinates, the signed kid must name it —
    // a valid signature under a root whose x is not the kid is evidence of
    // token confusion, not authorization (ADR-0064 §2 kid = root x).
    if (!(anchor instanceof CryptoKey) && !bytesEqual(anchor.x, kid)) {
      kidMismatch = true;
      continue;
    }
    const sigOk = await verifyCoseSign1WithParsedKey(endorsementCbor, anchor, {
      requireUserVerification: opts?.requireUserVerification,
      logFailures: opts?.logFailures,
      logPrefix: opts?.logPrefix ?? "session-key-endorsement",
    });
    if (!sigOk) continue;

    let sessionKey: CryptoKey;
    try {
      sessionKey = await importEs256PublicKeyFromGrantDataXy64(
        claims.sessionPublicKeyXY,
      );
    } catch {
      return { ok: false, reason: "session_key_import_failed" };
    }
    return {
      ok: true,
      sessionPublicKeyXY: claims.sessionPublicKeyXY,
      sessionKey,
      ...claims.window,
    };
  }

  return {
    ok: false,
    reason: kidMismatch ? "kid_mismatch" : "signature_invalid",
  };
}

/** Outcome of {@link checkEndorsementWindow}. */
export type EndorsementWindowCheck =
  | { ok: true }
  | { ok: false; reason: "endorsement_not_yet_valid" | "endorsement_expired" };

/**
 * Is `atMs` inside the token's window? `nbf × 1000 ≤ atMs < exp × 1000`
 * (ADR-0071 §3). `skewMs` (default 0) tolerates an `nbf` slightly in the
 * future of a wall-clock verifier; offline verifiers comparing against the
 * receipted idtimestamp leave it at 0 — that comparison is exact and
 * authoritative.
 *
 * Deliberately a pure function of the numbers so callers can (and must)
 * run it on every request, structurally outside any verified-endorsement
 * cache (ADR-0065 §4).
 */
export function checkEndorsementWindow(
  window: EndorsementWindow,
  atMs: number,
  opts?: { skewMs?: number },
): EndorsementWindowCheck {
  const skew = opts?.skewMs ?? 0;
  if (atMs + skew < window.nbf * 1000) {
    return { ok: false, reason: "endorsement_not_yet_valid" };
  }
  if (atMs >= window.exp * 1000) {
    return { ok: false, reason: "endorsement_expired" };
  }
  return { ok: true };
}

type DecodedToken = {
  protectedHeader: Map<unknown, unknown>;
  unprotected: unknown;
  payload: Uint8Array;
};

/** The token as an untagged, deterministic COSE Sign1, or null. */
function decodeToken(bytes: Uint8Array): DecodedToken | null {
  let token: unknown;
  let protectedHeader: unknown;
  try {
    token = decodeCborDeterministic(bytes);
    if (!Array.isArray(token) || token.length !== 4) return null;
    if (!(token[0] instanceof Uint8Array)) return null;
    protectedHeader = decodeCborDeterministic(token[0]);
  } catch {
    return null;
  }
  const [, unprotected, payload, signature] = token as unknown[];
  if (
    !(protectedHeader instanceof Map) ||
    !(unprotected instanceof Map) ||
    !(payload instanceof Uint8Array) ||
    !(signature instanceof Uint8Array)
  ) {
    return null;
  }
  return { protectedHeader, unprotected, payload };
}

type DecodedClaims =
  | { kind: "ok"; sessionPublicKeyXY: Uint8Array; window: EndorsementWindow }
  | { kind: "payload_invalid" }
  | { kind: "window_invalid" };

/** A map whose keys are exactly `keys`, in any order. */
function hasExactly(m: unknown, keys: number[]): m is Map<unknown, unknown> {
  return (
    m instanceof Map && m.size === keys.length && keys.every((k) => m.has(k))
  );
}

function bytes32(v: unknown): v is Uint8Array {
  return v instanceof Uint8Array && v.length === 32;
}

/**
 * Exactly `exp`, `nbf` and `cnf`, the dates unsigned integers, the key an
 * EC2 P-256 COSE_Key of exactly four labels (ADR-0071 §2) — anything else
 * is a failure, never a partial read.
 */
function decodeClaims(payload: Uint8Array): DecodedClaims {
  let claims: unknown;
  try {
    claims = decodeCborDeterministic(payload);
  } catch {
    return { kind: "payload_invalid" };
  }
  if (!hasExactly(claims, [CLAIM_EXP, CLAIM_NBF, CLAIM_CNF])) {
    return { kind: "payload_invalid" };
  }
  const exp = claims.get(CLAIM_EXP);
  const nbf = claims.get(CLAIM_NBF);
  const cnf = claims.get(CLAIM_CNF);
  if (!isNumericDate(exp) || !isNumericDate(nbf)) {
    return { kind: "payload_invalid" };
  }
  if (!hasExactly(cnf, [CNF_COSE_KEY])) return { kind: "payload_invalid" };
  const key = cnf.get(CNF_COSE_KEY);
  if (
    !hasExactly(key, [1, -1, -2, -3]) ||
    key.get(1) !== 2 ||
    key.get(-1) !== 1 ||
    !bytes32(key.get(-2)) ||
    !bytes32(key.get(-3))
  ) {
    return { kind: "payload_invalid" };
  }
  if (exp <= nbf) return { kind: "window_invalid" };
  const sessionPublicKeyXY = new Uint8Array(64);
  sessionPublicKeyXY.set(key.get(-2) as Uint8Array, 0);
  sessionPublicKeyXY.set(key.get(-3) as Uint8Array, 32);
  return { kind: "ok", sessionPublicKeyXY, window: { nbf, exp } };
}

/** Read the assertion's flags byte from the -65800 envelope, if well-shaped. */
function envelopeFlags(unprotected: unknown): number | null {
  const envelope = coseUnprotectedToMap(unprotected).get(
    WEBAUTHN_ENVELOPE_LABEL,
  );
  if (!Array.isArray(envelope) || envelope.length !== 2) return null;
  const authenticatorData = envelope[0];
  if (
    !(authenticatorData instanceof Uint8Array) ||
    authenticatorData.length < 37
  ) {
    return null;
  }
  return authenticatorData[32]!;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}
