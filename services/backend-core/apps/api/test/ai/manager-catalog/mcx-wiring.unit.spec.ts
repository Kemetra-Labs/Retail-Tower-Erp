/**
 * RT-1689 — the real AppModule graph (DB-less): the Manager Catalog route is mounted behind the human
 * session guard, its feature is registered with ITS OWN AI Gateway instance (`AiModule.withOverrides`),
 * its evidence builder is the Manager Catalog one, and the safe defaults are kept (kill switch OFF, EMPTY
 * route allowlist, disabled provider). Manager Sales and Manager Ops keep their own registrations.
 */
import "reflect-metadata";

import request from "supertest";

import { ManagerCatalogController } from "../../../src/ai/manager-catalog/manager-catalog.controller";
import { MCX_FEATURE_ID } from "../../../src/ai/manager-catalog/mcx.constants";
import { ManagerCatalogEvidenceBuilder } from "../../../src/ai/manager-catalog/mcx.evidence";
import { managerCatalogFeature } from "../../../src/ai/manager-catalog/mcx.feature";
import { ManagerCatalogModule } from "../../../src/ai/manager-catalog/manager-catalog.module";
import { DisabledModelProvider } from "../../../src/ai/adapters/disabled/disabled-model-provider";
import type { AiGateway } from "../../../src/ai/gateway/ai-gateway.service";
import { bootDbLessApp, type DbLessApp } from "../../_helpers/db-less-app";
import { SAME_ORIGIN } from "../../_helpers/same-origin";
import { ownerCtx } from "../manager-sales/__support__/msx-fixtures";

describe("Manager Catalog wiring in the real app", () => {
  let booted: DbLessApp;
  const saved = process.env["AI_GATEWAY_ENABLED"];
  const restore = (): void => {
    if (saved === undefined) delete process.env["AI_GATEWAY_ENABLED"];
    else process.env["AI_GATEWAY_ENABLED"] = saved;
  };

  beforeAll(async () => {
    booted = await bootDbLessApp("mcx-wiring");
  });

  afterAll(async () => {
    await booted.close();
    restore();
  });

  afterEach(restore);

  /** The Gateway the Manager Catalog route itself was built with (its own AiModule instance). */
  const routeGateway = (): AiGateway => (booted.app.select(ManagerCatalogModule).get(ManagerCatalogController, { strict: true }) as unknown as { gateway: AiGateway }).gateway;

  it("registers the feature and the Manager Catalog evidence builder in its own Gateway, with the safe defaults", () => {
    const deps = (routeGateway() as unknown as { deps: Record<string, unknown> }).deps;
    expect(deps["features"]).toEqual([managerCatalogFeature]);
    expect(deps["evidence"]).toBeInstanceOf(ManagerCatalogEvidenceBuilder);
    expect(deps["routes"]).toEqual([]);
    const providers = deps["providers"] as unknown[];
    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(DisabledModelProvider);
  });

  it("the route's Gateway is off by default: feature_disabled_system", async () => {
    delete process.env["AI_GATEWAY_ENABLED"];
    const result = await routeGateway().run(MCX_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rt1689-wiring-key-0001", params: {} });
    expect(result).toEqual({ kind: "fallback", reason: "feature_disabled_system", providerRequested: false });
  });

  it("enabled, with no entitlement store, the registered feature fails closed: entitlement_unavailable (never unknown_feature)", async () => {
    process.env["AI_GATEWAY_ENABLED"] = "true";
    const result = await routeGateway().run(MCX_FEATURE_ID, { ctx: ownerCtx(), storeIds: [], correlationId: "c", idempotencyKey: "rt1689-wiring-key-0002", params: {} });
    expect(result).toMatchObject({ kind: "fallback", reason: "entitlement_unavailable", providerRequested: false });
  });

  it("mounts the POST route behind the session guard: no credential is 401 (and nothing is read)", async () => {
    const res = await request(booted.app.getHttpServer())
      .post("/api/v1/ai/manager-catalog/explain")
      .set(SAME_ORIGIN)
      .set("Idempotency-Key", "rt1689-wiring-key-0003")
      .send({ templateId: "C-03", storeIds: [], locale: "en" });
    expect(res.status).toBe(401);
  });
});
