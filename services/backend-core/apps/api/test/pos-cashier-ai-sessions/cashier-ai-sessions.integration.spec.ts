/**
 * RT-1700 (RT-1645 slice d, `[GATED: security/auth]`) — the cashier AI operator session runtime, end to end on real
 * PostgreSQL, against `pos-cashier-ai-sessions.openapi.yaml` (every response body is validated with AJV).
 *
 * The admissions harness supplies the seeded tenants, stores, cashiers and devices, and the real
 * `CashierAdmissionsModule` (now also the owner of the AI session rows). On top of it this spec mounts the real
 * `CashierAiSessionsModule` (mint and end) and one probe route guarded exactly as a future Cashier Copilot route is
 * (`PosDeviceAuthGuard` then `AiOperatorAuthGuard`), which echoes the resolved context. The AI-side gate (kill switch,
 * tenant entitlement) is a controllable fake here; its real mapping is unit-tested in
 * `test/ai/cashier-ai-principal.unit.spec.ts`.
 *
 * Cases map to the RT-1645 F-7 matrix (Confluence 104988673 §12): 1-4, 9-11, 12-13 (as a live eligibility loss),
 * 14-20, 22, 29. Cases 5-8, 21, 23, 24, 28 and 30 are in the unit specs or need a Copilot route or the slice c ledger.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { Controller, HttpCode, Module, Post, Req, UseGuards } from "@nestjs/common";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import { DeviceBearer, PosDeviceAuthGuard } from "../../src/auth";
import type { TenantContextRequest } from "../../src/context";
import { loadOpenApiContracts } from "../../src/openapi/loader";
import { AiOperatorAuthGuard, AI_SESSION_HEADER } from "../../src/ai/cashier-sessions/ai-operator-auth.guard";
import { CashierAiSessionsModule } from "../../src/ai/cashier-sessions/cashier-ai-sessions.module";
import { CashierAiMintGate } from "../../src/ai/cashier-sessions/cashier-ai-sessions.gate";
import { DEFAULT_AI_SESSION_TTL_SECONDS } from "../../src/pos-cashier-admissions/ai-sessions.config";
import { AiSessionsRepository } from "../../src/pos-cashier-admissions/ai-sessions.repository";
import { aiSessionTokenDigest } from "../../src/pos-cashier-admissions/ai-sessions.service";
import { userAuthorizationLockKey } from "../../src/pos-cashier-admissions/cashier-admissions.repository";
import type { AiUnavailableCode } from "../../src/pos-cashier-admissions";
import {
  CASHIER,
  DEV_A1,
  DEV_A1_SECOND,
  DEV_B1,
  MANAGER,
  MANAGER_ROLE_A,
  MUTABLE,
  STORE_A1,
  TENANT_A,
  admitAs,
  admitted,
  endAs,
  h,
  http,
  online,
  resetState,
  skipped,
  startHarness,
  stopHarness,
  type FixtureDevice,
} from "../pos-cashier-admissions/__support__/admissions-harness";

const MINT = "/api/pos/v1/cashier-ai-sessions";
const endPath = (id: string): string => `${MINT}/${id}/end`;
const PROBE = "/api/pos/v1/ai/cashier-probe";

/** A stand-in Cashier Copilot route: the guard order every such route uses. */
@Controller("api/pos/v1/ai/cashier-probe")
@DeviceBearer()
@UseGuards(PosDeviceAuthGuard, AiOperatorAuthGuard)
class CashierProbeController {
  @Post()
  @HttpCode(200)
  probe(@Req() request: TenantContextRequest): unknown {
    return request.context;
  }
}

@Module({ imports: [CashierAiSessionsModule], controllers: [CashierProbeController] })
class CashierProbeModule {}

const gate: { system: AiUnavailableCode | null; entitlement: AiUnavailableCode | null } = { system: null, entitlement: null };
const fakeGate = {
  systemUnavailable: (): AiUnavailableCode | null => gate.system,
  entitlement: (): Promise<AiUnavailableCode | null> => Promise.resolve(gate.entitlement),
};

// ---------------------------------------------------------------------------
// Contract validation
// ---------------------------------------------------------------------------
const CONTRACT_ID = "pos-cashier-ai-sessions.openapi";
let ajv: Ajv | null = null;
function expectSchema(name: string, body: unknown): void {
  if (ajv === null) {
    const contract = loadOpenApiContracts().find((c) => c.id === CONTRACT_ID);
    if (!contract) throw new Error(`${CONTRACT_ID} not found`);
    ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema(contract.document as object, CONTRACT_ID);
  }
  const v: ValidateFunction | undefined = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
  if (!v) throw new Error(`ajv cannot resolve ${name}`);
  if (!v(body)) throw new Error(`${name} mismatch: ${JSON.stringify(v.errors)} for ${JSON.stringify(body)}`);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
interface Minted {
  kind: "minted";
  ai_session_id: string;
  ai_session_token: string;
  audience: string;
  expires_at: string;
  ttl_seconds: number;
  server_time: string;
}

const newKey = (): string => `rt1700-test:${randomUUID()}`;

async function admit(d: FixtureDevice, userId: string, extra: Record<string, unknown> = {}): Promise<string> {
  return admitted(await admitAs(d, online(userId, extra))).admission_id;
}

function mintAs(d: FixtureDevice, body: Record<string, unknown>, requestId: string = randomUUID()) {
  return http().post(MINT).set("authorization", `Bearer ${d.token}`).set("x-request-id", requestId).send(body);
}

function mintBody(admissionId: string, userId: string = CASHIER.id, key: string = newKey()): Record<string, unknown> {
  return { admission_id: admissionId, user_id: userId, idempotency_key: key };
}

function minted(res: { status: number; body: unknown }): Minted {
  expect(res.status).toBe(200);
  expectSchema("PosCashierAiSessionMintResponse", res.body);
  const body = res.body as { kind: string };
  if (body.kind !== "minted") throw new Error(`expected minted, got ${JSON.stringify(res.body)}`);
  return res.body as Minted;
}

function probeAs(d: FixtureDevice | null, token: string | null) {
  let req = http().post(PROBE);
  if (d !== null) req = req.set("authorization", `Bearer ${d.token}`);
  if (token !== null) req = req.set(AI_SESSION_HEADER, token);
  return req;
}

function expectInvalid(res: { status: number; body: unknown }, state: "expired" | "ended"): void {
  expect(res.status).toBe(401);
  expectSchema("AiSessionInvalidError", res.body);
  expect((res.body as { error: { ai_session_state: string } }).error.ai_session_state).toBe(state);
}

function expectRefused(res: { status: number; body: unknown }): void {
  expect(res.status).toBe(403);
  expectSchema("RefusedError", res.body);
  expect((res.body as { error: { code: string } }).error.code).toBe("refused");
}

interface SessionProbe {
  id: string;
  device_id: string;
  user_id: string;
  admission_id: string;
  token_hash: Buffer;
  mint_key_hash: Buffer | null;
  created_at: Date;
  expires_at: Date;
  ended_at: Date | null;
  end_reason: string | null;
}

async function session(id: string): Promise<SessionProbe> {
  const r = await h().admin.query<SessionProbe>("SELECT * FROM ai_operator_sessions WHERE id = $1", [id]);
  if (!r.rows[0]) throw new Error(`no session ${id}`);
  return r.rows[0];
}

async function sessionCount(): Promise<number> {
  const r = await h().admin.query<{ n: string }>("SELECT count(*)::text AS n FROM ai_operator_sessions");
  return Number(r.rows[0]!.n);
}

async function auditCategories(requestId: string): Promise<unknown[]> {
  const r = await h().admin.query<{ action: string; metadata: Record<string, unknown> }>(
    "SELECT action, metadata FROM audit_events WHERE request_id = $1 ORDER BY occurred_at, id",
    [requestId],
  );
  return r.rows.map((row) => [row.action, row.metadata["category"] ?? row.metadata["end_reason"] ?? null]);
}

async function suspend(userId: string): Promise<void> {
  await h().admin.query(
    `INSERT INTO cashier_suspensions (tenant_id, store_id, user_id, status, changed_by_user_id)
     VALUES ($1, $2, $3, 'suspended', $4)
     ON CONFLICT (tenant_id, store_id, user_id) DO UPDATE SET status = 'suspended'`,
    [TENANT_A, STORE_A1, userId, MANAGER.id],
  );
}

const AI_ENV = ["CASHIER_AI_SESSION_TTL_SECONDS", "CASHIER_AI_SESSION_MINT_RATE_LIMIT", "CASHIER_AI_SESSION_MINT_RATE_WINDOW_SECONDS"];

const savedAiEnv = new Map<string, string | undefined>(AI_ENV.map((name) => [name, process.env[name]]));

beforeAll(async () => {
  // The default-policy cases must not inherit a TTL or rate limit from the runner's environment.
  for (const name of AI_ENV) delete process.env[name];
  await startHarness("cashier-ai-sessions.integration.spec", {
    imports: [CashierAiSessionsModule, CashierProbeModule],
    overrides: [{ token: CashierAiMintGate, value: fakeGate }],
  });
}, 240_000);

afterAll(async () => {
  await stopHarness();
  for (const [name, value] of savedAiEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}, 60_000);

afterEach(async () => {
  if (skipped()) return;
  await h().admin.query("DELETE FROM cashier_suspensions");
  await resetState();
  gate.system = null;
  gate.entitlement = null;
  for (const name of AI_ENV) delete process.env[name];
});

// ===========================================================================
// Mint
// ===========================================================================
describe("mint", () => {
  it("mints a 300 s session for a live admission on this device; only digests are stored", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const key = newKey();
    const requestId = randomUUID();
    const body = minted(await mintAs(DEV_A1, mintBody(admissionId, CASHIER.id, key), requestId));
    expect(body.audience).toBe("rt.pos.cashier_ai");
    expect(body.ttl_seconds).toBe(DEFAULT_AI_SESSION_TTL_SECONDS);
    expect(Date.parse(body.expires_at) - Date.parse(body.server_time)).toBe(DEFAULT_AI_SESSION_TTL_SECONDS * 1000);
    const row = await session(body.ai_session_id);
    expect(row).toMatchObject({ device_id: DEV_A1.id, user_id: CASHIER.id, admission_id: admissionId, ended_at: null });
    expect(row.token_hash.equals(aiSessionTokenDigest(body.ai_session_token))).toBe(true);
    expect(row.mint_key_hash?.equals(aiSessionTokenDigest(key))).toBe(true);
    expect(await auditCategories(requestId)).toEqual([["pos.cashier_ai_session.minted", null]]);
  });

  it("applies the configured TTL (60..900) and falls back to 300 when out of range", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    process.env["CASHIER_AI_SESSION_TTL_SECONDS"] = "120";
    expect(minted(await mintAs(DEV_A1, mintBody(admissionId))).ttl_seconds).toBe(120);
    process.env["CASHIER_AI_SESSION_TTL_SECONDS"] = "901";
    expect(minted(await mintAs(DEV_A1, mintBody(admissionId))).ttl_seconds).toBe(300);
  });

  it("never outlives the admission: expires_at is the admission's when it ends sooner", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    await h().admin.query("UPDATE cashier_admissions SET expires_at = now() + interval '40 seconds' WHERE id = $1", [admissionId]);
    const body = minted(await mintAs(DEV_A1, mintBody(admissionId)));
    expect(body.ttl_seconds).toBeLessThanOrEqual(40);
    const admission = await h().admin.query<{ expires_at: Date }>("SELECT expires_at FROM cashier_admissions WHERE id = $1", [admissionId]);
    expect(Date.parse(body.expires_at)).toBeLessThanOrEqual(admission.rows[0]!.expires_at.getTime());
  });

  it("400 on an unknown field (a scope field) or a malformed id, after device authentication", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const scoped = await mintAs(DEV_A1, { ...mintBody(admissionId), store_id: STORE_A1 });
    expect(scoped.status).toBe(400);
    expectSchema("Error", scoped.body);
    const malformed = await mintAs(DEV_A1, mintBody("not-a-uuid"));
    expect(malformed.status).toBe(400);
    expectSchema("Error", malformed.body);
    const unauth = await http().post(MINT).send({ ...mintBody(admissionId), store_id: STORE_A1 });
    expect(unauth.status).toBe(401);
    expectSchema("Error", unauth.body);
  });

  it.each([
    ["unknown admission", "admission_not_found"],
    ["another device's admission (F-7 #4)", "admission_not_on_device"],
    ["another cashier's admission", "user_mismatch"],
    ["an ended admission", "admission_not_live"],
    ["a suspended cashier", "cashier_suspended"],
  ])("%s → generic 403 refused, cause only in the audit", async (label, category) => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    let device = DEV_A1;
    let body = mintBody(admissionId);
    if (category === "admission_not_found") body = mintBody(randomUUID());
    if (category === "admission_not_on_device") device = DEV_A1_SECOND;
    if (category === "user_mismatch") body = mintBody(admissionId, MUTABLE.id);
    if (category === "admission_not_live") await endAs(DEV_A1, admissionId);
    if (category === "cashier_suspended") await suspend(CASHIER.id);
    const requestId = randomUUID();
    const res = await mintAs(device, body, requestId);
    expectRefused(res);
    expect((res.body as { error: Record<string, unknown> }).error["admission_ended"]).toBeUndefined();
    expect(await auditCategories(requestId)).toEqual([["pos.cashier_ai_session.refused", category]]);
    expect(await sessionCount()).toBe(0);
    expect(label).toBeTruthy();
  });

  it("a tenant-B device cannot mint on a tenant-A admission (RLS): refused, nothing written", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    expectRefused(await mintAs(DEV_B1, mintBody(admissionId)));
    expect(await sessionCount()).toBe(0);
  });

  it("an admission ended by authorization loss refuses with admission_ended = authorization_revoked", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    await h().admin.query(
      "UPDATE cashier_admissions SET ended_at = now(), end_reason = 'authorization_revoked' WHERE id = $1",
      [admissionId],
    );
    const res = await mintAs(DEV_A1, mintBody(admissionId));
    expectRefused(res);
    expect((res.body as { error: Record<string, unknown> }).error["admission_ended"]).toBe("authorization_revoked");
  });

  it("kill switch off → unavailable feature_disabled_system, before any admission read; nothing minted (F-7 #20)", async () => {
    if (skipped()) return;
    gate.system = "feature_disabled_system";
    const requestId = randomUUID();
    // An unknown admission: a read would refuse, so `unavailable` proves the switch came first.
    const res = await mintAs(DEV_A1, mintBody(randomUUID()), requestId);
    expect(res.status).toBe(200);
    expectSchema("PosCashierAiSessionMintResponse", res.body);
    expect(res.body).toEqual({ kind: "unavailable", code: "feature_disabled_system" });
    expect(await auditCategories(requestId)).toEqual([]);
    expect(await sessionCount()).toBe(0);
  });

  it("not entitled → unavailable, after the admission checks; nothing minted", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    gate.entitlement = "not_entitled";
    const res = await mintAs(DEV_A1, mintBody(admissionId));
    expect(res.body).toEqual({ kind: "unavailable", code: "not_entitled" });
    expectRefused(await mintAs(DEV_A1, mintBody(randomUUID())));
    expect(await sessionCount()).toBe(0);
  });

  it("a second mint supersedes the first: one live session per admission (F-7 #18)", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const first = minted(await mintAs(DEV_A1, mintBody(admissionId)));
    const second = minted(await mintAs(DEV_A1, mintBody(admissionId)));
    expect(second.ai_session_id).not.toBe(first.ai_session_id);
    expect((await session(first.ai_session_id)).end_reason).toBe("superseded");
    expectInvalid(await probeAs(DEV_A1, first.ai_session_token), "ended");
    expect((await probeAs(DEV_A1, second.ai_session_token)).status).toBe(200);
  });
});

// ===========================================================================
// Idempotency and the rate limit
// ===========================================================================
describe("idempotency and the mint rate limit", () => {
  it("a replay re-issues the token of the SAME session; the earlier token stops working", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = mintBody(admissionId);
    const first = minted(await mintAs(DEV_A1, body));
    const replay = minted(await mintAs(DEV_A1, body));
    expect(replay.ai_session_id).toBe(first.ai_session_id);
    expect(replay.expires_at).toBe(first.expires_at);
    expect(replay.ai_session_token).not.toBe(first.ai_session_token);
    expect(await sessionCount()).toBe(1);
    expectInvalid(await probeAs(DEV_A1, first.ai_session_token), "ended");
    expect((await probeAs(DEV_A1, replay.ai_session_token)).status).toBe(200);
  });

  it("a replay whose session is ended under it (an end takes no mint lock) mints a NEW session, never a dead token", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = mintBody(admissionId);
    const first = minted(await mintAs(DEV_A1, body));
    const original = AiSessionsRepository.prototype.findByMintKey;
    const spy = jest.spyOn(AiSessionsRepository.prototype, "findByMintKey").mockImplementationOnce(async function (
      this: AiSessionsRepository,
      ...args: Parameters<AiSessionsRepository["findByMintKey"]>
    ) {
      const row = await original.apply(this, args);
      // The session ends after the mint judged it live (a concurrent `end` on its own connection).
      await h().admin.query("UPDATE ai_operator_sessions SET ended_at = now(), end_reason = 'client_end' WHERE id = $1", [row!.id]);
      return row;
    });
    try {
      const replay = minted(await mintAs(DEV_A1, body));
      expect(replay.ai_session_id).not.toBe(first.ai_session_id);
      expect((await probeAs(DEV_A1, replay.ai_session_token)).status).toBe(200);
      expect((await session(first.ai_session_id)).end_reason).toBe("client_end");
    } finally {
      spy.mockRestore();
    }
  });

  it("a replay that falls back to a new session is charged to the mint budget: 429 when the budget is spent", async () => {
    if (skipped()) return;
    process.env["CASHIER_AI_SESSION_MINT_RATE_LIMIT"] = "1";
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = mintBody(admissionId);
    const first = minted(await mintAs(DEV_A1, body));
    const original = AiSessionsRepository.prototype.findByMintKey;
    const spy = jest.spyOn(AiSessionsRepository.prototype, "findByMintKey").mockImplementationOnce(async function (
      this: AiSessionsRepository,
      ...args: Parameters<AiSessionsRepository["findByMintKey"]>
    ) {
      const row = await original.apply(this, args);
      await h().admin.query("UPDATE ai_operator_sessions SET ended_at = now(), end_reason = 'client_end' WHERE id = $1", [row!.id]);
      return row;
    });
    try {
      const res = await mintAs(DEV_A1, body);
      expect(res.status).toBe(429);
      expectSchema("Error", res.body);
      expect(await sessionCount()).toBe(1);
      expect((await session(first.ai_session_id)).end_reason).toBe("client_end");
    } finally {
      spy.mockRestore();
    }
  });

  it("uppercase ids are accepted and normalized: an identical uppercase retry is a replay, not a 409", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = { ...mintBody(admissionId), admission_id: admissionId.toUpperCase(), user_id: CASHIER.id.toUpperCase() };
    const first = minted(await mintAs(DEV_A1, body));
    const replay = minted(await mintAs(DEV_A1, body));
    expect(replay.ai_session_id).toBe(first.ai_session_id);
    expect(await sessionCount()).toBe(1);
  });

  it("the same key with a different body → 409, nothing applied", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const key = newKey();
    minted(await mintAs(DEV_A1, mintBody(admissionId, CASHIER.id, key)));
    const res = await mintAs(DEV_A1, mintBody(admissionId, MUTABLE.id, key));
    expect(res.status).toBe(409);
    expectSchema("Error", res.body);
    expect(await sessionCount()).toBe(1);
  });

  it("over the per-device limit → 429; a replay is not counted", async () => {
    if (skipped()) return;
    process.env["CASHIER_AI_SESSION_MINT_RATE_LIMIT"] = "2";
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = mintBody(admissionId);
    minted(await mintAs(DEV_A1, body));
    minted(await mintAs(DEV_A1, body));
    minted(await mintAs(DEV_A1, body));
    minted(await mintAs(DEV_A1, mintBody(admissionId)));
    const res = await mintAs(DEV_A1, mintBody(admissionId));
    expect(res.status).toBe(429);
    expectSchema("Error", res.body);
  });
});

// ===========================================================================
// The per-call live check (AiOperatorAuthGuard)
// ===========================================================================
describe("AiOperatorAuthGuard: every call re-checks the session, admission and cashier", () => {
  async function live(): Promise<{ admissionId: string; token: string; id: string }> {
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = minted(await mintAs(DEV_A1, mintBody(admissionId)));
    return { admissionId, token: body.ai_session_token, id: body.ai_session_id };
  }

  it("a valid session resolves the ai_operator principal: the cashier, exactly the device's store", async () => {
    if (skipped()) return;
    const s = await live();
    const res = await probeAs(DEV_A1, s.token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      userId: CASHIER.id,
      tenantId: TENANT_A,
      storeId: STORE_A1,
      isPlatformAdmin: false,
      source: "ai_operator",
      storeAccess: { kind: "specific", storeIds: [STORE_A1] },
      aiOperator: { aiSessionId: s.id, admissionId: s.admissionId, deviceId: DEV_A1.id },
    });
    expect(JSON.stringify(res.body)).not.toContain(s.token);
  });

  it("device token only → 401 ai_session_invalid ended (F-7 #1); AI token only → 401 on the device scheme (#2)", async () => {
    if (skipped()) return;
    const s = await live();
    expectInvalid(await probeAs(DEV_A1, null), "ended");
    expectInvalid(await probeAs(DEV_A1, "not-a-token"), "ended");
    const tokenOnly = await probeAs(null, s.token);
    expect(tokenOnly.status).toBe(401);
    expect((tokenOnly.body as { error: { code: string } }).error.code).toBe("unauthorized");
  });

  it("another device's bearer → 401 ended, and the session is NOT ended (F-7 #3)", async () => {
    if (skipped()) return;
    const s = await live();
    expectInvalid(await probeAs(DEV_A1_SECOND, s.token), "ended");
    expect((await session(s.id)).ended_at).toBeNull();
    expect((await probeAs(DEV_A1, s.token)).status).toBe(200);
  });

  it("a takeover on another device ends the AI session at the next call (F-7 #9)", async () => {
    if (skipped()) return;
    const s = await live();
    await admit(DEV_A1_SECOND, CASHIER.id, { takeover: true });
    expectInvalid(await probeAs(DEV_A1, s.token), "ended");
    expect((await session(s.id)).end_reason).toBe("admission_ended");
  });

  it("a cashier sign-out (admission device_end) ends it (F-7 #10)", async () => {
    if (skipped()) return;
    const s = await live();
    await endAs(DEV_A1, s.admissionId);
    expectInvalid(await probeAs(DEV_A1, s.token), "ended");
    expect((await session(s.id)).end_reason).toBe("admission_ended");
  });

  it("an admission ended by authorization loss ends it as authorization_revoked (F-7 #11)", async () => {
    if (skipped()) return;
    const s = await live();
    await h().admin.query(
      "UPDATE cashier_admissions SET ended_at = now(), end_reason = 'authorization_revoked' WHERE id = $1",
      [s.admissionId],
    );
    expectInvalid(await probeAs(DEV_A1, s.token), "ended");
    expect((await session(s.id)).end_reason).toBe("authorization_revoked");
  });

  it("a live eligibility loss with no admission end ends it as cashier_ineligible (F-7 #12, #13)", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, MUTABLE.id);
    const body = minted(await mintAs(DEV_A1, mintBody(admissionId, MUTABLE.id)));
    await h().admin.query("UPDATE memberships SET role_id = $2 WHERE id = $1", [MUTABLE.membership, MANAGER_ROLE_A]);
    expectInvalid(await probeAs(DEV_A1, body.ai_session_token), "ended");
    expect((await session(body.ai_session_id)).end_reason).toBe("cashier_ineligible");
  });

  it("a suspension (which ends no admission) ends it as cashier_suspended (F-7 #14)", async () => {
    if (skipped()) return;
    const s = await live();
    await suspend(CASHIER.id);
    expectInvalid(await probeAs(DEV_A1, s.token), "ended");
    expect((await session(s.id)).end_reason).toBe("cashier_suspended");
  });

  it("an admission past expires_at but not yet lazily ended ends it (F-7 #15)", async () => {
    if (skipped()) return;
    const s = await live();
    await h().admin.query(`UPDATE cashier_admissions
          SET created_at = now() - interval '1 hour', renewed_at = now() - interval '1 hour',
              expires_at = now() - interval '1 second'
        WHERE id = $1`, [s.admissionId]);
    expectInvalid(await probeAs(DEV_A1, s.token), "ended");
    expect((await session(s.id)).end_reason).toBe("admission_ended");
  });

  it("a session past its own TTL answers expired, and one re-mint succeeds (F-7 #17)", async () => {
    if (skipped()) return;
    const s = await live();
    await h().admin.query(
      `UPDATE ai_operator_sessions
          SET created_at = created_at - interval '400 seconds', expires_at = expires_at - interval '400 seconds'
        WHERE id = $1`,
      [s.id],
    );
    expectInvalid(await probeAs(DEV_A1, s.token), "expired");
    expect((await session(s.id)).end_reason).toBe("expired");
    expectInvalid(await probeAs(DEV_A1, s.token), "expired");
    const again = minted(await mintAs(DEV_A1, mintBody(s.admissionId)));
    expect((await probeAs(DEV_A1, again.ai_session_token)).status).toBe(200);
  });

  it("a mint racing a revoke never yields a valid session after the revoke commits (F-7 #19)", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const revoker = await h().admin.connect();
    try {
      await revoker.query("BEGIN");
      await revoker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [userAuthorizationLockKey(TENANT_A, CASHIER.id)]);
      await revoker.query("UPDATE cashier_admissions SET ended_at = now(), end_reason = 'authorization_revoked' WHERE id = $1", [admissionId]);
      const pending = mintAs(DEV_A1, mintBody(admissionId)).then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await revoker.query("COMMIT");
      const res = await pending;
      expectRefused(res);
      expect((res.body as { error: Record<string, unknown> }).error["admission_ended"]).toBe("authorization_revoked");
    } finally {
      revoker.release();
    }
    expect(await sessionCount()).toBe(0);
  });

  it("no raw token reaches the audit trail or the table (F-7 #29)", async () => {
    if (skipped()) return;
    const s = await live();
    await endAs(DEV_A1, s.admissionId);
    await probeAs(DEV_A1, s.token);
    const audits = await h().admin.query<{ blob: string }>("SELECT row_to_json(a)::text AS blob FROM audit_events a");
    expect(audits.rows.length).toBeGreaterThan(0);
    for (const row of audits.rows) expect(row.blob).not.toContain(s.token);
    const rows = await h().admin.query<{ blob: string }>("SELECT row_to_json(s)::text AS blob FROM ai_operator_sessions s");
    for (const row of rows.rows) expect(row.blob).not.toContain(s.token);
  });
});

// ===========================================================================
// End
// ===========================================================================
describe("end", () => {
  it("ends this device's session (client_end), idempotently; the admission stays live", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = minted(await mintAs(DEV_A1, mintBody(admissionId)));
    for (let i = 0; i < 2; i += 1) {
      const res = await http().post(endPath(body.ai_session_id)).set("authorization", `Bearer ${DEV_A1.token}`);
      expect(res.status).toBe(200);
      expectSchema("PosCashierAiSessionEnded", res.body);
      expect(res.body).toEqual({ kind: "ended" });
    }
    expect((await session(body.ai_session_id)).end_reason).toBe("client_end");
    expectInvalid(await probeAs(DEV_A1, body.ai_session_token), "ended");
    const admission = await h().admin.query<{ ended_at: Date | null }>("SELECT ended_at FROM cashier_admissions WHERE id = $1", [admissionId]);
    expect(admission.rows[0]!.ended_at).toBeNull();
  });

  it("another device, another tenant or an unknown id: the same 200, nothing changes", async () => {
    if (skipped()) return;
    const admissionId = await admit(DEV_A1, CASHIER.id);
    const body = minted(await mintAs(DEV_A1, mintBody(admissionId)));
    for (const d of [DEV_A1_SECOND, DEV_B1]) {
      const res = await http().post(endPath(body.ai_session_id)).set("authorization", `Bearer ${d.token}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ kind: "ended" });
    }
    const unknown = await http().post(endPath(randomUUID())).set("authorization", `Bearer ${DEV_A1.token}`);
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual({ kind: "ended" });
    expect((await session(body.ai_session_id)).ended_at).toBeNull();
  });

  it("401 before 400; a malformed id is a 400", async () => {
    if (skipped()) return;
    const unauth = await http().post(endPath("not-a-uuid"));
    expect(unauth.status).toBe(401);
    expectSchema("Error", unauth.body);
    const malformed = await http().post(endPath("not-a-uuid")).set("authorization", `Bearer ${DEV_A1.token}`);
    expect(malformed.status).toBe(400);
    expectSchema("Error", malformed.body);
  });
});
