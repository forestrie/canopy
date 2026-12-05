/**
 * verifyEndorsedLeaf — the single offline rung for a passkey-rooted log
 * (ADR-0065 §5 as protocol ADR-0071 §4 amends it): from public artifacts
 * only,
 *
 *   root (grantData) → endorsement (protected kcwt of the leaf) → session
 *     key → leaf (kid = cnf x, ES256 under the cnf key)
 *       → window (the receipt's idtimestamp in [nbf, exp))
 *         → receipt (inclusion of the leaf's entry-digest).
 *
 * Every rejection is a distinct stage/reason so a verifier can say WHICH
 * link broke, and no path verifies the leaf under the root.
 */

import { describe, expect, it } from "vitest";
import {
  COSE_LABEL_KCWT,
  COSE_LABEL_SESSION_KEY_ENDORSEMENT,
  WEBAUTHN_ENVELOPE_LABEL,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
} from "@forestrie/encoding";
import { readStatementEnvelope } from "../src/statement-entry-digest.js";
import { ReceiptRefusal } from "../src/receipt-refusal.js";
import {
  extractLeafEndorsement,
  verifyEndorsedLeaf,
  verifyEntrySignature,
} from "../src/verify-endorsed-leaf.js";
import { generateP256KeyPair } from "./helpers/grant-receipt-fixture.js";
import {
  assembleSessionKeyEndorsementForTest,
  buildEndorsedLeaf,
  buildEndorsedLeafFixture,
  buildEndorsement,
  buildLeaf,
  buildReceiptOverStatement,
  exportXy,
  FLAG_UP,
  FLAG_UV,
  idtimestampForUnixMs,
  kcwtValue,
  LEAF_MS,
  WINDOW,
} from "./helpers/endorsed-leaf-fixture.js";

const V2_CONTENT_TYPE =
  "application/vnd.forestrie.session-key-endorsement.v2+cbor";

describe("verifyEndorsedLeaf (ADR-0071 §4)", () => {
  it("happy path: root → endorsement → session leaf → receipt, window from the receipted idtimestamp", async () => {
    const f = await buildEndorsedLeafFixture();
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: f.rootXy,
      statementCbor: f.statement,
      receiptCbor: f.receipt,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sessionPublicKeyXY).toEqual(f.sessionXy);
    expect(result.nbf).toBe(WINDOW.nbf);
    expect(result.exp).toBe(WINDOW.exp);
    expect(result.leafIdtimestampMs).toBe(LEAF_MS);
  });

  it("rejects under the wrong root — the endorsement does not chain to this grantData", async () => {
    const f = await buildEndorsedLeafFixture();
    const other = await generateP256KeyPair();
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: await exportXy(other.publicKey),
      statementCbor: f.statement,
      receiptCbor: f.receipt,
      // Receipt trust is a separate rung; keep it satisfiable so the failure
      // is unambiguously the endorsement's.
      trustKeys: [f.root.publicKey],
    });
    expect(result).toEqual({
      ok: false,
      stage: "endorsement",
      reason: "endorsement_root_mismatch",
    });
  });

  it("rejects a leaf without an endorsement — never verifies a leaf under the root", async () => {
    // A 4a-shaped leaf (kid = root x, signed by the root) presented to the
    // endorsed rung: this rung has exactly one route and it starts at kcwt.
    const root = await generateP256KeyPair();
    const rootXy = await exportXy(root.publicKey);
    const statement = await buildLeaf(root, rootXy.slice(0, 32), new Map());
    const receipt = await buildReceiptOverStatement({
      sealer: root,
      statement,
      idtimestamp: idtimestampForUnixMs(LEAF_MS),
    });
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: rootXy,
      statementCbor: statement,
      receiptCbor: receipt,
    });
    expect(result).toEqual({
      ok: false,
      stage: "endorsement",
      reason: "endorsement_missing",
    });
  });

  it("checks the receipted idtimestamp against [nbf, exp) at its edges", async () => {
    const nbfMs = WINDOW.nbf * 1000;
    const expMs = WINDOW.exp * 1000;
    for (const [leafMs, want] of [
      [nbfMs, null],
      [expMs - 1, null],
      [nbfMs - 1, "endorsement_not_yet_valid"],
      [expMs, "endorsement_expired"],
    ] as const) {
      const f = await buildEndorsedLeafFixture({ leafMs });
      const result = await verifyEndorsedLeaf({
        rootPublicKeyXY: f.rootXy,
        statementCbor: f.statement,
        receiptCbor: f.receipt,
      });
      if (want === null) {
        expect(result).toMatchObject({ ok: true, leafIdtimestampMs: leafMs });
      } else {
        expect(result).toEqual({ ok: false, stage: "window", reason: want });
      }
    }
  });

  it("rejects a v2 endorsement at kcwt — not grandfathered", async () => {
    const root = await generateP256KeyPair();
    const session = await generateP256KeyPair();
    const rootXy = await exportXy(root.publicKey);
    const sessionXy = await exportXy(session.publicKey);
    const v2 = await assembleSessionKeyEndorsementForTest(root, {
      protectedMap: new Map<number, unknown>([
        [1, -65800],
        [3, V2_CONTENT_TYPE],
        [4, rootXy.slice(0, 32)],
      ]),
      payloadBstr: encodeCborDeterministic(
        new Map<string, unknown>([
          ["sessionKey", sessionXy],
          ["notBefore", WINDOW.nbf * 1000],
          ["notAfter", WINDOW.exp * 1000],
        ]),
      ),
    });
    const statement = await buildEndorsedLeaf(session, v2);
    const receipt = await buildReceiptOverStatement({
      sealer: root,
      statement,
      idtimestamp: idtimestampForUnixMs(LEAF_MS),
    });
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: rootXy,
      statementCbor: statement,
      receiptCbor: receipt,
    });
    expect(result).toEqual({
      ok: false,
      stage: "endorsement",
      reason: "endorsement_invalid",
    });
  });

  it("rejects -65801 in the protected header, and a kcwt that is not a COSE message (§4)", async () => {
    const f = await buildEndorsedLeafFixture();
    const sessionX = f.sessionXy.slice(0, 32);
    const misplaced = [
      // -65801 protected
      await buildLeaf(
        f.session,
        sessionX,
        new Map(),
        new Map([[COSE_LABEL_SESSION_KEY_ENDORSEMENT, f.endorsement]]),
      ),
      // the token at kcwt as a byte string, not a COSE message
      await buildLeaf(
        f.session,
        sessionX,
        new Map(),
        new Map([[COSE_LABEL_KCWT, f.endorsement]]),
      ),
    ];
    // The envelope reader refuses a protected -65801 (ADR-0077), so no
    // entry digest, and no receipt over it, exists for the first entry;
    // it is read before any receipt, so the second's receipt stands in.
    const receipt = await buildReceiptOverStatement({
      sealer: f.root,
      statement: misplaced[1]!,
      idtimestamp: f.idtimestamp,
    });
    for (const statement of misplaced) {
      expect(
        await verifyEndorsedLeaf({
          rootPublicKeyXY: f.rootXy,
          statementCbor: statement,
          receiptCbor: receipt,
        }),
      ).toEqual({
        ok: false,
        stage: "endorsement",
        reason: "endorsement_invalid",
      });
    }
  });

  it("refuses an entry whose envelope is not strict, with the envelope's reason", async () => {
    const f = await buildEndorsedLeafFixture();
    expect(f.statement[0]).toBe(0x84);
    const longHead = new Uint8Array([0x98, 0x04, ...f.statement.subarray(1)]);
    expect(() => extractLeafEndorsement(longHead)).toThrow(ReceiptRefusal);
    expect(
      await verifyEndorsedLeaf({
        rootPublicKeyXY: f.rootXy,
        statementCbor: longHead,
        receiptCbor: f.receipt,
      }),
    ).toEqual({
      ok: false,
      stage: "leaf",
      reason: "envelope_not_shortest_form",
    });
  });

  it("extracts the token from protected kcwt as its own encoded item", async () => {
    const f = await buildEndorsedLeafFixture();
    const extracted = extractLeafEndorsement(f.statement);
    expect(extracted).toEqual({
      kind: "ok",
      endorsement: f.endorsement,
      kid: f.sessionXy.slice(0, 32),
    });
  });

  // V45: an entry's unprotected header is ignored uniformly. No label there
  // is an endorsement, or a reason to refuse the entry (ADR-0072 D4).
  const strayUnprotected: [string, number, (e: Uint8Array) => unknown][] = [
    ["kcwt (13), a copy of the token", COSE_LABEL_KCWT, (e) => kcwtValue(e)],
    [
      "the retired -65801, the token as bytes",
      COSE_LABEL_SESSION_KEY_ENDORSEMENT,
      (e) => e,
    ],
    [
      "-65800, a WebAuthn envelope",
      WEBAUTHN_ENVELOPE_LABEL,
      () => [new Uint8Array(37), new Uint8Array(2)],
    ],
  ];

  it.each(strayUnprotected)(
    "verifies an endorsed ES256 leaf whose unprotected header holds %s (V45)",
    async (_n, label, value) => {
      const f = await buildEndorsedLeafFixture();
      const statement = await buildEndorsedLeaf(
        f.session,
        f.endorsement,
        new Map([[label, value(f.endorsement)]]),
      );
      expect(extractLeafEndorsement(statement)).toEqual({
        kind: "ok",
        endorsement: f.endorsement,
        kid: f.sessionXy.slice(0, 32),
      });
      const receipt = await buildReceiptOverStatement({
        sealer: f.root,
        statement,
        idtimestamp: f.idtimestamp,
      });
      const result = await verifyEndorsedLeaf({
        rootPublicKeyXY: f.rootXy,
        statementCbor: statement,
        receiptCbor: receipt,
      });
      expect(result.ok).toBe(true);
    },
  );

  it.each(strayUnprotected)(
    "reads no endorsement from a root-signed ES256 entry whose unprotected header holds %s (V45)",
    async (_n, label, value) => {
      const f = await buildEndorsedLeafFixture();
      const statement = await buildLeaf(
        f.root,
        f.rootXy.slice(0, 32),
        new Map([[label, value(f.endorsement)]]),
      );
      expect(extractLeafEndorsement(statement)).toEqual({ kind: "missing" });
      expect(await verifyEntrySignature(statement, f.root.publicKey)).toBe(
        true,
      );
    },
  );

  // ADR-0077: an unprotected kcwt is never the endorsement. The session key
  // signed this entry and its only endorsement is a valid v3 token at
  // unprotected kcwt (13), so no endorsement is read: verifyEndorsedLeaf
  // refuses it as endorsement_missing, and under the grant's root (the
  // grantData path, which admission reports as signer_mismatch) the entry's
  // signature does not verify.
  it("refuses a session-signed entry whose only endorsement is a valid token at unprotected kcwt (13) (ADR-0077)", async () => {
    const f = await buildEndorsedLeafFixture();
    const statement = await buildLeaf(
      f.session,
      f.sessionXy.slice(0, 32),
      new Map([[COSE_LABEL_KCWT, kcwtValue(f.endorsement)]]),
    );
    expect(extractLeafEndorsement(statement)).toEqual({ kind: "missing" });
    const receipt = await buildReceiptOverStatement({
      sealer: f.root,
      statement,
      idtimestamp: f.idtimestamp,
    });
    expect(
      await verifyEndorsedLeaf({
        rootPublicKeyXY: f.rootXy,
        statementCbor: statement,
        receiptCbor: receipt,
      }),
    ).toEqual({
      ok: false,
      stage: "endorsement",
      reason: "endorsement_missing",
    });
    expect(await verifyEntrySignature(statement, f.session.publicKey)).toBe(
      true,
    );
    expect(await verifyEntrySignature(statement, f.root.publicKey)).toBe(false);
  });

  // FOR-781 probe: the grantData path's signature check. Nothing in the
  // unprotected header is committed or read (ADR-0072 D4), so each of these
  // has the same entry-digest and the same verdict.
  it.each<[string, Map<number, unknown>]>([
    ["an empty unprotected header", new Map()],
    [
      "-65800 (the WebAuthn envelope label)",
      new Map([[-65800, new Uint8Array(0)]]),
    ],
    [
      "a -65800 envelope",
      new Map([
        [WEBAUTHN_ENVELOPE_LABEL, [new Uint8Array(37), new Uint8Array(0)]],
      ]),
    ],
    ["-70000", new Map([[-70000, new Uint8Array(0)]])],
  ])("verifyEntrySignature verifies an ES256 entry with %s", async (_n, u) => {
    const signer = await generateP256KeyPair();
    const xy = await exportXy(signer.publicKey);
    const entry = await buildLeaf(signer, xy.slice(0, 32), u);
    expect(await verifyEntrySignature(entry, signer.publicKey)).toBe(true);
  });

  it("verifies an entry whose unprotected header is not deterministic: D2 admits it, so the signature check never decodes it", async () => {
    const f = await buildEndorsedLeafFixture();
    const e = readStatementEnvelope(f.statement);
    // {32: 1, 1: 1}: unsorted keys, under the entry-digest's replacement.
    const unsorted = new Uint8Array([0xa2, 0x18, 0x20, 0x01, 0x01, 0x01]);
    const spliced = new Uint8Array([
      0x84,
      ...e.protectedItem,
      ...unsorted,
      ...e.payloadItem,
      ...e.signatureItem,
    ]);
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: f.rootXy,
      statementCbor: spliced,
      receiptCbor: f.receipt,
    });
    expect(result.ok).toBe(true);
  });

  it("keeps the signer's head lengths inside the protected header: a non-shortest or indefinite kid head verifies, as admission admits it (spec §5.1, §5.5)", async () => {
    const f = await buildEndorsedLeafFixture();
    const x = f.sessionXy.slice(0, 32);
    const kids: [string, Uint8Array][] = [
      ["59 00 20 head", new Uint8Array([0x59, 0x00, 0x20, ...x])],
      ["indefinite", new Uint8Array([0x5f, 0x58, 0x20, ...x, 0xff])],
    ];
    for (const [name, kid] of kids) {
      const protectedBstr = new Uint8Array([
        0xa3,
        0x01,
        0x26,
        0x04,
        ...kid,
        0x0d,
        ...f.endorsement,
      ]);
      const payload = new TextEncoder().encode("per-turn user envelope");
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          f.session.privateKey,
          new Uint8Array(
            encodeSigStructure(protectedBstr, new Uint8Array(0), payload),
          ),
        ),
      );
      const statement = encodeCoseSign1Raw(
        protectedBstr,
        new Map(),
        payload,
        signature,
      );
      const receipt = await buildReceiptOverStatement({
        sealer: f.root,
        statement,
        idtimestamp: f.idtimestamp,
      });
      const result = await verifyEndorsedLeaf({
        rootPublicKeyXY: f.rootXy,
        statementCbor: statement,
        receiptCbor: receipt,
      });
      expect(result, name).toMatchObject({ ok: true });
    }
  });

  it("rejects a leaf whose kid is not the endorsed session x", async () => {
    const f = await buildEndorsedLeafFixture();
    // Signed by the session key, but claiming the ROOT's kid.
    const statement = await buildLeaf(
      f.session,
      f.rootXy.slice(0, 32),
      new Map(),
      new Map([[COSE_LABEL_KCWT, kcwtValue(f.endorsement)]]),
    );
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: f.rootXy,
      statementCbor: statement,
      receiptCbor: f.receipt,
    });
    expect(result).toEqual({
      ok: false,
      stage: "leaf",
      reason: "signer_mismatch",
    });
  });

  it("tampered endorsement bytes: inclusion fails (the entry-digest covers the protected header)", async () => {
    const f = await buildEndorsedLeafFixture();
    // Re-endorse the same session key under the same root with a wider
    // window: a VALID endorsement, but not the bytes that were committed.
    const reissued = await buildEndorsement(f.root, f.sessionXy, {
      nbf: WINDOW.nbf - 1,
      exp: WINDOW.exp + 1,
    });
    const swapped = await buildEndorsedLeaf(f.session, reissued);
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: f.rootXy,
      statementCbor: swapped,
      receiptCbor: f.receipt, // receipt over the ORIGINAL leaf bytes
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The peak is recomputed from the (now different) leaf and the seal
    // signature no longer matches it.
    expect(result).toMatchObject({
      stage: "receipt",
      reason: "signature_invalid",
    });
  });

  it("substituted endorsement (another session key under the same root): the leaf signature fails", async () => {
    const f = await buildEndorsedLeafFixture();
    const attacker = await generateP256KeyPair();
    const attackerEndorsement = await buildEndorsement(
      f.root,
      await exportXy(attacker.publicKey),
      WINDOW,
    );
    // The honest session key signed the leaf; the attacker's endorsement is
    // spliced in (and the kid rewritten to the attacker's x).
    const spliced = await buildLeaf(
      f.session,
      (await exportXy(attacker.publicKey)).slice(0, 32),
      new Map(),
      new Map([[COSE_LABEL_KCWT, kcwtValue(attackerEndorsement)]]),
    );
    const result = await verifyEndorsedLeaf({
      rootPublicKeyXY: f.rootXy,
      statementCbor: spliced,
      receiptCbor: f.receipt,
    });
    expect(result).toEqual({
      ok: false,
      stage: "leaf",
      reason: "leaf_signature_invalid",
    });
  });

  it("honours requireUserVerification with the distinct reason", async () => {
    const upOnly = await buildEndorsedLeafFixture({ flags: FLAG_UP });
    expect(
      await verifyEndorsedLeaf(
        {
          rootPublicKeyXY: upOnly.rootXy,
          statementCbor: upOnly.statement,
          receiptCbor: upOnly.receipt,
        },
        { requireUserVerification: true },
      ),
    ).toEqual({
      ok: false,
      stage: "endorsement",
      reason: "endorsement_uv_required",
    });
    const upUv = await buildEndorsedLeafFixture({ flags: FLAG_UP | FLAG_UV });
    expect(
      (
        await verifyEndorsedLeaf(
          {
            rootPublicKeyXY: upUv.rootXy,
            statementCbor: upUv.statement,
            receiptCbor: upUv.receipt,
          },
          { requireUserVerification: true },
        )
      ).ok,
    ).toBe(true);
  });

  it("reads the window's idtimestamp from the receipt, refusing one it cannot read", async () => {
    const f = await buildEndorsedLeafFixture();
    expect(
      await verifyEndorsedLeaf({
        rootPublicKeyXY: f.rootXy,
        statementCbor: f.statement,
        receiptCbor: new Uint8Array([0xa0]),
      }),
    ).toEqual({ ok: false, stage: "receipt", reason: "receipt_malformed" });
  });
});
