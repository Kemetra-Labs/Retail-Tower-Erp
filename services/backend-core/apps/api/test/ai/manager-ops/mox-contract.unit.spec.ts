/**
 * RT-1667 — the runtime against `ai-manager-ops-explain.openapi` 1.0.0-draft: the operation is
 * served (no contract-only marker), the closed vocabularies in `mox.constants.ts` equal the
 * contract's enums, the request schema agrees with the contract on accepted and refused bodies, and
 * `mapOpsResult` turns every Gateway result into a contract body, the 404 or a fault.
 */
import { AI_FALLBACK_REASONS } from "../../../src/ai/gateway/ai-gateway.types";
import {
  MOX_AUDIT_ACTION,
  MOX_BOUNDARIES,
  MOX_COMPLETENESS,
  MOX_DECLINES,
  MOX_DIAGNOSIS_RULES,
  MOX_ERP_POSTING_STATES,
  MOX_GAPS,
  MOX_NOTICES,
  MOX_OPERATIONS,
  MOX_REFUSAL_CODES,
  MOX_SYNC_STATES,
  MOX_TEMPLATE_IDS,
  MOX_UNAVAILABLE_CODES,
} from "../../../src/ai/manager-ops/mox.constants";
import { ManagerOpsExplainRequestSchema } from "../../../src/ai/manager-ops/mox.request";
import { mapOpsResult } from "../../../src/ai/manager-ops/mox.response";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { validateOpsRequest, validateOpsResponse } from "../eval/manager-ops/mox.schema";

type Schema = { enum?: string[]; properties?: Record<string, Schema> };
const doc = contractDocument(allContracts(), "ai-manager-ops-explain.openapi") as {
  info: { version: string };
  paths: Record<string, { post: Record<string, unknown> }>;
  components: { schemas: Record<string, Schema> };
};
const enumOf = (name: string): string[] => doc.components.schemas[name]!.enum!;
const diagnosisEnum = (prop: string): string[] => doc.components.schemas["Diagnosis"]!.properties![prop]!.enum!;

const SALE = "0191e540-0000-7000-8000-000000000501";
const STORE = "0191e540-0000-7000-8000-000000000a01";

describe("the runtime and the Manager Ops contract", () => {
  it("is 1.0.0-draft and served: no contract-only marker, idempotency required, the audit action", () => {
    expect(doc.info.version).toBe("1.0.0-draft");
    const operation = doc.paths["/api/v1/ai/manager-ops/explain"]!.post;
    expect(operation["operationId"]).toBe("consoleExplainOps");
    expect(operation["x-runtime-status"]).toBeUndefined();
    expect(operation["x-idempotency"]).toBe("required");
    expect(operation["x-audit-action"]).toBe(MOX_AUDIT_ACTION);
  });

  it.each([
    ["TemplateId", MOX_TEMPLATE_IDS],
    ["AnswerRefusalCode", MOX_REFUSAL_CODES],
    ["GatewayUnavailableCode", MOX_UNAVAILABLE_CODES],
    ["OperationId", MOX_OPERATIONS],
    ["Completeness", MOX_COMPLETENESS],
    ["AnswerNotice", MOX_NOTICES],
    ["AnswerDecline", MOX_DECLINES],
    ["SourceGap", MOX_GAPS],
  ] as const)("%s equals the constants", (name, values) => {
    expect([...values].sort()).toEqual([...enumOf(name)].sort());
  });

  it("the diagnosis vocabularies equal the constants", () => {
    expect([...MOX_SYNC_STATES].sort()).toEqual(diagnosisEnum("syncState").sort());
    expect([...MOX_ERP_POSTING_STATES].sort()).toEqual(diagnosisEnum("erpPostingState").sort());
    expect([...MOX_BOUNDARIES].sort()).toEqual(diagnosisEnum("firstFailingBoundary").sort());
    expect([...MOX_DIAGNOSIS_RULES].sort()).toEqual(diagnosisEnum("rule").sort());
  });

  it("the unavailable codes are gateway fallback reasons, never the 404 reasons; the reads are GET-equivalent", () => {
    for (const code of MOX_UNAVAILABLE_CODES) expect((AI_FALLBACK_REASONS as readonly string[]).includes(code)).toBe(true);
    expect(MOX_UNAVAILABLE_CODES).not.toContain("not_authorized");
    expect(MOX_UNAVAILABLE_CODES).not.toContain("store_out_of_scope");
    for (const op of MOX_OPERATIONS) expect(op).toMatch(/^console(Get|List)/);
  });

  describe("the request schema agrees with the contract", () => {
    const base = { storeId: null, period: "current", locale: "en" };
    it.each<[string, Record<string, unknown>, boolean]>([
      ["a chip", { ...base, templateId: "OPS-01" }, true],
      ["a question", { ...base, question: "sync issues" }, true],
      ["a sale and a store", { ...base, templateId: "OPS-03", saleRef: SALE, storeId: STORE }, true],
      ["a previous intent", { ...base, templateId: "OPS-06", previousIntent: { templateId: "OPS-03", saleRef: SALE, storeId: null } }, true],
      ["a smuggled tenant_id", { ...base, templateId: "OPS-01", tenant_id: STORE }, false],
      ["another period", { ...base, templateId: "OPS-01", period: "last_week" }, false],
      ["an empty question", { ...base, question: "" }, false],
      ["a 501-char question", { ...base, question: "x".repeat(501) }, false],
      ["no storeId", { period: "current", locale: "en", templateId: "OPS-01" }, false],
      ["an unknown template", { ...base, templateId: "OPS-07" }, false],
    ])("%s", (_label, body, ok) => {
      expect(ManagerOpsExplainRequestSchema.safeParse(body).success).toBe(ok);
      expect(validateOpsRequest(body).valid).toBe(ok);
    });
  });

  describe("mapOpsResult", () => {
    it("a declined preflight is the answer-family refusal", () => {
      const mapped = mapOpsResult({ kind: "declined", decline: { code: "write_action_not_supported" } } as never, null);
      expect(mapped).toEqual({ kind: "body", body: { kind: "refusal", family: "answer", code: "write_action_not_supported" } });
      expect(validateOpsResponse((mapped as { body: unknown }).body).valid).toBe(true);
    });

    it("evidence_unavailable with a recorded sale_not_found is that refusal; without one it is unavailable", () => {
      expect(mapOpsResult({ kind: "fallback", reason: "evidence_unavailable" } as never, "sale_not_found")).toEqual({
        kind: "body",
        body: { kind: "refusal", family: "answer", code: "sale_not_found" },
      });
      expect(mapOpsResult({ kind: "fallback", reason: "evidence_unavailable" } as never, null)).toEqual({
        kind: "body",
        body: { kind: "unavailable", family: "gateway", code: "evidence_unavailable" },
      });
    });

    it("not_authorized and store_out_of_scope are the non-disclosing 404; an unknown reason is a fault", () => {
      expect(mapOpsResult({ kind: "fallback", reason: "not_authorized" } as never, null)).toEqual({ kind: "not_found" });
      expect(mapOpsResult({ kind: "fallback", reason: "store_out_of_scope" } as never, null)).toEqual({ kind: "not_found" });
      expect(mapOpsResult({ kind: "fallback", reason: "provider_error" } as never, null).kind).toBe("fault");
      expect(mapOpsResult({ kind: "declined", decline: { code: "made_up" } } as never, null).kind).toBe("fault");
    });
  });
});
