/**
 * RTV-62: the `ai-plan` command against real Postgres (every migration, so the real `ai_preview@3` catalogue;
 * the NOBYPASSRLS `app_test` role with only the RT-664 grants), through the real entitlement service, checker,
 * tenant view and AI gateway.
 *
 *   - default deny: before a grant every Ask is refused;
 *   - a grant opens exactly the five Asks, for that shop only, and writes one audit row;
 *   - every Ask closes by itself at the end date, and at once on a revoke: the check, the reservation, the
 *     Console's availability read and the gateway all refuse, and the gateway reads no shop data;
 *   - a revoke also stops a grant scheduled for later;
 *   - an owner opt-out survives a new grant;
 *   - only a platform admin can use the command.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { platformEntitlementGrants } from "../../src/ai-entitlements";
import { AiEntitlementsService } from "../../src/ai-entitlements/ai-entitlements.service";
import { AiEntitlementChecker } from "../../src/ai-entitlements/entitlement-checker";
import { NotPlatformAdminError } from "../../src/ai-entitlements/entitlement-grants";
import { AiGatewayEntitlementPort } from "../../src/ai-entitlements/gateway-entitlement.port";
import { FailClosedAiBudget } from "../../src/ai/gateway/ai-gateway.defaults";
import { AiGateway } from "../../src/ai/gateway/ai-gateway.service";
import { managerCatalogFeature } from "../../src/ai/manager-catalog/mcx.feature";
import { managerOpsFeature } from "../../src/ai/manager-ops/mox.feature";
import { managerSalesFeature } from "../../src/ai/manager-sales/msx.feature";
import { managerShiftFeature } from "../../src/ai/manager-shift/msh.feature";
import { managerStockFeature } from "../../src/ai/manager-stock/mst.feature";
import { connectFromEnv } from "../../src/cli/ai-plan";
import { AI_PLAN, EXIT, runAiPlanCli } from "../../src/cli/ai-plan/cli";
import { MembershipRepository } from "../../src/context/membership.repository";
import { ctxFor, key, newTenant, PLATFORM_ADMIN, startAiDb, stopAiDb, type AiTenant } from "../ai-entitlements/__support__/ai-fixture";
import { APP_ROLE_NAME, APP_ROLE_PASSWORD, type PgTestEnv } from "../_helpers/postgres-container";

const FEATURES = [managerSalesFeature, managerShiftFeature, managerCatalogFeature, managerOpsFeature, managerStockFeature];
const ASKS = FEATURES.map((f) => f.featureId);
const RUNTIME = { isEnabled: () => true, isProduction: () => false };

let env: PgTestEnv | null = null;
let checker: AiEntitlementChecker;
let view: AiEntitlementsService;
let gateway: AiGateway;
const evidence = { build: jest.fn(() => Promise.reject(new Error("no Ask may read shop data here"))) };

beforeAll(async () => {
  env = await startAiDb("RTV-62 ai-plan");
  if (env === null) return;
  checker = new AiEntitlementChecker(env.app, { reservationTtlSeconds: 900 });
  view = new AiEntitlementsService(env.app, RUNTIME, new MembershipRepository(env.app));
  gateway = new AiGateway({
    features: FEATURES,
    entitlement: new AiGatewayEntitlementPort(checker),
    budget: new FailClosedAiBudget(),
    evidence: evidence as never,
    routes: [],
    providers: [],
    runtime: RUNTIME,
    metrics: { recordRun: () => undefined, recordProviderCall: () => undefined },
  });
}, 240_000);

afterAll(async () => {
  await stopAiDb(env);
}, 60_000);

const skip = (): boolean => env === null;
const inFuture = (ms: number): string => new Date(Date.now() + ms).toISOString();
const DAY = 86_400_000;

async function cli(t: AiTenant, command: string, rest: string[] = [], actor = PLATFORM_ADMIN): Promise<{ code: number; body: Record<string, unknown> }> {
  const lines: string[] = [];
  const code = await runAiPlanCli([command, "--tenant", t.tenantId, "--actor", actor, ...rest], {
    out: (l) => lines.push(l),
    now: () => new Date(),
    connect: connectFromEnv({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }),
  });
  return { code, body: JSON.parse(lines[0]!) as Record<string, unknown> };
}
const grant = (t: AiTenant, until: string) => cli(t, "grant", ["--until", until, "--reason", "rtv62 pilot"]);
const revoke = (t: AiTenant) => cli(t, "revoke", ["--reason", "rtv62 pilot over"]);

/** What each Ask gets, by feature id: "open", or the one reason all of its gates agree on. */
async function gates(t: AiTenant): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const features = (await view.read(t.tenantId, "full")).features as ReadonlyArray<{ featureId: string; availability: string }>;
  for (const featureId of ASKS) {
    const evaluated = await checker.evaluate(ctxFor(t), featureId, []);
    const reserved = (await checker.check(ctxFor(t), { featureId, targetStores: [], unitsEstimate: 1, idempotencyKey: key() })).decision;
    const shown = features.find((f) => f.featureId === featureId)?.availability;
    if (evaluated.allowed) {
      expect([reserved.decision, shown]).toEqual(["allow", "available"]);
      out[featureId] = "open";
      continue;
    }
    const run = await gateway.run(featureId, { ctx: ctxFor(t), storeIds: [], correlationId: "rtv62", idempotencyKey: key(), params: {} });
    expect(run).toMatchObject({ kind: "fallback", reason: evaluated.reason });
    expect([reserved.decision, shown]).toEqual(["deny", "unavailable"]);
    out[featureId] = evaluated.reason;
  }
  return out;
}
const all = (state: string) => Object.fromEntries(ASKS.map((id) => [id, state]));

it("the plan holds exactly the five Asks, and no shop has it without a grant", async () => {
  if (skip()) return;
  const r = await env!.admin.query<{ feature_id: string }>(
    `SELECT feature_id FROM ai_plan_catalog_features WHERE plan_code = $1 AND catalog_version = $2`,
    [AI_PLAN.planCode, AI_PLAN.catalogVersion],
  );
  expect(r.rows.map((x) => x.feature_id).sort()).toEqual([...ASKS].sort());
  const t = await newTenant(env!.admin);
  expect(await gates(t)).toEqual(all("not_entitled"));
  expect((await cli(t, "show")).body).toMatchObject({ inForce: false, state: "none" });
});

it("a grant opens the five Asks for that shop only, a revoke closes them at once, and each writes one audit row", async () => {
  if (skip()) return;
  const [t, other] = [await newTenant(env!.admin), await newTenant(env!.admin)];
  const until = inFuture(14 * DAY);
  expect(await grant(t, until)).toMatchObject({ code: EXIT.ok, body: { outcome: "granted", entitlementVersion: 1, effectiveUntil: until } });
  expect(await gates(t)).toEqual(all("open"));
  expect(await gates(other)).toEqual(all("not_entitled"));
  expect((await grant(t, until)).body).toMatchObject({ outcome: "already_in_force" });

  evidence.build.mockClear();
  expect((await revoke(t)).body).toMatchObject({ outcome: "revoked", entitlementVersion: 2 });
  expect(await gates(t)).toEqual(all("not_entitled"));
  expect(evidence.build).not.toHaveBeenCalled();
  expect((await revoke(t)).body).toMatchObject({ outcome: "already_off" });

  const audit = await env!.admin.query(
    `SELECT actor_user_id, metadata->>'state' AS state, metadata->>'reason' AS reason FROM audit_events
      WHERE tenant_id = $1 AND action = 'ai_entitlement.revision_published' ORDER BY (metadata->>'entitlement_version')::int`,
    [t.tenantId],
  );
  expect(audit.rows).toEqual([
    { actor_user_id: PLATFORM_ADMIN, state: "trial", reason: "rtv62 pilot" },
    { actor_user_id: PLATFORM_ADMIN, state: "none", reason: "rtv62 pilot over" },
  ]);
});

it("every Ask closes by itself at the end date", async () => {
  if (skip()) return;
  const t = await newTenant(env!.admin);
  const until = inFuture(8_000);
  await grant(t, until);
  expect(await gates(t)).toEqual(all("open"));
  await new Promise((r) => setTimeout(r, Date.parse(until) - Date.now() + 250));
  evidence.build.mockClear();
  expect(await gates(t)).toEqual(all("trial_expired"));
  expect(evidence.build).not.toHaveBeenCalled();
  expect((await cli(t, "show")).body).toMatchObject({ inForce: false, state: "trial" });
});

it("refuses to replace a plan that has overrides, so an Ask disabled for the shop is not turned back on", async () => {
  if (skip()) return;
  const t = await newTenant(env!.admin);
  const featureId = managerOpsFeature.featureId;
  await platformEntitlementGrants(env!.app).publishRevision({ actorUserId: PLATFORM_ADMIN, requestId: null }, t.tenantId, {
    expectedVersion: 0,
    state: "trial",
    ...AI_PLAN,
    effectiveUntil: inFuture(DAY),
    overrides: [{ featureId, action: "disable", reason: "not for this shop" }],
    reason: "rtv62 override",
  });
  expect(await grant(t, inFuture(2 * DAY))).toMatchObject({ code: EXIT.refused, body: { reason: "has_overrides" } });
  expect(await gates(t)).toEqual({ ...all("open"), [featureId]: "not_entitled" });
});

it("a revoke also stops a grant that was scheduled for later", async () => {
  if (skip()) return;
  const t = await newTenant(env!.admin);
  const start = Date.now() + 6_000;
  await platformEntitlementGrants(env!.app).publishRevision({ actorUserId: PLATFORM_ADMIN, requestId: null }, t.tenantId, {
    expectedVersion: 0,
    state: "trial",
    ...AI_PLAN,
    effectiveFrom: new Date(start).toISOString(),
    effectiveUntil: inFuture(DAY),
    reason: "rtv62 scheduled",
  });
  expect((await cli(t, "show")).body).toMatchObject({ inForce: false, scheduledChange: true });
  expect(await grant(t, inFuture(DAY))).toMatchObject({ code: EXIT.refused, body: { reason: "scheduled_change" } });
  expect((await revoke(t)).body).toMatchObject({ outcome: "revoked" });
  await new Promise((r) => setTimeout(r, start - Date.now() + 250));
  expect(await gates(t)).toEqual(all("not_entitled"));
});

it("an Ask the owner switched off stays off after a new grant", async () => {
  if (skip()) return;
  const t = await newTenant(env!.admin);
  await grant(t, inFuture(DAY));
  const featureId = managerSalesFeature.featureId;
  await view.optOut({ tenantId: t.tenantId, actorUserId: t.ownerId, requestId: null, featureId, expectedOptOutVersion: 0, optedOut: true, reason: "not now" });
  await revoke(t);
  await grant(t, inFuture(2 * DAY));
  expect(await gates(t)).toEqual({ ...all("open"), [featureId]: "feature_disabled_tenant" });
});

it("refuses a shop owner, an unknown shop and a suspended shop, and writes nothing", async () => {
  if (skip()) return;
  const [t, suspended] = [await newTenant(env!.admin), await newTenant(env!.admin, "suspended")];
  const args = ["--until", inFuture(DAY), "--reason", "self"];
  await expect(cli(t, "grant", args, t.ownerId)).rejects.toBeInstanceOf(NotPlatformAdminError);
  await expect(cli(t, "show", [], t.ownerId)).rejects.toBeInstanceOf(NotPlatformAdminError);
  expect((await cli({ ...t, tenantId: randomUUID() }, "grant", args)).body).toMatchObject({ reason: "unknown_tenant" });
  expect((await cli(suspended, "grant", args)).body).toMatchObject({ reason: "tenant_not_active" });
  const n = await env!.admin.query(`SELECT 1 FROM tenant_ai_entitlements WHERE tenant_id = ANY($1::uuid[])`, [[t.tenantId, suspended.tenantId]]);
  expect(n.rowCount).toBe(0);
});
