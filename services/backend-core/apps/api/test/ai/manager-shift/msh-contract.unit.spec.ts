/**
 * RT-1696 — the runtime against `ai-manager-shift-explain.openapi` 1.1.0-draft: the operation is
 * served (no contract-only marker), the closed vocabularies in `msh.constants.ts` equal the contract's
 * enums, the request schema agrees with the contract on accepted and refused bodies, and
 * `mapShiftResult` turns every Gateway result into a contract body, the 404 or a fault.
 */
import { AI_FALLBACK_REASONS } from "../../../src/ai/gateway/ai-gateway.types";
import {
  MSH_AUDIT_ACTION,
  MSH_COMPLETENESS,
  MSH_DECLINES,
  MSH_GAPS,
  MSH_NOTICES,
  MSH_OPERATIONS,
  MSH_REFUSAL_CODES,
  MSH_TEMPLATE_IDS,
  MSH_UNAVAILABLE_CODES,
} from "../../../src/ai/manager-shift/msh.constants";
import { NS_COMPLETENESS, NS_OPERATION } from "../../../src/ai/manager-shift/msh.refs";
import { ManagerShiftExplainRequestSchema } from "../../../src/ai/manager-shift/msh.request";
import { mapShiftResult } from "../../../src/ai/manager-shift/msh.response";
import { NAMED_PERIODS } from "../../../src/ai/language/period-words";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { validateShiftRequest, validateShiftResponse } from "../eval/manager-shift/msh.schema";

type Schema = { enum?: string[]; properties?: Record<string, Schema> };
const doc = contractDocument(allContracts(), "ai-manager-shift-explain.openapi") as {
  info: { version: string };
  paths: Record<string, { post: Record<string, unknown> }>;
  components: { schemas: Record<string, Schema> };
};
const enumOf = (name: string): string[] => doc.components.schemas[name]!.enum!;

const STORE = "0191e540-0000-7000-8000-0000000000a1";
const SHIFT = "0191e540-0000-7000-8000-0000000000f1";

describe("the runtime and the Manager Shift contract", () => {
  it("is 1.1.0-draft and served: no contract-only marker, idempotency required, the audit action", () => {
    expect(doc.info.version).toBe("1.1.0-draft");
    const operation = doc.paths["/api/v1/ai/manager-shift/explain"]!.post;
    expect(operation["operationId"]).toBe("consoleExplainShift");
    expect(operation["x-runtime-status"]).toBeUndefined();
    expect(operation["x-idempotency"]).toBe("required");
    expect(operation["x-audit-action"]).toBe(MSH_AUDIT_ACTION);
  });

  it.each([
    ["TemplateId", MSH_TEMPLATE_IDS],
    ["AnswerRefusalCode", MSH_REFUSAL_CODES],
    ["GatewayUnavailableCode", MSH_UNAVAILABLE_CODES],
    ["OperationId", MSH_OPERATIONS],
    ["AnswerNotice", MSH_NOTICES],
    ["AnswerDecline", MSH_DECLINES],
    ["SourceGap", MSH_GAPS],
  ] as const)("%s equals the constants", (name, values) => {
    expect([...values].sort()).toEqual([...enumOf(name)].sort());
  });

  it("the source completeness vocabulary equals the contract's; every namespace maps to an allowlisted read", () => {
    expect([...MSH_COMPLETENESS].sort()).toEqual([...doc.components.schemas["AnswerSource"]!.properties!["completeness"]!.enum!].sort());
    for (const op of Object.values(NS_OPERATION)) expect(MSH_OPERATIONS).toContain(op);
    for (const c of Object.values(NS_COMPLETENESS)) expect(MSH_COMPLETENESS).toContain(c);
  });

  it("the unavailable codes are gateway fallback reasons, never the 404 reasons; the reads are GET-equivalent", () => {
    for (const code of MSH_UNAVAILABLE_CODES) expect((AI_FALLBACK_REASONS as readonly string[]).includes(code)).toBe(true);
    expect(MSH_UNAVAILABLE_CODES).not.toContain("not_authorized");
    expect(MSH_UNAVAILABLE_CODES).not.toContain("store_out_of_scope");
    for (const op of MSH_OPERATIONS) expect(op).toMatch(/^console(Get|List)/);
  });

  describe("the request schema agrees with the contract", () => {
    const base = { storeIds: [], locale: "en" };
    it.each<[string, Record<string, unknown>, boolean]>([
      ["a chip", { ...base, templateId: "T-S5" }, true],
      ["a question", { ...base, question: "Which shifts are still open?" }, true],
      ["a shift", { ...base, templateId: "T-S1", shiftId: SHIFT, storeIds: [STORE] }, true],
      ["yesterday", { ...base, templateId: "T-S2", storeIds: [STORE], dateRef: "yesterday" }, true],
      ["today", { ...base, templateId: "T-S2", storeIds: [STORE], dateRef: "today" }, true],
      ["a date", { ...base, templateId: "T-S2", storeIds: [STORE], dateRef: { date: "2026-12-02" } }, true],
      ["a smuggled tenant_id", { ...base, templateId: "T-S5", tenant_id: STORE }, false],
      ["an empty question", { ...base, question: "" }, false],
      ["a 501-char question", { ...base, question: "x".repeat(501) }, false],
      ["neither a chip nor a question", { ...base }, false],
      ["no storeIds", { locale: "en", templateId: "T-S5" }, false],
      ["21 stores", { ...base, templateId: "T-S2", dateRef: "today", storeIds: Array.from({ length: 21 }, (_, i) => `0191e540-0000-7000-8000-${String(i).padStart(12, "0")}`) }, false],
      ["a store twice", { ...base, templateId: "T-S2", dateRef: "today", storeIds: [STORE, STORE] }, false],
      ["an unknown template", { ...base, templateId: "T-S9" }, false],
      ["another day word", { ...base, templateId: "T-S2", dateRef: "tomorrow" }, false],
      ["a bad date", { ...base, templateId: "T-S2", dateRef: { date: "2026-12" } }, false],
      ["a date with another key", { ...base, templateId: "T-S2", dateRef: { date: "2026-12-02", tz: "UTC" } }, false],
      ["a shift that is not a uuid", { ...base, templateId: "T-S1", shiftId: "S1" }, false],
      ["another locale", { ...base, templateId: "T-S5", locale: "fr" }, false],
    ])("%s", (_label, body, ok) => {
      expect(ManagerShiftExplainRequestSchema.safeParse(body).success).toBe(ok);
      expect(validateShiftRequest(body).valid).toBe(ok);
    });

    it("the runtime also refuses an impossible calendar date (a rule the schema format cannot state everywhere)", () => {
      expect(ManagerShiftExplainRequestSchema.safeParse({ ...base, templateId: "T-S2", dateRef: { date: "2026-02-30" } }).success).toBe(false);
    });

    it("the runtime also refuses one store in two letter cases (ids compare lower-cased)", () => {
      expect(ManagerShiftExplainRequestSchema.safeParse({ ...base, templateId: "T-S2", dateRef: "today", storeIds: [STORE, STORE.toUpperCase()] }).success).toBe(false);
    });
  });

  describe("mapShiftResult", () => {
    it("a declined preflight is the answer-family refusal", () => {
      const mapped = mapShiftResult({ kind: "declined", decline: { code: "misconduct_attribution_not_supported" } } as never, null);
      expect(mapped).toEqual({ kind: "body", body: { kind: "refusal", family: "answer", code: "misconduct_attribution_not_supported" } });
      expect(validateShiftResponse((mapped as { body: unknown }).body).errors).toBe("");
    });

    it("RTV-114: a refused bare follow-up names its period, and the body is the contract's", () => {
      const refused = { kind: "declined", decline: { code: "unsupported_question" } } as never;
      const body = { kind: "refusal", family: "answer", code: "unsupported_question", followUp: { period: "yesterday" } };
      expect(mapShiftResult(refused, null, "وامبارح؟")).toEqual({ kind: "body", body });
      expect(validateShiftResponse(body).errors).toBe("");
      expect(mapShiftResult(refused, null, "أحمد عمل ايه امبارح؟")).toEqual({ kind: "body", body: { kind: "refusal", family: "answer", code: "unsupported_question" } });
      expect(doc.components.schemas["FollowUp"]!.properties!["period"]!.enum).toEqual([...NAMED_PERIODS]);
    });

    it("evidence_unavailable with a recorded not_found is the 404; else unavailable", () => {
      const failed = { kind: "fallback", reason: "evidence_unavailable" } as never;
      expect(mapShiftResult(failed, "not_found")).toEqual({ kind: "not_found" });
      const mapped = mapShiftResult(failed, null);
      expect(mapped).toEqual({ kind: "body", body: { kind: "unavailable", family: "gateway", code: "evidence_unavailable" } });
      expect(validateShiftResponse((mapped as { body: unknown }).body).errors).toBe("");
    });

    it("not_authorized and store_out_of_scope are the non-disclosing 404; an unknown reason is a fault", () => {
      expect(mapShiftResult({ kind: "fallback", reason: "not_authorized" } as never, null)).toEqual({ kind: "not_found" });
      expect(mapShiftResult({ kind: "fallback", reason: "store_out_of_scope" } as never, null)).toEqual({ kind: "not_found" });
      expect(mapShiftResult({ kind: "fallback", reason: "provider_error" } as never, null).kind).toBe("fault");
      expect(mapShiftResult({ kind: "declined", decline: { code: "made_up" } } as never, null).kind).toBe("fault");
    });
  });
});
