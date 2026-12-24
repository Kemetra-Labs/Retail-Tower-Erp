import * as queries from "@/lib/ai-entitlements-queries";
import { describe, expect, test } from "vitest";
import { readSource, sourcesUnder } from "./source-scan";

/**
 * RT-665 boundary (AD-AI-ENT-001 D-2, D-5, D-6), widened by RTV-69 for the owner's
 * opt-out. The two Console operations of the AI entitlements contract go through the
 * generated client, and the opt-out is sent from one hook: no grant control, no
 * server-internal `check`, no
 * ERPNext / Frappe call, no hand-rolled fetch and no Authorization header
 * (cookie transport). Entitlement is Backend-Core's: nothing here decides it.
 * Nothing commercial (price, currency, plan name, token cost, spend, credit) is
 * named in the panel's code. Static source scan, comments stripped.
 */
const wrapperSrc = readSource("src/lib/ai-entitlements-queries.ts");
const feature = [
  ...sourcesUnder("src/ai-entitlements"),
  ...sourcesUnder("src/lib/ai-plan"),
  // The released panel (RTV-69).
  ...sourcesUnder("src/next/org").filter((f) => /\/(AiPlan\.tsx|aiPlanCopy\.ts)$/.test(f.file)),
];
const all = [wrapperSrc, ...feature.map((f) => f.src)];

describe("AI entitlements panel boundary (RT-665)", () => {
  test("the released panel is among the files scanned", () => {
    expect(feature.filter((f) => f.file.includes("next/org"))).toHaveLength(2);
  });

  test("exactly two wrappers are exported: the read and the owner's opt-out", () => {
    const functions = Object.entries(queries)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(functions.sort()).toEqual([
      "consoleGetTenantAiEntitlements",
      "consolePutTenantAiFeatureOptOut",
    ]);
  });

  test("one GET and one PUT, on the contract's two paths, and no other write", () => {
    expect(wrapperSrc).toContain('"/api/v1/tenants/{tenant_id}/ai/entitlements"');
    expect(wrapperSrc.match(/apiClient\.GET/g)).toHaveLength(1);
    expect(wrapperSrc).toContain(
      '"/api/v1/tenants/{tenant_id}/ai/entitlements/opt-outs/{feature_id}"',
    );
    expect(wrapperSrc.match(/apiClient\.PUT/g)).toHaveLength(1);
    for (const src of all) expect(src).not.toMatch(/apiClient\.(POST|PATCH|DELETE)/);
  });

  test("the opt-out is sent from its one hook, with the version read", () => {
    const senders = sourcesUnder("src").filter(
      (f) => !f.file.includes("generated/") && f.src.includes("consolePutTenantAiFeatureOptOut"),
    );
    expect(senders.map((f) => f.file.split("/").pop()).sort()).toEqual([
      "ai-entitlements-queries.ts",
      "useAiOptOut.ts",
    ]);
    const hook = senders.find((f) => f.file.endsWith("useAiOptOut.ts"));
    expect(hook?.src).toContain("expectedOptOutVersion: model.optOutVersion");
  });

  test("the internal check is not wrapped or called", () => {
    for (const src of all) {
      expect(src).not.toMatch(/AiEntitlementCheck|AiEntitlementDecision|AiEntitlementAllow/);
    }
  });

  test("the feature reads through the wrapper, never the client directly", () => {
    for (const { file, src } of feature) {
      expect(src, file).not.toContain("@/generated/client");
    }
  });

  test("no ERP system is reached and no fetch or Authorization header is built", () => {
    for (const src of all) {
      expect(src).not.toMatch(/frappe|\/api\/resource|\/api\/method/i);
      expect(src).not.toMatch(/ERPNext-Connector|connector-admin|listConnector/i);
      expect(src).not.toMatch(/\bfetch\s*\(/);
      expect(src).not.toMatch(/[Aa]uthorization\s*:/);
      expect(src).not.toMatch(/[Bb]earer\s+/);
    }
  });

  test("nothing commercial is named in the panel's code", () => {
    for (const { file, src } of feature) {
      expect(src, file).not.toMatch(
        /price|currency|planName|tokenCost|token_cost|creditBalance|credit_balance|spendCap|spend_cap|free_credit|invoice|billing|formatMoney|<Money/i,
      );
    }
  });

  test("no entitlement or quota is decided in the UI", () => {
    for (const { file, src } of feature) {
      // Availability, reason and figures are the server's; the UI never recomputes them.
      expect(src, file).not.toMatch(
        /limit\s*-\s*used|used\s*\+\s*reserved|remaining\s*[<>]=?\s*[1-9]/,
      );
      expect(src, file).not.toMatch(/Date\.now|new Date\(/);
    }
  });

  test("the tenant page mounts the section and does not read the AI wrapper itself", () => {
    const detail = readSource("src/tenants/TenantDetail.tsx");
    expect(detail).toContain("<TenantAiPlanSection");
    expect(detail).not.toMatch(/ai-entitlements-queries|consoleGetTenantAiEntitlements/);
  });
});
