/**
 * Session-key endorsement v3 (protocol ADR-0071 §2, §3): the passkey root
 * endorses the plain-ES256 session key in a CWT whose `cnf` claim holds the
 * session COSE_Key, for the window `[nbf, exp)` in NumericDate seconds.
 * Synthetic assertions mirror the encoding package's ES256_WEBAUTHN
 * envelope tests (same challenge-binding construction).
 */

import { describe, expect, it } from "vitest";
import {
  COSE_ALG_ES256,
  CborTag,
  decodeCborDeterministic,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
} from "@forestrie/encoding";
import {
  assembleSessionKeyEndorsement,
  buildSessionKeyEndorsementTbs,
  checkEndorsementWindow,
  SESSION_KEY_ENDORSEMENT_TYP,
  verifySessionKeyEndorsement,
} from "../src/session-key-endorsement.js";
import { generateP256KeyPair as generateKeyPair } from "./helpers/grant-receipt-fixture.js";
import {
  assembleSessionKeyEndorsementForTest as buildVariantEndorsement,
  buildEndorsement,
  exportXy,
  FLAG_UP,
  FLAG_UV,
  synthesizeAssertion,
  WINDOW,
} from "./helpers/endorsed-leaf-fixture.js";

const V2_CONTENT_TYPE =
  "application/vnd.forestrie.session-key-endorsement.v2+cbor";
const V1_CONTENT_TYPE =
  "application/vnd.forestrie.session-key-endorsement+cbor";

/** The session COSE_Key, with `over` replacing or (as undefined) removing labels. */
function coseKeyOf(
  sessionXy: Uint8Array,
  over: Record<number, unknown> = {},
): Map<number, unknown> {
  const k = new Map<number, unknown>([
    [1, 2],
    [-1, 1],
    [-2, sessionXy.slice(0, 32)],
    [-3, sessionXy.slice(32, 64)],
  ]);
  for (const [label, v] of Object.entries(over)) {
    if (v === undefined) k.delete(Number(label));
    else k.set(Number(label), v);
  }
  return k;
}

/** The v3 claims, with `over` replacing or (as undefined) removing some. */
function claims(
  sessionXy: Uint8Array,
  over: {
    exp?: unknown;
    nbf?: unknown;
    cnf?: unknown;
    extra?: [number, unknown];
  } = {},
): Uint8Array {
  const m = new Map<number, unknown>([
    [4, "exp" in over ? over.exp : WINDOW.exp],
    [5, "nbf" in over ? over.nbf : WINDOW.nbf],
    [8, "cnf" in over ? over.cnf : new Map([[1, coseKeyOf(sessionXy)]])],
  ]);
  for (const [k, v] of [...m]) if (v === undefined) m.delete(k);
  if (over.extra) m.set(...over.extra);
  return encodeCborDeterministic(m);
}

/**
 * The claims with nbf the half-precision float 1.5 (`f9 3e00`): exp's
 * uint32 head and value take bytes 2 to 6, and nbf's value is byte 8.
 */
function floatNbf(sessionXy: Uint8Array): Uint8Array {
  const c = claims(sessionXy, { nbf: 0 });
  expect(c[8]).toBe(0x00);
  return new Uint8Array([
    ...c.subarray(0, 8),
    0xf9,
    0x3e,
    0x00,
    ...c.subarray(9),
  ]);
}

function v3Protected(rootX: Uint8Array): Map<number, unknown> {
  return new Map<number, unknown>([
    [1, -65800],
    [4, rootX],
    [16, SESSION_KEY_ENDORSEMENT_TYP],
  ]);
}

describe("verifySessionKeyEndorsement v3 (ADR-0071 §2)", () => {
  it("round-trips: root endorses session key; returned key verifies a leaf signature", async () => {
    const root = await generateKeyPair();
    const session = await generateKeyPair();
    const sessionXy = await exportXy(session.publicKey);
    const endorsement = await buildEndorsement(root, sessionXy, WINDOW);

    const result = await verifySessionKeyEndorsement(
      endorsement,
      root.publicKey,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sessionPublicKeyXY).toEqual(sessionXy);
    expect(result.nbf).toBe(WINDOW.nbf);
    expect(result.exp).toBe(WINDOW.exp);

    const leaf = new TextEncoder().encode("per-turn user envelope bytes");
    const leafSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      session.privateKey,
      leaf,
    );
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        result.sessionKey,
        leafSig,
        leaf,
      ),
    ).toBe(true);
  });

  it("is an untagged COSE Sign1 typed v3, with exactly exp, nbf and cnf", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const token = decodeCborDeterministic(
      await buildEndorsement(root, sessionXy, WINDOW),
    ) as unknown[];
    expect(Array.isArray(token)).toBe(true);
    expect(token).toHaveLength(4);
    const protectedMap = decodeCborDeterministic(token[0] as Uint8Array) as Map<
      number,
      unknown
    >;
    expect([...protectedMap.keys()]).toEqual([1, 4, 16]);
    expect(protectedMap.get(1)).toBe(-65800);
    expect(protectedMap.get(16)).toBe(
      "application/vnd.forestrie.session-key-endorsement.v3+cwt",
    );
    expect(token[2]).toEqual(claims(sessionXy));
  });

  it("verifies under a raw-coordinate anchor and pins kid == root x", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const rootXy = await exportXy(root.publicKey);
    const anchor = {
      x: rootXy.slice(0, 32),
      y: rootXy.slice(32, 64),
      curve: "P-256" as const,
    };
    const good = await verifySessionKeyEndorsement(
      await buildEndorsement(root, sessionXy, WINDOW),
      anchor,
    );
    expect(good.ok).toBe(true);

    // Same signing root, but the token's kid names a different key.
    const otherXy = await exportXy((await generateKeyPair()).publicKey);
    const mismatched = await buildEndorsement(root, sessionXy, WINDOW, {
      tbsOverride: buildSessionKeyEndorsementTbs({
        rootPublicKeyX: otherXy.slice(0, 32),
        sessionPublicKeyXY: sessionXy,
        ...WINDOW,
      }),
    });
    expect(await verifySessionKeyEndorsement(mismatched, anchor)).toEqual({
      ok: false,
      reason: "kid_mismatch",
    });
  });

  it("rejects a token signed by a different root", async () => {
    const root = await generateKeyPair();
    const impostor = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const endorsement = await buildEndorsement(impostor, sessionXy, WINDOW);
    expect(
      await verifySessionKeyEndorsement(endorsement, root.publicKey),
    ).toEqual({ ok: false, reason: "signature_invalid" });
  });

  it("rejects a plain-ES256-signed token — wrong alg, even with a valid signature", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const rootXy = await exportXy(root.publicKey);
    const protectedMap = v3Protected(rootXy.slice(0, 32));
    protectedMap.set(1, COSE_ALG_ES256);
    const protectedBstr = encodeCborDeterministic(protectedMap);
    const payloadBstr = claims(sessionXy);
    const signature = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        root.privateKey,
        new Uint8Array(
          encodeSigStructure(protectedBstr, new Uint8Array(0), payloadBstr),
        ),
      ),
    );
    const plain = encodeCoseSign1Raw(
      protectedBstr,
      new Map(),
      payloadBstr,
      signature,
    );
    expect(await verifySessionKeyEndorsement(plain, root.publicKey)).toEqual({
      ok: false,
      reason: "wrong_alg",
    });
  });

  it("rejects v2, v1 and untyped tokens — refused, not grandfathered", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const rootX = (await exportXy(root.publicKey)).slice(0, 32);
    const v2Payload = encodeCborDeterministic(
      new Map<string, unknown>([
        ["sessionKey", sessionXy],
        ["notBefore", WINDOW.nbf * 1000],
        ["notAfter", WINDOW.exp * 1000],
      ]),
    );
    const cases: [Map<number, unknown>, Uint8Array][] = [
      // The v2 and v1 tokens as they were built.
      [
        new Map<number, unknown>([
          [1, -65800],
          [3, V2_CONTENT_TYPE],
          [4, rootX],
        ]),
        v2Payload,
      ],
      [
        new Map<number, unknown>([
          [1, -65800],
          [3, V1_CONTENT_TYPE],
          [4, rootX],
        ]),
        encodeCborDeterministic(new Map([["sessionKey", sessionXy]])),
      ],
      // The v3 type as the content type rather than typ.
      [
        new Map<number, unknown>([
          [1, -65800],
          [3, SESSION_KEY_ENDORSEMENT_TYP],
          [4, rootX],
        ]),
        claims(sessionXy),
      ],
      // No type, or another one, over v3 claims.
      [
        new Map<number, unknown>([
          [1, -65800],
          [4, rootX],
        ]),
        claims(sessionXy),
      ],
      [
        new Map<number, unknown>([
          [1, -65800],
          [4, rootX],
          [16, "application/cwt"],
        ]),
        claims(sessionXy),
      ],
      [
        new Map<number, unknown>([
          [1, -65800],
          [4, rootX],
          [16, V2_CONTENT_TYPE],
        ]),
        claims(sessionXy),
      ],
    ];
    for (const [protectedMap, payloadBstr] of cases) {
      const endorsement = await buildVariantEndorsement(root, {
        protectedMap,
        payloadBstr,
      });
      expect(
        await verifySessionKeyEndorsement(endorsement, root.publicKey),
      ).toEqual({ ok: false, reason: "wrong_typ" });
    }
  });

  it("rejects claims that are not exactly exp, nbf and cnf of an EC2 P-256 key", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const protectedMap = v3Protected(
      (await exportXy(root.publicKey)).slice(0, 32),
    );
    const cnf = (over: Record<number, unknown>) =>
      new Map([[1, coseKeyOf(sessionXy, over)]]);
    const badPayloads: Uint8Array[] = [
      encodeCborDeterministic(new Map()),
      claims(sessionXy, { exp: undefined }),
      claims(sessionXy, { nbf: undefined }),
      claims(sessionXy, { cnf: undefined }),
      claims(sessionXy, { extra: [1, "issuer"] }), // iss: there is none
      claims(sessionXy, { extra: [6, WINDOW.nbf] }), // iat
      claims(sessionXy, { nbf: -1 }),
      claims(sessionXy, { exp: "soon" }),
      claims(sessionXy, { exp: new CborTag(1, WINDOW.exp) }), // a tagged date
      floatNbf(sessionXy), // a floating-point date
      claims(sessionXy, { cnf: new Map([[2, new Uint8Array(32)]]) }), // kid
      claims(sessionXy, {
        cnf: new Map<number, unknown>([
          [1, coseKeyOf(sessionXy)],
          [3, 1],
        ]),
      }),
      claims(sessionXy, { cnf: cnf({ 1: 1 }) }), // kty OKP
      claims(sessionXy, { cnf: cnf({ [-1]: 2 }) }), // crv P-384
      claims(sessionXy, { cnf: cnf({ [-2]: sessionXy.slice(0, 31) }) }),
      claims(sessionXy, { cnf: cnf({ [-3]: undefined }) }),
      claims(sessionXy, { cnf: cnf({ 3: -7 }) }), // alg in the key
      claims(sessionXy, { cnf: cnf({ 2: new Uint8Array(4) }) }), // kid in the key
      encodeCborDeterministic(sessionXy), // a bare bstr
      // Not deterministic: exp, nbf and cnf with nbf first.
      new Uint8Array([0xa3, 0x05, 0x01, 0x04, 0x02, 0x08, 0xa0]),
    ];
    for (const payloadBstr of badPayloads) {
      const endorsement = await buildVariantEndorsement(root, {
        protectedMap,
        payloadBstr,
      });
      expect(
        await verifySessionKeyEndorsement(endorsement, root.publicKey),
      ).toEqual({ ok: false, reason: "payload_invalid" });
    }
  });

  it("rejects a malformed window: exp <= nbf", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const rootX = (await exportXy(root.publicKey)).slice(0, 32);
    for (const [nbf, exp] of [
      [WINDOW.exp, WINDOW.nbf],
      [WINDOW.nbf, WINDOW.nbf],
    ]) {
      const endorsement = await buildVariantEndorsement(root, {
        protectedMap: v3Protected(rootX),
        payloadBstr: claims(sessionXy, { nbf, exp }),
      });
      expect(
        await verifySessionKeyEndorsement(endorsement, root.publicKey),
      ).toEqual({ ok: false, reason: "window_invalid" });
    }
    expect(() =>
      buildSessionKeyEndorsementTbs({
        rootPublicKeyX: rootX,
        sessionPublicKeyXY: sessionXy,
        nbf: WINDOW.exp,
        exp: WINDOW.nbf,
      }),
    ).toThrow();
  });

  it("rejects a token that is not an untagged COSE Sign1", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const token = await buildEndorsement(root, sessionXy, WINDOW);
    for (const bad of [
      new Uint8Array([0xd2, ...token]),
      new Uint8Array([0x83, 0x40, 0xa0, 0x40]),
      new Uint8Array([0xa0]),
    ]) {
      expect(await verifySessionKeyEndorsement(bad, root.publicKey)).toEqual({
        ok: false,
        reason: "endorsement_malformed",
      });
    }
  });

  it("rejects a missing or malformed kid", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    for (const kid of [undefined, new Uint8Array(20), "not-bytes"]) {
      const protectedMap = v3Protected(new Uint8Array(32));
      if (kid === undefined) protectedMap.delete(4);
      else protectedMap.set(4, kid);
      const endorsement = await buildVariantEndorsement(root, {
        protectedMap,
        payloadBstr: claims(sessionXy),
      });
      expect(
        await verifySessionKeyEndorsement(endorsement, root.publicKey),
      ).toEqual({ ok: false, reason: "kid_invalid" });
    }
  });

  it("enforces UV only when the caller requires it — distinct reason", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const upOnly = await buildEndorsement(root, sessionXy, WINDOW, {
      flags: FLAG_UP,
    });
    const upUv = await buildEndorsement(root, sessionXy, WINDOW, {
      flags: FLAG_UP | FLAG_UV,
    });
    expect(
      await verifySessionKeyEndorsement(upOnly, root.publicKey, {
        requireUserVerification: true,
      }),
    ).toEqual({ ok: false, reason: "uv_required" });
    expect(
      (
        await verifySessionKeyEndorsement(upUv, root.publicKey, {
          requireUserVerification: true,
        })
      ).ok,
    ).toBe(true);
    expect((await verifySessionKeyEndorsement(upOnly, root.publicKey)).ok).toBe(
      true,
    );
  });

  it("rejects a swapped cnf key — the challenge binds this token's bytes", async () => {
    const root = await generateKeyPair();
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    const attackerXy = await exportXy((await generateKeyPair()).publicKey);
    const honest = buildSessionKeyEndorsementTbs({
      rootPublicKeyX: (await exportXy(root.publicKey)).slice(0, 32),
      sessionPublicKeyXY: sessionXy,
      ...WINDOW,
    });
    const assertion = await synthesizeAssertion(root, honest.sigStructureBytes);
    const swapped = assembleSessionKeyEndorsement({
      tbs: { ...honest, payloadBstr: claims(attackerXy) },
      ...assertion,
    });
    expect(await verifySessionKeyEndorsement(swapped, root.publicKey)).toEqual({
      ok: false,
      reason: "signature_invalid",
    });
  });

  it("builder refuses malformed inputs", async () => {
    const sessionXy = await exportXy((await generateKeyPair()).publicKey);
    expect(() =>
      buildSessionKeyEndorsementTbs({
        rootPublicKeyX: new Uint8Array(20),
        sessionPublicKeyXY: sessionXy,
        ...WINDOW,
      }),
    ).toThrow();
    expect(() =>
      buildSessionKeyEndorsementTbs({
        rootPublicKeyX: new Uint8Array(32),
        sessionPublicKeyXY: sessionXy.slice(0, 32),
        ...WINDOW,
      }),
    ).toThrow();
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() =>
        buildSessionKeyEndorsementTbs({
          rootPublicKeyX: new Uint8Array(32),
          sessionPublicKeyXY: sessionXy,
          nbf: bad,
          exp: WINDOW.exp,
        }),
      ).toThrow();
    }
  });
});

describe("checkEndorsementWindow (ADR-0071 §3)", () => {
  const nbfMs = WINDOW.nbf * 1000;
  const expMs = WINDOW.exp * 1000;

  it.each([
    ["nbf exactly", nbfMs, { ok: true }],
    ["the last millisecond before exp", expMs - 1, { ok: true }],
    [
      "one millisecond before nbf",
      nbfMs - 1,
      { ok: false, reason: "endorsement_not_yet_valid" },
    ],
    ["exp exactly", expMs, { ok: false, reason: "endorsement_expired" }],
  ])("%s", (_name, atMs, want) => {
    expect(checkEndorsementWindow(WINDOW, atMs)).toEqual(want);
  });

  it("tolerates skew only before nbf", () => {
    expect(
      checkEndorsementWindow(WINDOW, nbfMs - 1000, { skewMs: 1000 }).ok,
    ).toBe(true);
    expect(checkEndorsementWindow(WINDOW, expMs, { skewMs: 1000 })).toEqual({
      ok: false,
      reason: "endorsement_expired",
    });
  });
});
