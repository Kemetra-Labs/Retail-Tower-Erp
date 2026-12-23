/**
 * RTV-20: the offline pricing settings contract, `pricing/pricing-offline-settings.yaml` 1.0.0-draft (spec 043 §7.2,
 * G4-8). `[GATED]`. Structural plus AJV fixtures; no app boot and no HTTP (the runtime is
 * `pricing-offline-settings.http.integration.spec.ts`). What this pins:
 *
 *   1. The four Console operations: served, `cookieAuth` only, their documented statuses, no operationId that
 *      another contract uses.
 *   2. Writes: `Idempotency-Key`, `expectedRevisionId`, and no tenant or Store in a body.
 *   3. The value: whole, inside the till's clamp (the bounds of migration 0163).
 *   4. The reads: a level, its latest change and its token are set or null together. That the token EQUALS the level's
 *      revision id is prose only: JSON Schema cannot compare two values.
 *   5. The stricter-only Store rule from both sides, the cross-field rules, the roles and the refusal codes, in prose.
 */
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import type { ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../src/openapi/loader";

interface Operation {
  readonly operationId: string;
  readonly description: string;
  readonly security: unknown;
  readonly parameters?: readonly { readonly $ref: string }[];
  readonly responses: Readonly<Record<string, unknown>>;
  readonly "x-runtime-status"?: string;
  readonly "x-idempotency"?: string;
}
type Item = Readonly<Record<string, Operation>>;
interface Doc {
  readonly info: { readonly version: string; readonly description: string };
  readonly paths: Readonly<Record<string, Item>>;
  readonly components: { readonly responses: Readonly<Record<string, { readonly description: string }>> };
}

const TENANT = "/api/v1/tenants/{tenant_id}/pricing-offline-settings";
const STORE = "/api/v1/stores/{store_id}/pricing-offline-settings";
const READ_STATUSES = ["200", "400", "401", "404", "429", "500"];
const WRITE_STATUSES = ["201", "400", "401", "403", "404", "409", "422", "425", "429", "500"];
const OPERATIONS = [
  ["consoleGetTenantPricingOfflineSettings", TENANT, "get", READ_STATUSES],
  ["consolePublishTenantPricingOfflineSettings", `${TENANT}/revisions`, "post", WRITE_STATUSES],
  ["consoleGetStorePricingOfflineSettings", STORE, "get", READ_STATUSES],
  ["consolePublishStorePricingOfflineSettingsOverride", `${STORE}/revisions`, "post", WRITE_STATUSES],
] as const;

// The loader reads one directory, so walk the contract folders too.
const ROOT = resolve(__dirname, "../../../../packages/contracts/openapi");
const docs = [ROOT, ...readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => resolve(ROOT, e.name))]
  .filter((dir) => readdirSync(dir).some((name) => name.endsWith(".yaml")))
  .flatMap((dir) => loadOpenApiContracts({ dir }).map((c) => c.document as Doc));
const doc = docs.find((d) => Object.keys(d.paths ?? {}).includes(TENANT))!;
const ajv = addFormats(new Ajv2020({ strict: false, allErrors: true }));
ajv.addSchema(doc, "doc");
const validator = (name: string): ValidateFunction => ajv.getSchema(`doc#/components/schemas/${name}`)!;
const flat = (s: string): string => s.replace(/\s+/g, " ");

const ID = "0190f5a2-3b4c-7d8e-9f01-0000000000a1";
const VALUE = { offlineMode: "allow_cached", maxStalenessSeconds: 86400, warnAfterSeconds: 43200, onlineWindowSeconds: 360, pollIntervalSeconds: 300 };
const CHANGE = { reason: "Slow branch internet", createdByUserId: ID, createdAt: "2026-12-23T09:00:00.000Z" };
const SET = { kind: "set", ...CHANGE };
const CLEAR = { kind: "clear", ...CHANGE };
const SYSTEM = { policySource: "system", policyRevisionId: null, value: VALUE };
const TENANT_LEVEL = { ...SYSTEM, policySource: "tenant", policyRevisionId: ID };
const OVERRIDE = { policySource: "store", policyRevisionId: ID, value: { ...VALUE, offlineMode: "deny_if_stale" } };
const storeRead = (over: Record<string, unknown>): unknown => ({ storeId: ID, effective: SYSTEM, tenantLevel: SYSTEM, latestChange: null, latestRevisionId: null, ...over });
const refusal = (details: unknown, code = "store_overrides_looser_than_tenant"): unknown => ({ error: { code, message: "x", details } });

describe("pricing-offline-settings contract", () => {
  it("is 1.0.0-draft and declares exactly the four operations", () => {
    expect(doc.info.version).toBe("1.0.0-draft");
    const declared = Object.values(doc.paths).flatMap((item) => ["get", "post", "put", "patch", "delete"].flatMap((m) => item[m]?.operationId ?? []));
    expect(declared.sort()).toEqual(OPERATIONS.map(([id]) => id).sort());
  });

  it.each(OPERATIONS)("%s: served, human session only, documented statuses", (id, path, method, statuses) => {
    const op = doc.paths[path]![method]!;
    expect(op.operationId).toBe(id);
    expect(op["x-runtime-status"]).toBeUndefined();
    expect(op.security).toEqual([{ cookieAuth: [] }]);
    expect(Object.keys(op.responses).sort()).toEqual([...statuses]);
    expect(op["x-idempotency"]).toBe(method === "post" ? "required" : undefined);
    expect((op.parameters ?? []).map((p) => p.$ref)).toEqual(method === "post" ? ["#/components/parameters/IdempotencyKey"] : []);
  });

  it("shares no operationId with another contract", () => {
    const others = docs
      .filter((d) => d !== doc)
      .flatMap((d) => Object.values(d.paths ?? {}).flatMap((item) => Object.values(item).map((o) => o?.operationId)));
    for (const [id] of OPERATIONS) expect(others).not.toContain(id);
  });

  it("documents the stricter-only rule, the refusals and the concurrency code", () => {
    const info = flat(doc.info.description);
    expect(info).toContain("**A Store may only be stricter.**");
    expect(info).toContain("a looser override is refused, and so is a tenant value that would leave an active override looser");
    expect(info).toContain("An `online_only` override is also looser when its `onlineWindowSeconds` is above the `maxStalenessSeconds` of a `deny_if_stale` tenant level");
    expect(info).toContain("A Store override is set or cleared by the `owner` only");
    expect(info).toContain("24 hours is a stale mark, not a selling stop");
    expect(flat(doc.paths[`${STORE}/revisions`]!["post"]!.description)).toContain("Role `owner`.");
    const { StoreOverrideUnprocessable, TenantValueUnprocessable, WriteValidationFailure, Conflict } = doc.components.responses;
    expect(TenantValueUnprocessable!.description).toContain("store_overrides_looser_than_tenant");
    expect(flat(WriteValidationFailure!.description)).toContain("`warnAfterSeconds` above `maxStalenessSeconds`");
    expect(flat(WriteValidationFailure!.description)).toContain("`onlineWindowSeconds` below `pollIntervalSeconds` + 60");
    expect(StoreOverrideUnprocessable!.description).toContain("override_looser_than_tenant");
    expect(StoreOverrideUnprocessable!.description).toContain("override_not_active");
    expect(Conflict!.description).toContain("pricing_offline_settings_changed_concurrently");
    expect(info).toContain("it never sends the old change again by itself");
  });

  it.each<[string, Record<string, unknown>, boolean]>([
    ["the system default", {}, true],
    ["the loosest bounds", { maxStalenessSeconds: 259200, warnAfterSeconds: 259200, onlineWindowSeconds: 3660, pollIntervalSeconds: 3600 }, true],
    ["the tightest bounds", { offlineMode: "online_only", maxStalenessSeconds: 1, warnAfterSeconds: 1, onlineWindowSeconds: 120, pollIntervalSeconds: 60 }, true],
    ["an unknown mode", { offlineMode: "block" }, false],
    ["more than 72 h", { maxStalenessSeconds: 259201 }, false],
    ["a warning after 72 h", { warnAfterSeconds: 259201 }, false],
    ["an online window over 72 h", { onlineWindowSeconds: 259201 }, false],
    ["zero staleness", { maxStalenessSeconds: 0 }, false],
    ["a zero warning", { warnAfterSeconds: 0 }, false],
    ["a poll under a minute", { pollIntervalSeconds: 59 }, false],
    ["a poll over an hour", { pollIntervalSeconds: 3601 }, false],
    ["an online window no poll allows", { onlineWindowSeconds: 119 }, false],
    ["a missing field", { warnAfterSeconds: undefined }, false],
    ["an unknown field", { preDeliveryWarnLead: 7200 }, false],
    ["a fraction", { pollIntervalSeconds: 60.5 }, false],
  ])("value: %s", (_name, over, valid) => {
    const value = JSON.parse(JSON.stringify({ ...VALUE, ...over })) as unknown;
    expect(validator("PricingOfflineSettingsValue")(value)).toBe(valid);
  });

  it.each<[string, string, unknown, boolean]>([
    ["tenant publish", "PublishTenantPricingOfflineSettingsRequest", { expectedRevisionId: null, value: VALUE, reason: "x" }, true],
    ["tenant publish without the token", "PublishTenantPricingOfflineSettingsRequest", { value: VALUE, reason: "x" }, false],
    ["tenant publish without a reason", "PublishTenantPricingOfflineSettingsRequest", { expectedRevisionId: ID, value: VALUE, reason: "" }, false],
    ["tenant publish naming a tenant", "PublishTenantPricingOfflineSettingsRequest", { expectedRevisionId: ID, value: VALUE, reason: "x", tenantId: ID }, false],
    ["Store set", "PublishStorePricingOfflineSettingsOverrideRequest", { expectedRevisionId: ID, kind: "set", value: VALUE, reason: "x" }, true],
    ["Store clear", "PublishStorePricingOfflineSettingsOverrideRequest", { expectedRevisionId: ID, kind: "clear", reason: "x" }, true],
    ["Store set without the token", "PublishStorePricingOfflineSettingsOverrideRequest", { kind: "set", value: VALUE, reason: "x" }, false],
    ["Store set naming a Store", "PublishStorePricingOfflineSettingsOverrideRequest", { expectedRevisionId: ID, kind: "set", value: VALUE, reason: "x", storeId: ID }, false],
    ["Store set without a value", "PublishStorePricingOfflineSettingsOverrideRequest", { expectedRevisionId: ID, kind: "set", reason: "x" }, false],
    ["Store clear with a value", "PublishStorePricingOfflineSettingsOverrideRequest", { expectedRevisionId: ID, kind: "clear", value: VALUE, reason: "x" }, false],
    ["tenant read, never set", "TenantPricingOfflineSettings", { tenantLevel: SYSTEM, latestChange: null, latestRevisionId: null }, true],
    ["tenant read, set", "TenantPricingOfflineSettings", { tenantLevel: TENANT_LEVEL, latestChange: CHANGE, latestRevisionId: ID }, true],
    ["tenant read from a Store", "TenantPricingOfflineSettings", { tenantLevel: { ...SYSTEM, policySource: "store", policyRevisionId: ID }, latestChange: CHANGE, latestRevisionId: ID }, false],
    ["a system value with a revision", "ResolvedPricingOfflineSettings", { ...SYSTEM, policyRevisionId: ID }, false],
    ["a tenant value without a revision", "ResolvedPricingOfflineSettings", { ...SYSTEM, policySource: "tenant" }, false],
    ["tenant publish with a blank reason", "PublishTenantPricingOfflineSettingsRequest", { expectedRevisionId: ID, value: VALUE, reason: "   " }, false],
    ["tenant read, set but without its token", "TenantPricingOfflineSettings", { tenantLevel: TENANT_LEVEL, latestChange: CHANGE, latestRevisionId: null }, false],
    ["tenant read, set but without its change", "TenantPricingOfflineSettings", { tenantLevel: TENANT_LEVEL, latestChange: null, latestRevisionId: ID }, false],
    ["tenant read, never set but with a change", "TenantPricingOfflineSettings", { tenantLevel: SYSTEM, latestChange: CHANGE, latestRevisionId: null }, false],
    ["tenant read, never set but with a token", "TenantPricingOfflineSettings", { tenantLevel: SYSTEM, latestChange: null, latestRevisionId: ID }, false],
    ["Store read, never overridden", "StorePricingOfflineSettings", storeRead({}), true],
    ["Store read, overridden", "StorePricingOfflineSettings", storeRead({ effective: OVERRIDE, latestChange: SET, latestRevisionId: ID }), true],
    ["Store read, cleared", "StorePricingOfflineSettings", storeRead({ latestChange: CLEAR, latestRevisionId: ID }), true],
    ["Store read, a set that is not in effect", "StorePricingOfflineSettings", storeRead({ latestChange: SET, latestRevisionId: ID }), false],
    ["Store read, an override in effect after a clear", "StorePricingOfflineSettings", storeRead({ effective: OVERRIDE, latestChange: CLEAR, latestRevisionId: ID }), false],
    ["Store read, an override that nobody set", "StorePricingOfflineSettings", storeRead({ effective: OVERRIDE }), false],
    ["Store read, following a set tenant level", "StorePricingOfflineSettings", storeRead({ effective: TENANT_LEVEL, tenantLevel: TENANT_LEVEL }), true],
    ["Store read, system in effect under a set tenant level", "StorePricingOfflineSettings", storeRead({ tenantLevel: TENANT_LEVEL }), false],
    ["Store read, tenant in effect under a system level", "StorePricingOfflineSettings", storeRead({ effective: TENANT_LEVEL }), false],
    ["Store read, a tenant level from a Store", "StorePricingOfflineSettings", storeRead({ effective: OVERRIDE, tenantLevel: OVERRIDE, latestChange: SET, latestRevisionId: ID }), false],
    ["Store read, a token without a change", "StorePricingOfflineSettings", storeRead({ latestRevisionId: ID }), false],
    ["Store read, a change without its token", "StorePricingOfflineSettings", storeRead({ latestChange: CLEAR }), false],
    ["tenant refusal naming the Stores", "StoreOverridesLooserError", refusal({ storeIds: [ID] }), true],
    ["tenant refusal naming no Store", "StoreOverridesLooserError", refusal({ storeIds: [] }), false],
    ["tenant refusal with another code", "StoreOverridesLooserError", refusal({ storeIds: [ID] }, "override_not_active"), false],
    ["tenant refusal without details", "StoreOverridesLooserError", refusal(undefined), false],
  ])("%s", (_name, schema, body, valid) => {
    expect(validator(schema)(body)).toBe(valid);
  });
});
