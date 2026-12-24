/**
 * RTV-64 — the runtime against `ai-manager-stock-explain.openapi` 1.0.0-draft: the operation is
 * served (no contract-only marker), the closed vocabularies in `mst.constants.ts` equal the contract's
 * enums, the request schema agrees with the contract on accepted and refused bodies, and
 * `mapStockResult` turns every Gateway result into a contract body, the 404 or a fault.
 */
import { AI_FALLBACK_REASONS } from "../../../src/ai/gateway/ai-gateway.types";
import {
  MST_AUDIT_ACTION,
  MST_DECLINES,
  MST_GAPS,
  MST_NOTICES,
  MST_OPERATIONS,
  MST_REFUSAL_CODES,
  MST_TEMPLATE_IDS,
  MST_UNAVAILABLE_CODES,
} from "../../../src/ai/manager-stock/mst.constants";
import { NS_CONTRACT_VERSION, NS_OPERATION } from "../../../src/ai/manager-stock/mst.refs";
import { ManagerStockExplainRequestSchema } from "../../../src/ai/manager-stock/mst.request";
import { mapStockResult } from "../../../src/ai/manager-stock/mst.response";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { validateStockRequest, validateStockResponse } from "../eval/manager-stock/mst.schema";

type Schema = { enum?: string[]; properties?: Record<string, Schema> };
const doc = contractDocument(allContracts(), "ai-manager-stock-explain.openapi") as {
  info: { version: string };
  paths: Record<string, { post: Record<string, unknown> }>;
  components: { schemas: Record<string, Schema> };
};
const enumOf = (name: string): string[] => doc.components.schemas[name]!.enum!;

const STORE = "0191e540-0000-7000-8000-0000000000a1";
const PRODUCT = "0191e540-0000-7000-8000-0000000000f1";

describe("the runtime and the Manager Stock contract", () => {
  it("is 1.0.0-draft and served: no contract-only marker, idempotency required, the audit action", () => {
    expect(doc.info.version).toBe("1.0.0-draft");
    const operation = doc.paths["/api/v1/ai/manager-stock/explain"]!.post;
    expect(operation["operationId"]).toBe("consoleExplainStock");
    expect(operation["x-runtime-status"]).toBeUndefined();
    expect(operation["x-idempotency"]).toBe("required");
    expect(operation["x-audit-action"]).toBe(MST_AUDIT_ACTION);
  });

  it.each([
    ["TemplateId", MST_TEMPLATE_IDS],
    ["AnswerRefusalCode", MST_REFUSAL_CODES],
    ["GatewayUnavailableCode", MST_UNAVAILABLE_CODES],
    ["OperationId", MST_OPERATIONS],
    ["AnswerNotice", MST_NOTICES],
    ["AnswerDecline", MST_DECLINES],
    ["SourceGap", MST_GAPS],
  ] as const)("%s equals the constants", (name, values) => {
    expect([...values].sort()).toEqual([...enumOf(name)].sort());
  });

  it("every namespace maps to an allowlisted read, at the version its contract has", () => {
    const contracts = allContracts();
    const CONTRACT_OF = { rex: "reorder-suggestions", rsl: "reorder-suggestions", lsl: "low-stock" } as const;
    for (const ns of Object.keys(CONTRACT_OF) as (keyof typeof CONTRACT_OF)[]) {
      expect(MST_OPERATIONS).toContain(NS_OPERATION[ns]);
      const source = contracts.find((c) => c.id.includes(CONTRACT_OF[ns]))!;
      expect((contractDocument(contracts, source.id) as { info: { version: string } }).info.version).toBe(NS_CONTRACT_VERSION[ns]);
    }
  });

  it("the unavailable codes are gateway fallback reasons, never the 404 reasons; the reads are GET-equivalent", () => {
    for (const code of MST_UNAVAILABLE_CODES) expect((AI_FALLBACK_REASONS as readonly string[]).includes(code)).toBe(true);
    expect(MST_UNAVAILABLE_CODES).not.toContain("not_authorized");
    expect(MST_UNAVAILABLE_CODES).not.toContain("store_out_of_scope");
    for (const op of MST_OPERATIONS) expect(op).toMatch(/^console(Get|List)/);
  });

  describe("the request schema agrees with the contract", () => {
    const base = { storeIds: [], locale: "en" };
    it.each<[string, Record<string, unknown>, boolean]>([
      ["a chip", { ...base, templateId: "ST-02" }, true],
      ["a question", { ...base, question: "What should I order?" }, true],
      ["both", { ...base, templateId: "ST-02", question: "What should I order?" }, true],
      ["a product at a store", { ...base, templateId: "ST-01", productId: PRODUCT, storeIds: [STORE] }, true],
      ["a smuggled tenant_id", { ...base, templateId: "ST-02", tenant_id: STORE }, false],
      ["an empty question", { ...base, question: "" }, false],
      ["a 501-char question", { ...base, question: "x".repeat(501) }, false],
      ["neither a chip nor a question", { ...base }, false],
      ["no storeIds", { locale: "en", templateId: "ST-02" }, false],
      ["two stores", { ...base, templateId: "ST-02", storeIds: [STORE, PRODUCT] }, false],
      ["an unknown template", { ...base, templateId: "ST-09" }, false],
      ["a product that is not a uuid", { ...base, templateId: "ST-01", storeIds: [STORE], productId: "P1" }, false],
      ["another locale", { ...base, templateId: "ST-02", locale: "fr" }, false],
    ])("%s", (_label, body, ok) => {
      expect(ManagerStockExplainRequestSchema.safeParse(body).success).toBe(ok);
      expect(validateStockRequest(body).valid).toBe(ok);
    });
  });

  describe("mapStockResult", () => {
    it("a declined preflight is the answer-family refusal", () => {
      const mapped = mapStockResult({ kind: "declined", decline: { code: "misconduct_attribution_not_supported" } } as never, null);
      expect(mapped).toEqual({ kind: "body", body: { kind: "refusal", family: "answer", code: "misconduct_attribution_not_supported" } });
      expect(validateStockResponse((mapped as { body: unknown }).body).errors).toBe("");
    });

    it("evidence_unavailable with a recorded not_found is the 404; else unavailable", () => {
      const failed = { kind: "fallback", reason: "evidence_unavailable" } as never;
      expect(mapStockResult(failed, "not_found")).toEqual({ kind: "not_found" });
      const mapped = mapStockResult(failed, null);
      expect(mapped).toEqual({ kind: "body", body: { kind: "unavailable", family: "gateway", code: "evidence_unavailable" } });
      expect(validateStockResponse((mapped as { body: unknown }).body).errors).toBe("");
    });

    it("not_authorized and store_out_of_scope are the non-disclosing 404; an unknown reason is a fault", () => {
      expect(mapStockResult({ kind: "fallback", reason: "not_authorized" } as never, null)).toEqual({ kind: "not_found" });
      expect(mapStockResult({ kind: "fallback", reason: "store_out_of_scope" } as never, null)).toEqual({ kind: "not_found" });
      expect(mapStockResult({ kind: "fallback", reason: "provider_error" } as never, null).kind).toBe("fault");
      expect(mapStockResult({ kind: "declined", decline: { code: "made_up" } } as never, null).kind).toBe("fault");
    });
  });
});
