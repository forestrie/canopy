/**
 * register-signed-statement under protocol ADR-0071 §4 (amending ADR-0065
 * §4): endorsed session-key admission.
 *
 * canopy SCRAPI admission is THE leaf-signer enforcement point. When a leaf
 * carries a v3 session-key endorsement at protected `kcwt` (13), the (kid
 * binding, verify key) pair is resolved from that token — verified under
 * the grant's `grantData` root, UV per `GF_REQUIRES_USER_VERIFICATION`,
 * window against canopy's clock — and never from `grantData` directly. A
 * present-but-invalid endorsement, or -65801 in the protected header, is a
 * 403 with a distinct reason and never falls back. The unprotected header
 * is ignored (V45): no label there is an endorsement or a refusal.
 * Without an endorsement nothing changes (4a-rooted logs, custodian
 * bootstrap statements).
 *
 * Drives the real worker (`worker.fetch`) like scrapi-flow.test.ts: admitted
 * = 303 (queue bound) or the post-verification 503 naming SEQUENCING_QUEUE;
 * every rejection is a 4xx problem-details body.
 */

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  COSE_LABEL_KCWT,
  COSE_LABEL_SESSION_KEY_ENDORSEMENT,
  WEBAUTHN_ENVELOPE_LABEL,
  encodeCborDeterministic,
  encodeCoseSign1Raw,
  encodeSigStructure,
} from "@forestrie/encoding";
import {
  buildSessionKeyEndorsementTbs,
  readStatementEnvelope,
  SESSION_KEY_ENDORSEMENT_TYP,
} from "@forestrie/receipt-verify";
import worker from "../src/index";
import type { Env } from "../src/index";
import type { Grant } from "../src/grant";
import { uuidToBytes } from "../src/grant";
import { custodianStatementKidFromXyGrantData } from "../src/grant/custodian-statement-kid.js";
import { decodeCborAsObject } from "./helpers/cbor-decode-object.js";
import { forestrieGrantAuthorizationHeader } from "./helpers/custodian-transparent-grant";
import {
  seedGenesisChainIdentity,
  validGenesisV2Es256CborMap,
} from "./helpers/genesis-v2-body.js";
import { mintTestOnboardToken } from "./helpers/onboard-token.js";
import {
  buildEndorsement,
  buildVariantEndorsement,
  exportXy,
  FLAG_UP,
  FLAG_UV,
  generateP256,
  kcwtValue,
  signEndorsedStatement,
  signStatement,
  windowAround,
} from "./helpers/endorsed-statement.js";

const V2_CONTENT_TYPE =
  "application/vnd.forestrie.session-key-endorsement.v2+cbor";

const testEnv = env as unknown as Env;

const DATA_LOG_ID = "de305d54-75b4-431b-adb2-eb6b9e546014";
const OWNER_LOG_ID = "660e8400-e29b-41d4-a716-446655440001";

let bootstrapLogId = "";
/** The passkey root: grantData = root x‖y = on-chain logRootKey. */
let root: CryptoKeyPair;
let rootXy: Uint8Array;
/** The endorsed WebCrypto session key that signs per-turn leaves. */
let session: CryptoKeyPair;
let sessionXy: Uint8Array;
let idtimestampSeq = 100;

beforeAll(async () => {
  root = await generateP256();
  rootXy = await exportXy(root.publicKey);
  session = await generateP256();
  sessionXy = await exportXy(session.publicKey);

  bootstrapLogId = crypto.randomUUID();
  const { token } = await mintTestOnboardToken(testEnv, "endorsed-admission");
  await seedGenesisChainIdentity(
    testEnv,
    validGenesisV2Es256CborMap({ bootstrapKey: rootXy }),
  );
  const genesisBody = encodeCborDeterministic(
    validGenesisV2Es256CborMap({ bootstrapKey: rootXy }),
  ) as Uint8Array;
  const res = await worker.fetch(
    new Request(`http://localhost/api/forest/${bootstrapLogId}/genesis`, {
      method: "POST",
      headers: {
        "Content-Type": "application/cbor",
        Authorization: `Bearer ${token}`,
      },
      body: genesisBody,
    }),
    testEnv,
    {} as ExecutionContext,
  );
  expect(res.status).toBe(201);
});

/** Data-log statement grant rooted at `grantData` (byte 2 carries UV). */
function dataLogGrant(grantData: Uint8Array, opts?: { uv?: boolean }): Grant {
  const flags = new Uint8Array(8);
  flags[3] = 0x03; // GF_CREATE | GF_EXTEND
  flags[7] = 0x02; // GF_DATA_LOG
  if (opts?.uv) flags[2] |= 0x01; // GF_REQUIRES_USER_VERIFICATION
  return {
    logId: uuidToBytes(DATA_LOG_ID),
    ownerLogId: uuidToBytes(OWNER_LOG_ID),
    grant: flags,
    maxHeight: 0,
    minGrowth: 0,
    grantData,
  };
}

async function postStatement(
  grant: Grant,
  statement: Uint8Array,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  // The grant envelope is signed by the ROOT under the custodian profile
  // (the same shape scrapi-flow uses); it is authorised by inclusion, and
  // its signer is irrelevant to the statement-signer rules under test.
  const authHeader = await forestrieGrantAuthorizationHeader(
    grant,
    root.privateKey,
    custodianStatementKidFromXyGrantData(rootXy),
    new Uint8Array(8).fill(idtimestampSeq++ & 0xff),
  );
  const response = await worker.fetch(
    new Request(`http://localhost/register/${bootstrapLogId}/entries`, {
      method: "POST",
      headers: {
        "content-type": 'application/cose; cose-type="cose-sign1"',
        Authorization: authHeader,
      },
      body: statement,
    }),
    testEnv,
    {} as ExecutionContext,
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  const body =
    bytes.length > 0
      ? (decodeCborAsObject(bytes) as Record<string, unknown>)
      : null;
  return { status: response.status, body };
}

/** Admitted = enqueued (303) or the post-verification 503 (queue unbound). */
function expectAdmitted(r: {
  status: number;
  body: Record<string, unknown> | null;
}): void {
  expect([303, 503]).toContain(r.status);
  if (r.status === 503) {
    expect(String(r.body?.detail ?? "")).toContain("SEQUENCING_QUEUE");
  }
}

function expectForbidden(
  r: { status: number; body: Record<string, unknown> | null },
  reason: string,
): void {
  expect(r.status).toBe(403);
  expect(r.body?.reason).toBe(reason);
}

describe("register-signed-statement: endorsed session-key admission (ADR-0071 §4)", () => {
  it("admits a leaf signed by the endorsed session key (kid = cnf x, kcwt under grantData)", async () => {
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
    );
    const statement = await signEndorsedStatement(session, endorsement);
    expectAdmitted(await postStatement(dataLogGrant(rootXy), statement));
  });

  it("rejects an endorsement under a different root → endorsement_root_mismatch", async () => {
    const impostor = await generateP256();
    const endorsement = await buildEndorsement(
      impostor,
      sessionXy,
      windowAround(Date.now()),
    );
    const statement = await signEndorsedStatement(session, endorsement);
    expectForbidden(
      await postStatement(dataLogGrant(rootXy), statement),
      "endorsement_root_mismatch",
    );
  });

  it("rejects an endorsement whose kid names a key other than grantData (artifact confusion) → endorsement_root_mismatch", async () => {
    const other = await generateP256();
    const otherXy = await exportXy(other.publicKey);
    // Signed by the real root, but the signed kid is someone else's x.
    const tbs = buildSessionKeyEndorsementTbs({
      rootPublicKeyX: otherXy.slice(0, 32),
      sessionPublicKeyXY: sessionXy,
      ...windowAround(Date.now()),
    });
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
      { tbsOverride: tbs },
    );
    const statement = await signEndorsedStatement(session, endorsement);
    expectForbidden(
      await postStatement(dataLogGrant(rootXy), statement),
      "endorsement_root_mismatch",
    );
  });

  it("present-but-invalid never falls back: a root-signed, root-kid leaf carrying garbage at kcwt is refused", async () => {
    // Without the kcwt entry this exact statement is admissible under
    // grantData. With an unusable entry present, admission must not quietly
    // take the grantData route.
    for (const garbage of [
      new Uint8Array(64).fill(0xee), // bytes, not a COSE message
      1234, // not a COSE message at all
      "endorsement", // text
      [new Uint8Array(37), new Uint8Array(2)], // an envelope-shaped array
    ]) {
      const statement = await signStatement(
        root,
        rootXy.slice(0, 32),
        new Map(),
        new Map<number, unknown>([[COSE_LABEL_KCWT, garbage]]),
      );
      expectForbidden(
        await postStatement(dataLogGrant(rootXy), statement),
        "endorsement_invalid",
      );
    }
  });

  it("refuses the retired -65801 in the protected header → endorsement_invalid", async () => {
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
    );
    const statement = await signStatement(
      root,
      rootXy.slice(0, 32),
      new Map(),
      new Map<number, unknown>([
        [COSE_LABEL_SESSION_KEY_ENDORSEMENT, endorsement],
      ]),
    );
    expectForbidden(
      await postStatement(dataLogGrant(rootXy), statement),
      "endorsement_invalid",
    );
  });

  // V45: an entry's unprotected header is ignored uniformly, so admission
  // refuses no label for appearing there (protocol ADR-0072 D4). kcwt and
  // -65801 there are no endorsement, and -65800 there is no envelope
  // (FOR-781). Only an entry whose own alg is -65800 is refused.
  it.each<[string, number, (endorsement: Uint8Array) => unknown]>([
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
  ])(
    "admits an ES256 entry whose unprotected header holds %s, root-signed or endorsed (V45)",
    async (_n, label, value) => {
      const endorsement = await buildEndorsement(
        root,
        sessionXy,
        windowAround(Date.now()),
      );
      const unprotected = new Map<number, unknown>([
        [label, value(endorsement)],
      ]);
      // Root-signed under grantData: no endorsement is read.
      expectAdmitted(
        await postStatement(
          dataLogGrant(rootXy),
          await signStatement(root, rootXy.slice(0, 32), unprotected),
        ),
      );
      // Endorsed at protected kcwt: verified under the session key.
      expectAdmitted(
        await postStatement(
          dataLogGrant(rootXy),
          await signEndorsedStatement(session, endorsement, unprotected),
        ),
      );
    },
  );

  // ADR-0077: an unprotected kcwt is never the endorsement. A root-signed
  // entry with one verifies under the grant's root (the stray-label rows
  // above); one signed by the session key that token names is bound to
  // grantData's root, whose x is not its kid.
  it("refuses a session-signed entry whose only endorsement is a valid token at unprotected kcwt (13) → signer_mismatch (ADR-0077)", async () => {
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
    );
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy),
        await signStatement(
          session,
          sessionXy.slice(0, 32),
          new Map<number, unknown>([[COSE_LABEL_KCWT, kcwtValue(endorsement)]]),
        ),
      ),
      "signer_mismatch",
    );
  });

  it("rejects a v2 token at kcwt → endorsement_invalid (not grandfathered); at unprotected -65801 it is no endorsement → signer_mismatch", async () => {
    const v2 = await buildVariantEndorsement(
      root,
      new Map<number, unknown>([
        [1, -65800],
        [3, V2_CONTENT_TYPE],
        [4, rootXy.slice(0, 32)],
      ]),
      encodeCborDeterministic(
        new Map<string, unknown>([
          ["sessionKey", sessionXy],
          ["notBefore", Date.now() - 60_000],
          ["notAfter", Date.now() + 60_000],
        ]),
      ),
    );
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy),
        await signEndorsedStatement(session, v2),
      ),
      "endorsement_invalid",
    );
    // The v2 placement is ignored (V45), so the session-signed leaf is
    // bound to grantData, whose x is not its kid.
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy),
        await signStatement(
          session,
          sessionXy.slice(0, 32),
          new Map<number, unknown>([[COSE_LABEL_SESSION_KEY_ENDORSEMENT, v2]]),
        ),
      ),
      "signer_mismatch",
    );
  });

  it("window: expired, not yet valid, and malformed all → endorsement_expired; an nbf within skew is admitted", async () => {
    const now = Date.now();
    const nowS = Math.floor(now / 1000);
    const expired = await buildEndorsement(
      root,
      sessionXy,
      windowAround(now, { nbf: nowS - 10_000, exp: nowS - 1 }),
    );
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy),
        await signEndorsedStatement(session, expired),
      ),
      "endorsement_expired",
    );

    const notYet = await buildEndorsement(
      root,
      sessionXy,
      windowAround(now, { nbf: nowS + 60 * 60 }),
    );
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy),
        await signEndorsedStatement(session, notYet),
      ),
      "endorsement_expired",
    );

    const malformed = await buildVariantEndorsement(
      root,
      new Map<number, unknown>([
        [1, -65800],
        [4, rootXy.slice(0, 32)],
        [16, SESSION_KEY_ENDORSEMENT_TYP],
      ]),
      encodeCborDeterministic(
        new Map<number, unknown>([
          [4, nowS - 1], // exp
          [5, nowS], // nbf
          [
            8,
            new Map([
              [
                1,
                new Map<number, unknown>([
                  [1, 2],
                  [-1, 1],
                  [-2, sessionXy.slice(0, 32)],
                  [-3, sessionXy.slice(32, 64)],
                ]),
              ],
            ]),
          ],
        ]),
      ),
    );
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy),
        await signEndorsedStatement(session, malformed),
      ),
      "endorsement_expired",
    );

    // A browser clock a minute fast is tolerated (skew), not rejected.
    const slightlyAhead = await buildEndorsement(
      root,
      sessionXy,
      windowAround(now, { nbf: nowS + 60 }),
    );
    expectAdmitted(
      await postStatement(
        dataLogGrant(rootXy),
        await signEndorsedStatement(session, slightlyAhead),
      ),
    );
  });

  it("UV is governed by the grant flag: GF_REQUIRES_USER_VERIFICATION + UP-only → endorsement_uv_required", async () => {
    const upOnly = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
      { flags: FLAG_UP },
    );
    const upUv = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
      { flags: FLAG_UP | FLAG_UV },
    );
    expectForbidden(
      await postStatement(
        dataLogGrant(rootXy, { uv: true }),
        await signEndorsedStatement(session, upOnly),
      ),
      "endorsement_uv_required",
    );
    expectAdmitted(
      await postStatement(
        dataLogGrant(rootXy, { uv: true }),
        await signEndorsedStatement(session, upUv),
      ),
    );
    // No flag on the grant: UP alone suffices (ADR-0063 §4).
    expectAdmitted(
      await postStatement(
        dataLogGrant(rootXy),
        await signEndorsedStatement(session, upOnly),
      ),
    );
  });

  it("under an endorsement the kid must be the session x — root kid is signer_mismatch, custodian 16-byte kid is not consulted", async () => {
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
    );
    const rootKid = await signStatement(
      session,
      rootXy.slice(0, 32),
      new Map(),
      new Map<number, unknown>([[COSE_LABEL_KCWT, kcwtValue(endorsement)]]),
    );
    expectForbidden(
      await postStatement(dataLogGrant(rootXy), rootKid),
      "signer_mismatch",
    );
    const custodianKid = await signStatement(
      root,
      custodianStatementKidFromXyGrantData(rootXy),
      new Map(),
      new Map<number, unknown>([[COSE_LABEL_KCWT, kcwtValue(endorsement)]]),
    );
    expectForbidden(
      await postStatement(dataLogGrant(rootXy), custodianKid),
      "signer_mismatch",
    );
  });

  it("a valid endorsement does not admit a leaf signed by some other key claiming the session kid", async () => {
    const attacker = await generateP256();
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
    );
    const forged = await signStatement(
      attacker,
      sessionXy.slice(0, 32),
      new Map(),
      new Map<number, unknown>([[COSE_LABEL_KCWT, kcwtValue(endorsement)]]),
    );
    expect((await postStatement(dataLogGrant(rootXy), forged)).status).toBe(
      400,
    );
  });

  it("no endorsement: the grantData path is unchanged (4a-rooted and custodian-kid leaves admitted; a bare session-signed leaf is still signer_mismatch)", async () => {
    // 4a custody: the session key IS the root.
    const rooted = await signStatement(root, rootXy.slice(0, 32), new Map());
    expectAdmitted(await postStatement(dataLogGrant(rootXy), rooted));

    // Custodian bootstrap profile: 16-byte kid, still honoured without kcwt.
    const custodian = await signStatement(
      root,
      custodianStatementKidFromXyGrantData(rootXy),
      new Map(),
    );
    expectAdmitted(await postStatement(dataLogGrant(rootXy), custodian));

    // The pre-ADR-0065 live failure, still correct: an un-endorsed
    // session-signed leaf has no route to admission.
    const bare = await signStatement(
      session,
      sessionXy.slice(0, 32),
      new Map(),
    );
    expectForbidden(
      await postStatement(dataLogGrant(rootXy), bare),
      "signer_mismatch",
    );
  });

  it("refuses an entry whose own alg is -65800 before the signer source, with its reason (ADR-0072 D4)", async () => {
    // The strict envelope and the entry's own alg come first (spec §5.0):
    // a WebAuthn-signed entry is never an endorsed one.
    const statement = await signStatement(
      root,
      rootXy.slice(0, 32),
      new Map(),
      new Map<number, unknown>([[1, -65800]]),
    );
    const r = await postStatement(dataLogGrant(rootXy), statement);
    expect(r.status).toBe(400);
    expect(r.body?.reason).toBe("webauthn_entry_unsupported");
    expect(r.body?.detail).toMatch(/^webauthn_entry_unsupported: /);
  });

  it("reads the strict envelope first: tag 18 is admitted, an indefinite array head keeps its D2 reason (spec §5.0)", async () => {
    const plain = await signStatement(root, rootXy.slice(0, 32), new Map());
    const tagged = new Uint8Array([0xd2, ...plain]);
    expectAdmitted(await postStatement(dataLogGrant(rootXy), tagged));

    const indefinite = plain.slice();
    indefinite[0] = 0x9f;
    const r = await postStatement(dataLogGrant(rootXy), indefinite);
    expect(r.status).toBe(400);
    expect(r.body?.reason).toBe("envelope_not_shortest_form");
    expect(r.body?.detail).toMatch(/^envelope_not_shortest_form: /);
  });

  it("admits an endorsed leaf whose unprotected header is not deterministic (spec §5.5)", async () => {
    const endorsement = await buildEndorsement(
      root,
      sessionXy,
      windowAround(Date.now()),
    );
    const e = readStatementEnvelope(
      await signEndorsedStatement(session, endorsement),
    );
    // {32: 1, 1: 1}: unsorted keys, never decoded under D2.
    const unsorted = new Uint8Array([0xa2, 0x18, 0x20, 0x01, 0x01, 0x01]);
    const statement = new Uint8Array([
      0x84,
      ...e.protectedItem,
      ...unsorted,
      ...e.payloadItem,
      ...e.signatureItem,
    ]);
    expectAdmitted(await postStatement(dataLogGrant(rootXy), statement));
  });

  it("keeps the signer's head lengths inside the protected header: a non-shortest or indefinite kid head is admitted, custodian or endorsed (spec §5.5)", async () => {
    const kid = custodianStatementKidFromXyGrantData(rootXy);
    const x = sessionXy.slice(0, 32);
    const kcwt = [
      0x0d,
      ...(await buildEndorsement(root, sessionXy, windowAround(Date.now()))),
    ];
    // [row, signer, the kid item, the map's entries after it]
    const rows: [string, CryptoKeyPair, number[], number[]][] = [
      ["custodian, 58 10 head", root, [0x58, kid.length, ...kid], []],
      [
        "custodian, indefinite",
        root,
        [0x5f, 0x40 + kid.length, ...kid, 0xff],
        [],
      ],
      ["endorsed, 59 00 20 head", session, [0x59, 0x00, 0x20, ...x], kcwt],
      ["endorsed, indefinite", session, [0x5f, 0x58, 0x20, ...x, 0xff], kcwt],
    ];
    for (const [, signer, kidItem, rest] of rows) {
      const protectedBstr = new Uint8Array([
        rest.length === 0 ? 0xa2 : 0xa3,
        0x01,
        0x26,
        0x04,
        ...kidItem,
        ...rest,
      ]);
      const payload = new TextEncoder().encode('{"turn":"hello"}');
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          signer.privateKey,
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
      expectAdmitted(await postStatement(dataLogGrant(rootXy), statement));
    }
  });
});
