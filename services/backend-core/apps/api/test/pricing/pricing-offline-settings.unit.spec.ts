/**
 * RTV-20 — the offline pricing settings' pure rules: which level wins, the stricter-only comparison,
 * and the publish bodies' bounds (each at its edge).
 */
import { isLooser, resolveOfflineSettings, type OfflineSettingsRevision, type OfflineSettingsValue } from "../../src/pricing/offline-settings/offline-settings";
import { PublishStoreOverrideSchema, PublishTenantSettingsSchema } from "../../src/pricing/offline-settings/offline-settings.dto";

const ID = "0190f5a2-3b4c-7d8e-9f01-0000000000a1";
const SYSTEM: OfflineSettingsValue = {
  offlineMode: "allow_cached", maxStalenessSeconds: 86400, warnAfterSeconds: 43200, onlineWindowSeconds: 360, pollIntervalSeconds: 300,
};
const value = (over: Partial<OfflineSettingsValue>): OfflineSettingsValue => ({ ...SYSTEM, ...over });
const revision = (id: string, v: OfflineSettingsValue | null): OfflineSettingsRevision => ({
  id, value: v, reason: "x", createdByUserId: ID, createdAt: new Date(0),
});

describe("resolveOfflineSettings", () => {
  const system = { policySource: "system", policyRevisionId: null, value: SYSTEM };
  const tenant = revision("t", value({ pollIntervalSeconds: 60 }));
  const tenantLevel = { policySource: "tenant", policyRevisionId: "t", value: tenant.value };
  const store = revision("s", value({ offlineMode: "online_only" }));

  it.each([
    ["nothing set", { tenant: null, store: null }, system, system],
    ["the tenant only", { tenant, store: null }, tenantLevel, tenantLevel],
    ["an override", { tenant, store }, tenantLevel, { policySource: "store", policyRevisionId: "s", value: store.value }],
    ["an override with no tenant value", { tenant: null, store }, system, { policySource: "store", policyRevisionId: "s", value: store.value }],
    ["a cleared override", { tenant, store: revision("c", null) }, tenantLevel, tenantLevel],
    ["a cleared override with no tenant value", { tenant: null, store: revision("c", null) }, system, system],
  ])("%s", (_name, latest, level, effective) => {
    expect(resolveOfflineSettings(latest)).toEqual({ tenantLevel: level, effective });
  });
});

describe("isLooser", () => {
  it.each<[string, Partial<OfflineSettingsValue>, Partial<OfflineSettingsValue>, boolean]>([
    ["equal", {}, {}, false],
    ["allow_cached under deny_if_stale", {}, { offlineMode: "deny_if_stale" }, true],
    ["deny_if_stale under online_only", { offlineMode: "deny_if_stale" }, { offlineMode: "online_only" }, true],
    ["deny_if_stale under allow_cached", { offlineMode: "deny_if_stale" }, {}, false],
    ["online_only under allow_cached", { offlineMode: "online_only" }, {}, false],
    ["a longer staleness", { maxStalenessSeconds: 86401 }, {}, true],
    ["a shorter staleness", { maxStalenessSeconds: 86399 }, {}, false],
    ["a later warning", { warnAfterSeconds: 43201 }, {}, true],
    ["a wider online window", { onlineWindowSeconds: 361 }, {}, true],
    ["one looser field among stricter ones", { offlineMode: "online_only", maxStalenessSeconds: 1, warnAfterSeconds: 1, onlineWindowSeconds: 361 }, {}, true],
    ["a slower poll", { pollIntervalSeconds: 301 }, {}, false],
    ["online_only with a window above a deny_if_stale staleness", { offlineMode: "online_only", maxStalenessSeconds: 200, warnAfterSeconds: 100, onlineWindowSeconds: 201 },
      { offlineMode: "deny_if_stale", maxStalenessSeconds: 200, warnAfterSeconds: 100 }, true],
    ["online_only with a window equal to a deny_if_stale staleness", { offlineMode: "online_only", maxStalenessSeconds: 200, warnAfterSeconds: 100, onlineWindowSeconds: 200 },
      { offlineMode: "deny_if_stale", maxStalenessSeconds: 200, warnAfterSeconds: 100 }, false],
    ["the same window under online_only", { offlineMode: "online_only", maxStalenessSeconds: 200, warnAfterSeconds: 100 },
      { offlineMode: "online_only", maxStalenessSeconds: 200, warnAfterSeconds: 100 }, false],
  ])("%s", (_name, override, tenant, expected) => {
    expect(isLooser(value(override), value(tenant))).toBe(expected);
  });
});

describe("publish bodies", () => {
  const tenantBody = (over: object = {}, v: object = {}): unknown => ({ expectedRevisionId: null, value: { ...SYSTEM, ...v }, reason: "Slow internet", ...over });
  const ok = (body: unknown): boolean => PublishTenantSettingsSchema.safeParse(body).success;

  it.each<[string, object, boolean]>([
    ["the default", {}, true],
    ["the loosest bounds", { maxStalenessSeconds: 259200, warnAfterSeconds: 259200, onlineWindowSeconds: 259200, pollIntervalSeconds: 3600 }, true],
    ["the tightest bounds", { offlineMode: "online_only", maxStalenessSeconds: 1, warnAfterSeconds: 1, onlineWindowSeconds: 120, pollIntervalSeconds: 60 }, true],
    ["more than 72 h", { maxStalenessSeconds: 259201 }, false],
    ["zero staleness", { maxStalenessSeconds: 0, warnAfterSeconds: 0 }, false],
    ["a window over 72 h", { onlineWindowSeconds: 259201 }, false],
    ["a poll under a minute", { pollIntervalSeconds: 59 }, false],
    ["a poll over an hour", { pollIntervalSeconds: 3601, onlineWindowSeconds: 9000 }, false],
    ["a warning after the staleness", { maxStalenessSeconds: 100, warnAfterSeconds: 101 }, false],
    ["a window under the poll + 60", { onlineWindowSeconds: 359 }, false],
    ["a fraction", { pollIntervalSeconds: 60.5 }, false],
    ["an unknown mode", { offlineMode: "block" }, false],
    ["an unknown field", { preDeliveryWarnLead: 1 }, false],
  ])("value: %s", (_name, v, expected) => expect(ok(tenantBody({}, v))).toBe(expected));

  it.each<[string, string, boolean]>([
    ["200 characters outside the BMP", "\u{1F6D2}".repeat(200), true],
    ["201 characters", "x".repeat(201), false],
    ["empty", "", false],
    ["blank", " \t ", false],
    ["a NUL", "a\u0000", false],
    ["a lone surrogate", "a\ud800", false],
  ])("reason: %s", (_name, reason, expected) => expect(ok(tenantBody({ reason }))).toBe(expected));

  it("reads the token in any case and refuses a missing one or an unknown key", () => {
    expect(PublishTenantSettingsSchema.parse(tenantBody({ expectedRevisionId: ID.toUpperCase() })).expectedRevisionId).toBe(ID);
    expect(ok(tenantBody({ expectedRevisionId: undefined }))).toBe(false);
    expect(ok(tenantBody({ tenantId: ID }))).toBe(false);
  });

  it.each<[string, object, boolean]>([
    ["a set with its value", { kind: "set", value: SYSTEM }, true],
    ["a set without a value", { kind: "set" }, false],
    ["a clear", { kind: "clear" }, true],
    ["a clear with a value", { kind: "clear", value: SYSTEM }, false],
    ["no kind", { value: SYSTEM }, false],
  ])("Store override: %s", (_name, over, expected) => {
    expect(PublishStoreOverrideSchema.safeParse({ expectedRevisionId: null, reason: "x", ...over }).success).toBe(expected);
  });
});
