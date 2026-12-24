/**
 * RTV-64 — the real AppModule graph (DB-less): the Manager Stock route is mounted behind the human
 * session guard, its feature is registered with ITS OWN AI Gateway instance (`AiModule.withOverrides`),
 * its evidence builder is the Manager Stock one, and the safe defaults are kept (kill switch OFF, EMPTY
 * route allowlist, disabled provider). The other skills keep their own registrations.
 */
import "reflect-metadata";

import request from "supertest";

import { ManagerStockController } from "../../../src/ai/manager-stock/manager-stock.controller";
import { MST_FEATURE_ID } from "../../../src/ai/manager-stock/mst.constants";
import { ManagerStockEvidenceBuilder } from "../../../src/ai/manager-stock/mst.evidence";
import { managerStockFeature } from "../../../src/ai/manager-stock/mst.feature";
import { ManagerStockModule } from "../../../src/ai/manager-stock/manager-stock.module";
import { DisabledModelProvider } from "../../../src/ai/adapters/disabled/disabled-model-provider";
import type { AiGateway } from "../../../src/ai/gateway/ai-gateway.service";
import { bootDbLessApp, type DbLessApp } from "../../_helpers/db-less-app";
import { SAME_ORIGIN } from "../../_helpers/same-origin";
import { ownerCtx } from "../manager-sales/__support__/msx-fixtures";

describe("Manager Stock wiring in the real app", () => {
  let booted: DbLessApp;
  const saved = process.env["AI_GATEWAY_ENABLED"];
  const restore = (): void => {
    if (saved === undefined) delete process.env["AI_GATEWAY_ENABLED"];
    else process.env["AI_GATEWAY_ENABLED"] = saved;
  };

  beforeAll(async () => {
    booted = await bootDbLessApp("mst-wiring");
  });

  afterAll(async () => {
    await booted.close();
    restore();
  });

  afterEach(restore);

  /** The Gateway the Manager Stock route itself was built with (its own AiModule instance). */
  const routeGateway = (): AiGateway => (booted.app.select(ManagerStockModule).get(ManagerStockController, { strict: true }) as unknown as { gateway: AiGateway }).gateway;

  it("registers the feature and the Manager Stock evidence builder in its own Gateway, with the safe defaults", () => {
    const deps = (routeGateway() as unknown as { deps: Record<string, unknown> }).deps;
    expect(deps["features"]).toEqual([managerStockFeature]);
    expect(deps["evidence"]).toBeInstanceOf(ManagerStockEvidenceBuilder);
    expect(deps["routes"]).toEqual([]);
    const providers = deps["providers"] as unknown[];
    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(DisabledModelProvider);
  });

  it("the route's Gateway is off by default: feature_disabled_system", async () => {
    delete process.env["AI_GATEWAY_ENABLED"];
    const result = await routeGateway().run(MST_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rtv64-wiring-key-0001", params: {} });
    expect(result).toEqual({ kind: "fallback", reason: "feature_disabled_system", providerRequested: false });
  });

  it("enabled, with no entitlement store, the registered feature fails closed: entitlement_unavailable (never unknown_feature)", async () => {
    process.env["AI_GATEWAY_ENABLED"] = "true";
    const result = await routeGateway().run(MST_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rtv64-wiring-key-0002", params: {} });
    expect(result).toMatchObject({ kind: "fallback", reason: "entitlement_unavailable", providerRequested: false });
  });

  it("mounts the POST route behind the session guard: no credential is 401 (and nothing is read)", async () => {
    const res = await request(booted.app.getHttpServer())
      .post("/api/v1/ai/manager-stock/explain")
      .set(SAME_ORIGIN)
      .set("Idempotency-Key", "rtv64-wiring-key-0003")
      .send({ templateId: "ST-02", storeIds: [], locale: "en" });
    expect(res.status).toBe(401);
  });
});
