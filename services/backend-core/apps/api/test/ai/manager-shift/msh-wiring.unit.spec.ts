/**
 * RT-1696 — the real AppModule graph (DB-less): the Manager Shift route is mounted behind the human
 * session guard, its feature is registered with ITS OWN AI Gateway instance (`AiModule.withOverrides`),
 * its evidence builder is the Manager Shift one, and the safe defaults are kept (kill switch OFF, EMPTY
 * route allowlist, disabled provider). Manager Sales, Ops and Catalog keep their own registrations.
 */
import "reflect-metadata";

import request from "supertest";

import { ManagerShiftController } from "../../../src/ai/manager-shift/manager-shift.controller";
import { MSH_FEATURE_ID } from "../../../src/ai/manager-shift/msh.constants";
import { ManagerShiftEvidenceBuilder } from "../../../src/ai/manager-shift/msh.evidence";
import { managerShiftFeature } from "../../../src/ai/manager-shift/msh.feature";
import { ManagerShiftModule } from "../../../src/ai/manager-shift/manager-shift.module";
import { DisabledModelProvider } from "../../../src/ai/adapters/disabled/disabled-model-provider";
import type { AiGateway } from "../../../src/ai/gateway/ai-gateway.service";
import { bootDbLessApp, type DbLessApp } from "../../_helpers/db-less-app";
import { SAME_ORIGIN } from "../../_helpers/same-origin";
import { ownerCtx } from "../manager-sales/__support__/msx-fixtures";

describe("Manager Shift wiring in the real app", () => {
  let booted: DbLessApp;
  const saved = process.env["AI_GATEWAY_ENABLED"];
  const restore = (): void => {
    if (saved === undefined) delete process.env["AI_GATEWAY_ENABLED"];
    else process.env["AI_GATEWAY_ENABLED"] = saved;
  };

  beforeAll(async () => {
    booted = await bootDbLessApp("msh-wiring");
  });

  afterAll(async () => {
    await booted.close();
    restore();
  });

  afterEach(restore);

  /** The Gateway the Manager Shift route itself was built with (its own AiModule instance). */
  const routeGateway = (): AiGateway => (booted.app.select(ManagerShiftModule).get(ManagerShiftController, { strict: true }) as unknown as { gateway: AiGateway }).gateway;

  it("registers the feature and the Manager Shift evidence builder in its own Gateway, with the safe defaults", () => {
    const deps = (routeGateway() as unknown as { deps: Record<string, unknown> }).deps;
    expect(deps["features"]).toEqual([managerShiftFeature]);
    expect(deps["evidence"]).toBeInstanceOf(ManagerShiftEvidenceBuilder);
    expect(deps["routes"]).toEqual([]);
    const providers = deps["providers"] as unknown[];
    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(DisabledModelProvider);
  });

  it("the route's Gateway is off by default: feature_disabled_system", async () => {
    delete process.env["AI_GATEWAY_ENABLED"];
    const result = await routeGateway().run(MSH_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rt1696-wiring-key-0001", params: {} });
    expect(result).toEqual({ kind: "fallback", reason: "feature_disabled_system", providerRequested: false });
  });

  it("enabled, with no entitlement store, the registered feature fails closed: entitlement_unavailable (never unknown_feature)", async () => {
    process.env["AI_GATEWAY_ENABLED"] = "true";
    const result = await routeGateway().run(MSH_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rt1696-wiring-key-0002", params: {} });
    expect(result).toMatchObject({ kind: "fallback", reason: "entitlement_unavailable", providerRequested: false });
  });

  it("mounts the POST route behind the session guard: no credential is 401 (and nothing is read)", async () => {
    const res = await request(booted.app.getHttpServer())
      .post("/api/v1/ai/manager-shift/explain")
      .set(SAME_ORIGIN)
      .set("Idempotency-Key", "rt1696-wiring-key-0003")
      .send({ templateId: "T-S5", storeIds: [], locale: "en" });
    expect(res.status).toBe(401);
  });
});
