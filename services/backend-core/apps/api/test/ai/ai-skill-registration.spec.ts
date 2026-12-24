/**
 * RT-1821 (owner direction 2026-12-14, "one engine, many skills", preconditions P1 and P5) — every
 * AI skill registered with the Gateway is held to one pinned capability table.
 *
 * Today the Gateway authorizes tenant, user and store, not role: the role gate of a skill lives only
 * in its route decorators. Until the Gateway checks roles itself, this test is the wall:
 *
 *   - every `*.module.ts` under src/ai that registers features through `AiModule.withOverrides` is
 *     discovered (a new skill cannot be added without appearing here);
 *   - P5: a feature id is unique across ALL Gateway instances (the Gateway's own duplicate check
 *     only sees one instance's list);
 *   - P1: every explain handler of a skill's controllers carries the human-session, tenant and role
 *     guards, a role list exactly equal to the pinned one for that skill, never `store_staff`, and
 *     the 404 denial (existence is not leaked).
 *
 * A change to who may call a skill must change the pinned table, in review. No runtime change.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod, type DynamicModule, type Provider, type Type } from "@nestjs/common";

import { RolesGuard, SessionOnlyAdminGuard } from "../../src/auth";
import { ROLES_METADATA_KEY } from "../../src/auth/roles.decorator";
import { TenantContextGuard } from "../../src/context";
import { AiModule } from "../../src/ai/ai.module";
import { AI_FEATURES } from "../../src/ai/ai.tokens";
import { RATED_ASKS } from "../../src/ai/answer-feedback/answer-feedback.request";
import type { AiFeatureDefinition } from "../../src/ai/gateway/ai-feature";
import { NoPlatformAdminGuard } from "../../src/ai/manager-sales/msx.scope";

/** Who may call each skill. Changing a row is a reviewed authorization change. */
const PINNED: Readonly<Record<string, { readonly path: string; readonly roles: readonly string[] }>> = {
  "ai.manager_sales.ask_explain": { path: "api/v1/ai/manager-sales/explain", roles: ["owner", "tenant_admin", "store_manager"] },
  "ai.manager_ops.ask_explain": { path: "api/v1/ai/manager-ops/explain", roles: ["owner", "tenant_admin"] },
  "ai.manager_catalog.ask_explain": { path: "api/v1/ai/manager-catalog/explain", roles: ["owner", "tenant_admin", "store_manager"] },
  "ai.manager_shift.ask_explain": { path: "api/v1/ai/manager-shift/explain", roles: ["owner", "tenant_admin", "store_manager"] },
  "ai.manager_stock.ask_explain": { path: "api/v1/ai/manager-stock/explain", roles: ["owner", "tenant_admin", "store_manager"] },
};

const AI_SRC = join(__dirname, "..", "..", "src", "ai");

function moduleFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return moduleFiles(full);
    return entry.endsWith(".module.ts") ? [full] : [];
  });
}

interface Skill {
  readonly module: string;
  readonly features: readonly AiFeatureDefinition[];
  readonly controllers: readonly Type[];
}

const isDynamicAi = (entry: unknown): entry is DynamicModule =>
  typeof entry === "object" && entry !== null && (entry as DynamicModule).module === AiModule;

function featuresOf(dynamic: DynamicModule): AiFeatureDefinition[] {
  const providers = (dynamic.providers ?? []) as Provider[];
  return providers.flatMap((provider) => {
    if (typeof provider !== "object" || provider === null || !("provide" in provider) || provider.provide !== AI_FEATURES) return [];
    return "useValue" in provider ? (provider.useValue as AiFeatureDefinition[]) : [];
  });
}

function discoverSkills(): Skill[] {
  return moduleFiles(AI_SRC).flatMap((file) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const exported = require(file) as Record<string, unknown>;
    return Object.entries(exported).flatMap(([name, value]) => {
      if (typeof value !== "function") return [];
      const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, value) ?? []) as unknown[];
      const features = imports.filter(isDynamicAi).flatMap(featuresOf);
      if (features.length === 0) return [];
      const controllers = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, value) ?? []) as Type[];
      return [{ module: name, features, controllers }];
    });
  });
}

interface Handler {
  readonly controller: Type;
  readonly method: string;
  readonly path: string;
  readonly fn: object;
}

function postHandlers(controller: Type): Handler[] {
  const proto = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto).flatMap((method) => {
    const fn = proto[method];
    if (method === "constructor" || typeof fn !== "function") return [];
    if (Reflect.getMetadata(METHOD_METADATA, fn) !== RequestMethod.POST) return [];
    return [{ controller, method, path: Reflect.getMetadata(PATH_METADATA, fn) as string, fn }];
  });
}

const skills = discoverSkills();

describe("RT-1821 AI skill registration — one engine, many skills (P1, P5)", () => {
  it("discovers every skill module, and each registers exactly the pinned features", () => {
    expect(skills.map((s) => s.module).sort()).toEqual(["ManagerCatalogModule", "ManagerOpsModule", "ManagerSalesModule", "ManagerShiftModule", "ManagerStockModule"]);
    const ids = skills.flatMap((s) => s.features.map((f) => f.featureId));
    expect([...ids].sort()).toEqual(Object.keys(PINNED).sort());
  });

  it("P5: a feature id is unique across all Gateway instances", () => {
    const ids = skills.flatMap((s) => s.features.map((f) => f.featureId));
    expect(new Set(ids).size).toBe(ids.length);
  });

  describe.each(skills.map((s) => [s.module, s] as const))("P1: %s", (_name, skill) => {
    const handlers = skill.controllers.flatMap(postHandlers);
    const pinned = skill.features.map((f) => PINNED[f.featureId]);

    it("has exactly one explain POST per feature, on the pinned path", () => {
      expect(handlers.map((h) => h.path).sort()).toEqual(pinned.map((p) => p?.path).sort());
    });

    it.each(handlers.map((h) => [h.path, h] as const))("%s: session, tenant and role guards; the pinned roles; never store_staff; 404 denial", (path, handler) => {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler.controller)).toEqual([SessionOnlyAdminGuard, TenantContextGuard]);
      expect(Reflect.getMetadata(GUARDS_METADATA, handler.fn)).toEqual([RolesGuard, NoPlatformAdminGuard]);
      const roles = Reflect.getMetadata(ROLES_METADATA_KEY, handler.fn) as { any: string[]; platformAdminOnly: boolean; denyAs: number; tenantFrom: string };
      const expected = pinned.find((p) => p?.path === path);
      expect(roles.any).toEqual(expected?.roles);
      expect(roles.any).not.toContain("store_staff");
      expect(roles).toMatchObject({ platformAdminOnly: false, denyAs: 404, tenantFrom: "context" });
    });
  });

  it("RTV-85: an answer is rated by exactly the roles that may ask for it", () => {
    const rolesOf = (asks: Readonly<Record<string, { readonly roles: readonly string[] }>>) => Object.fromEntries(Object.entries(asks).map(([id, { roles }]) => [id, [...roles]]));
    expect(rolesOf(RATED_ASKS)).toEqual(rolesOf(PINNED));
  });

  it("the scanner reads real metadata: the role key is defined and a non-skill module is not a skill", () => {
    expect(ROLES_METADATA_KEY).toBe("dp2:roles");
    expect(skills.some((s) => s.module === "CashierAiSessionsModule")).toBe(false);
    expect(skills.every((s) => s.controllers.length > 0)).toBe(true);
  });
});
