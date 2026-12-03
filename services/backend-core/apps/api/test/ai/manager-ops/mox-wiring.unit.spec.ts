/**
 * RT-1667 — the real AppModule graph (DB-less): the Manager Ops route is mounted behind the human
 * session guard, its feature is registered with ITS OWN AI Gateway instance (`AiModule.withOverrides`),
 * its evidence builder is the Manager Ops one, and the safe defaults are kept (kill switch OFF, EMPTY
 * route allowlist, disabled provider). Manager Sales keeps its own registration unchanged.
 */
import "reflect-metadata";

import request from "supertest";

import { ManagerOpsController } from "../../../src/ai/manager-ops/manager-ops.controller";
import { MOX_FEATURE_ID } from "../../../src/ai/manager-ops/mox.constants";
import { ManagerOpsEvidenceBuilder } from "../../../src/ai/manager-ops/mox.evidence";
import { managerOpsFeature } from "../../../src/ai/manager-ops/mox.feature";
import { ManagerOpsModule } from "../../../src/ai/manager-ops/manager-ops.module";
import { DisabledModelProvider } from "../../../src/ai/adapters/disabled/disabled-model-provider";
import type { AiGateway } from "../../../src/ai/gateway/ai-gateway.service";
import { bootDbLessApp, type DbLessApp } from "../../_helpers/db-less-app";
import { SAME_ORIGIN } from "../../_helpers/same-origin";
import { ownerCtx } from "../manager-sales/__support__/msx-fixtures";

describe("Manager Ops wiring in the real app", () => {
  let booted: DbLessApp;
  const saved = process.env["AI_GATEWAY_ENABLED"];
  const restore = (): void => {
    if (saved === undefined) delete process.env["AI_GATEWAY_ENABLED"];
    else process.env["AI_GATEWAY_ENABLED"] = saved;
  };

  beforeAll(async () => {
    booted = await bootDbLessApp("mox-wiring");
  });

  afterAll(async () => {
    await booted.close();
    restore();
  });

  afterEach(restore);

  /** The Gateway the Manager Ops route itself was built with (its own AiModule instance). */
  const routeGateway = (): AiGateway => (booted.app.select(ManagerOpsModule).get(ManagerOpsController, { strict: true }) as unknown as { gateway: AiGateway }).gateway;

  it("registers the feature and the Manager Ops evidence builder in its own Gateway, with the safe defaults", () => {
    const deps = (routeGateway() as unknown as { deps: Record<string, unknown> }).deps;
    expect(deps["features"]).toEqual([managerOpsFeature]);
    expect(deps["evidence"]).toBeInstanceOf(ManagerOpsEvidenceBuilder);
    expect(deps["routes"]).toEqual([]);
    const providers = deps["providers"] as unknown[];
    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(DisabledModelProvider);
  });

  it("the route's Gateway is off by default: feature_disabled_system", async () => {
    delete process.env["AI_GATEWAY_ENABLED"];
    const result = await routeGateway().run(MOX_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rt1667-wiring-key-0001", params: {} });
    expect(result).toEqual({ kind: "fallback", reason: "feature_disabled_system", providerRequested: false });
  });

  it("enabled, with no entitlement store, the registered feature fails closed: entitlement_unavailable (never unknown_feature)", async () => {
    process.env["AI_GATEWAY_ENABLED"] = "true";
    const result = await routeGateway().run(MOX_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rt1667-wiring-key-0002", params: {} });
    expect(result).toMatchObject({ kind: "fallback", reason: "entitlement_unavailable", providerRequested: false });
  });

  it("mounts the POST route behind the session guard: no credential is 401 (and nothing is read)", async () => {
    const res = await request(booted.app.getHttpServer())
      .post("/api/v1/ai/manager-ops/explain")
      .set(SAME_ORIGIN)
      .set("Idempotency-Key", "rt1667-wiring-key-0003")
      .send({ templateId: "OPS-01", storeId: null, period: "current", locale: "en" });
    expect(res.status).toBe(401);
  });
});
