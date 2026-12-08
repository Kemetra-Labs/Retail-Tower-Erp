/**
 * RT-1700 (RT-1645 §8, §9; F-7 cases 6, 7, 21, 23, 24): the `ai_operator` principal is accepted only for the POS
 * cashier AI features and only for exactly the device's store; a cookie session never reaches a cashier feature; the
 * cashier capabilities belong to `store_staff` only; no `@Roles` route accepts the principal. Also the mint gate's
 * refusal mapping and the session policy bounds.
 */
import {
  aiPrincipalOf,
  POS_CASHIER_AI_CAPABILITIES,
  POS_CASHIER_AI_FEATURES,
} from "../../src/ai-entitlements";
import { aiOperatorContext, unavailableCode } from "../../src/ai/cashier-sessions/cashier-ai-sessions.gate";
import { authorizeScope } from "../../src/ai/gateway/ai-gateway.authorize";
import { decideTenantRoleGate } from "../../src/auth/tenant-role-gate";
import type { ResolvedContext } from "../../src/context";
import { DEFAULT_AI_SESSION_TTL_SECONDS, readCashierAiSessionPolicy } from "../../src/pos-cashier-admissions/ai-sessions.config";

const TENANT = "00000000-0000-7000-8000-0000000000a1";
const USER = "00000000-0000-7000-8000-0000000000b1";
const STORE = "00000000-0000-7000-8000-0000000000c1";
const OTHER_STORE = "00000000-0000-7000-8000-0000000000c2";
const CASHIER_FEATURE = "ai.cashier_copilot.ask";
const CONSOLE_FEATURE = "ai.manager_insights.ask";

const cashier = {
  tenantId: TENANT,
  storeId: STORE,
  deviceId: "00000000-0000-7000-8000-0000000000d1",
  userId: USER,
  admissionId: "00000000-0000-7000-8000-0000000000e1",
};
const operator = aiOperatorContext(cashier, "00000000-0000-7000-8000-0000000000f1");

const session: ResolvedContext = {
  userId: USER,
  tenantId: TENANT,
  storeId: null,
  isPlatformAdmin: false,
  source: "session",
  storeAccess: { kind: "all" },
};

describe("POS cashier AI capabilities (RT-1645 §9, O-3)", () => {
  it("grants every ai.cashier_*:perform capability to store_staff only", () => {
    expect(Object.keys(POS_CASHIER_AI_CAPABILITIES).length).toBeGreaterThan(0);
    for (const [capability, roles] of Object.entries(POS_CASHIER_AI_CAPABILITIES)) {
      expect(capability).toMatch(/^ai\.cashier_[a-z_]+\.[a-z_]+:perform$/);
      expect(roles).toEqual(["store_staff"]);
    }
  });

  it("derives the feature set from the capabilities", () => {
    expect([...POS_CASHIER_AI_FEATURES]).toEqual([CASHIER_FEATURE]);
  });
});

describe("aiPrincipalOf", () => {
  it("accepts ai_operator for a cashier feature on exactly its store", () => {
    expect(aiPrincipalOf(operator, CASHIER_FEATURE, [STORE])).toEqual({ kind: "ai_operator", tenantId: TENANT, userId: USER });
  });

  it("refuses ai_operator for a manager or Console feature (F-7 #6)", () => {
    expect(aiPrincipalOf(operator, CONSOLE_FEATURE, [STORE])).toEqual({ refusal: "not_authorized" });
  });

  it.each([
    ["another store (F-7 #7)", [OTHER_STORE]],
    ["tenant-wide (empty list)", []],
    ["its store plus another", [STORE, OTHER_STORE]],
  ])("refuses ai_operator naming %s", (_label, storeIds) => {
    expect(aiPrincipalOf(operator, CASHIER_FEATURE, storeIds)).toEqual({ refusal: "store_out_of_scope" });
  });

  it("refuses ai_operator without a device store", () => {
    expect(aiPrincipalOf({ ...operator, storeId: null }, CASHIER_FEATURE, [STORE])).toEqual({ refusal: "store_out_of_scope" });
  });

  it("refuses a cookie session calling a cashier feature (F-7 #21)", () => {
    expect(aiPrincipalOf(session, CASHIER_FEATURE, [STORE])).toEqual({ refusal: "not_authorized" });
  });

  it("keeps a cookie session on the other features", () => {
    expect(aiPrincipalOf(session, CONSOLE_FEATURE, [])).toEqual({ kind: "session", tenantId: TENANT, userId: USER });
  });

  it.each([
    ["a token principal (F-7 #23)", { ...session, source: "token" as const }],
    ["a platform admin", { ...session, isPlatformAdmin: true }],
    ["an ai_operator flagged platform admin", { ...operator, isPlatformAdmin: true }],
    ["a missing tenant", { ...operator, tenantId: null }],
    ["a missing user", { ...operator, userId: null }],
  ])("refuses %s", (_label, ctx) => {
    expect(aiPrincipalOf(ctx, CASHIER_FEATURE, [STORE])).toEqual({ refusal: "not_authorized" });
  });
});

describe("authorizeScope (gateway step 1)", () => {
  it("returns the ai_operator principal", () => {
    expect(authorizeScope({ ctx: operator, storeIds: [STORE] } as never, CASHIER_FEATURE)).toMatchObject({ kind: "ai_operator" });
  });

  it("maps a refusal to the fallback reason (F-7 #24)", () => {
    expect(authorizeScope({ ctx: operator, storeIds: [OTHER_STORE] } as never, CASHIER_FEATURE)).toEqual({
      reason: "store_out_of_scope",
    });
    expect(authorizeScope({ ctx: session, storeIds: [STORE] } as never, CASHIER_FEATURE)).toEqual({ reason: "not_authorized" });
  });
});

describe("decideTenantRoleGate", () => {
  it("never lets ai_operator through a @Roles gate, and looks nothing up", async () => {
    const lookups = { isPlatformAdmin: jest.fn(), roleCodeInTenant: jest.fn() };
    const decision = await decideTenantRoleGate(
      {
        principal: { kind: "ai_operator", userId: USER },
        contextIsPlatformAdmin: false,
        tenantId: TENANT,
        accepted: ["store_staff", "owner"],
      },
      lookups,
    );
    expect(decision).toEqual({ allowed: false, reason: "role" });
    expect(lookups.isPlatformAdmin).not.toHaveBeenCalled();
    expect(lookups.roleCodeInTenant).not.toHaveBeenCalled();
  });
});

describe("aiOperatorContext", () => {
  it("is one tenant, one specific store, and carries the session only when given", () => {
    expect(operator).toMatchObject({
      source: "ai_operator",
      isPlatformAdmin: false,
      storeId: STORE,
      storeAccess: { kind: "specific", storeIds: [STORE] },
      aiOperator: { admissionId: cashier.admissionId, deviceId: cashier.deviceId },
    });
    expect(aiOperatorContext(cashier, null)).not.toHaveProperty("aiOperator");
  });
});

describe("unavailableCode", () => {
  it.each([
    ["not_entitled", "not_entitled"],
    ["feature_disabled_tenant", "feature_disabled_tenant"],
    ["tenant_inactive", "tenant_inactive"],
    ["trial_expired", "not_entitled"],
    ["grace_read_only", "not_entitled"],
    ["not_authorized", "entitlement_unavailable"],
    ["store_out_of_scope", "entitlement_unavailable"],
    ["entitlement_unavailable", "entitlement_unavailable"],
  ])("maps %s to %s", (reason, code) => {
    expect(unavailableCode(reason as never)).toBe(code);
  });
});

describe("readCashierAiSessionPolicy", () => {
  it("defaults to 300 s TTL and 30 mints per 300 s", () => {
    expect(readCashierAiSessionPolicy({})).toEqual({
      ttlSeconds: DEFAULT_AI_SESSION_TTL_SECONDS,
      mintLimit: { limit: 30, windowMs: 300_000 },
    });
  });

  it.each([
    ["60", 60],
    ["900", 900],
    ["59", DEFAULT_AI_SESSION_TTL_SECONDS],
    ["901", DEFAULT_AI_SESSION_TTL_SECONDS],
    ["abc", DEFAULT_AI_SESSION_TTL_SECONDS],
  ])("TTL %s gives %i", (value, ttl) => {
    expect(readCashierAiSessionPolicy({ CASHIER_AI_SESSION_TTL_SECONDS: value }).ttlSeconds).toBe(ttl);
  });

  it("reads the mint limit and window", () => {
    expect(
      readCashierAiSessionPolicy({
        CASHIER_AI_SESSION_MINT_RATE_LIMIT: "5",
        CASHIER_AI_SESSION_MINT_RATE_WINDOW_SECONDS: "60",
      }).mintLimit,
    ).toEqual({ limit: 5, windowMs: 60_000 });
  });
});
