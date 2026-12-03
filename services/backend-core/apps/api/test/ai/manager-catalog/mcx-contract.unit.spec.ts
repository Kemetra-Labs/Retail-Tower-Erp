/**
 * RT-1689 — the runtime against `ai-manager-catalog-explain.openapi` 1.0.0-draft: the operation is
 * served (no contract-only marker), the closed vocabularies in `mcx.constants.ts` equal the
 * contract's enums, the request schema agrees with the contract on accepted and refused bodies, and
 * `mapCatalogResult` turns every Gateway result into a contract body, the 404 or a fault.
 */
import { AI_FALLBACK_REASONS } from "../../../src/ai/gateway/ai-gateway.types";
import {
  MCX_AUDIT_ACTION,
  MCX_DECLINES,
  MCX_GAPS,
  MCX_NOTICES,
  MCX_OPERATIONS,
  MCX_REFUSAL_CODES,
  MCX_TEMPLATE_IDS,
  MCX_UNAVAILABLE_CODES,
  MCX_WRITE_SUBJECTS,
} from "../../../src/ai/manager-catalog/mcx.constants";
import { ManagerCatalogExplainRequestSchema, type McxRunParams } from "../../../src/ai/manager-catalog/mcx.request";
import { mapCatalogResult } from "../../../src/ai/manager-catalog/mcx.response";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { validateCatalogRequest, validateCatalogResponse } from "../eval/manager-catalog/mcx.schema";

type Schema = { enum?: string[] };
const doc = contractDocument(allContracts(), "ai-manager-catalog-explain.openapi") as {
  info: { version: string };
  paths: Record<string, { post: Record<string, unknown> }>;
  components: { schemas: Record<string, Schema> };
};
const enumOf = (name: string): string[] => doc.components.schemas[name]!.enum!;

const BATCH = "0191e540-0000-7000-8000-0000000000c1";
const STORE = "0191e540-0000-7000-8000-0000000000a1";
const params = (extra: Partial<McxRunParams>): McxRunParams => ({ storeIds: [], locale: "en", callerRole: "owner", ...extra });

describe("the runtime and the Manager Catalog contract", () => {
  it("is 1.0.0-draft and served: no contract-only marker, idempotency required, the audit action", () => {
    expect(doc.info.version).toBe("1.0.0-draft");
    const operation = doc.paths["/api/v1/ai/manager-catalog/explain"]!.post;
    expect(operation["operationId"]).toBe("consoleExplainCatalogQuality");
    expect(operation["x-runtime-status"]).toBeUndefined();
    expect(operation["x-idempotency"]).toBe("required");
    expect(operation["x-audit-action"]).toBe(MCX_AUDIT_ACTION);
  });

  it.each([
    ["TemplateId", MCX_TEMPLATE_IDS],
    ["AnswerRefusalCode", MCX_REFUSAL_CODES],
    ["WriteSubject", MCX_WRITE_SUBJECTS],
    ["GatewayUnavailableCode", MCX_UNAVAILABLE_CODES],
    ["OperationId", MCX_OPERATIONS],
    ["AnswerNotice", MCX_NOTICES],
    ["AnswerDecline", MCX_DECLINES],
    ["SourceGap", MCX_GAPS],
  ] as const)("%s equals the constants", (name, values) => {
    expect([...values].sort()).toEqual([...enumOf(name)].sort());
  });

  it("the unavailable codes are gateway fallback reasons, never the 404 reasons; the reads are GET-equivalent", () => {
    for (const code of MCX_UNAVAILABLE_CODES) expect((AI_FALLBACK_REASONS as readonly string[]).includes(code)).toBe(true);
    expect(MCX_UNAVAILABLE_CODES).not.toContain("not_authorized");
    expect(MCX_UNAVAILABLE_CODES).not.toContain("store_out_of_scope");
    for (const op of MCX_OPERATIONS) expect(op).toMatch(/^(console|tenantAdmin)?(Get|List|get|list)/);
  });

  describe("the request schema agrees with the contract", () => {
    const base = { storeIds: [], locale: "en" };
    it.each<[string, Record<string, unknown>, boolean]>([
      ["a chip", { ...base, templateId: "C-03" }, true],
      ["a question", { ...base, question: "unknown barcodes" }, true],
      ["a batch", { ...base, templateId: "C-01", batchId: BATCH }, true],
      ["the latest run", { ...base, templateId: "C-07", runId: "latest" }, true],
      ["a run id", { ...base, templateId: "C-07", runId: BATCH }, true],
      ["a period", { ...base, templateId: "C-05", from: "2026-11-01", to: "2026-11-30" }, true],
      ["stores", { ...base, templateId: "C-03", storeIds: [STORE] }, true],
      ["a smuggled tenant_id", { ...base, templateId: "C-03", tenant_id: STORE }, false],
      ["an empty question", { ...base, question: "" }, false],
      ["a 501-char question", { ...base, question: "x".repeat(501) }, false],
      ["neither a chip nor a question", { ...base }, false],
      ["no storeIds", { locale: "en", templateId: "C-03" }, false],
      ["an unknown template", { ...base, templateId: "C-10" }, false],
      ["a run that is not a uuid", { ...base, templateId: "C-07", runId: "newest" }, false],
      ["a bad date", { ...base, templateId: "C-05", from: "2026-11", to: "2026-11-30" }, false],
      ["another locale", { ...base, templateId: "C-03", locale: "fr" }, false],
    ])("%s", (_label, body, ok) => {
      expect(ManagerCatalogExplainRequestSchema.safeParse(body).success).toBe(ok);
      expect(validateCatalogRequest(body).valid).toBe(ok);
    });

    it.each<[string, Record<string, unknown>]>([
      ["from without to", { storeIds: [], locale: "en", templateId: "C-05", from: "2026-11-01" }],
      ["to before from", { storeIds: [], locale: "en", templateId: "C-05", from: "2026-11-30", to: "2026-11-01" }],
      ["a 32-day period", { storeIds: [], locale: "en", templateId: "C-05", from: "2026-11-01", to: "2026-12-02" }],
    ])("the runtime also refuses %s (a cross-field rule the schema cannot state)", (_label, body) => {
      expect(ManagerCatalogExplainRequestSchema.safeParse(body).success).toBe(false);
    });
  });

  describe("mapCatalogResult", () => {
    it("a declined preflight is the answer-family refusal", () => {
      const mapped = mapCatalogResult({ kind: "declined", decline: { code: "forecast_not_supported" } } as never, null, params({ question: "forecast" }));
      expect(mapped).toEqual({ kind: "body", body: { kind: "refusal", family: "answer", code: "forecast_not_supported" } });
      expect(validateCatalogResponse((mapped as { body: unknown }).body).valid).toBe(true);
    });

    it("a write refusal names its subject and the screens the caller's role can open", () => {
      const declined = { kind: "declined", decline: { code: "catalog_write_not_supported" } } as never;
      const owner = mapCatalogResult(declined, null, params({ question: "Publish it now", batchId: BATCH }));
      expect(owner).toEqual({
        kind: "body",
        body: { kind: "refusal", family: "answer", code: "catalog_write_not_supported", subject: "publish_import", links: [{ route: `/catalog/import/${BATCH}/review`, labelKey: "mcx.link.import_review" }] },
      });
      expect(validateCatalogResponse((owner as { body: unknown }).body).errors).toBe("");
      const manager = mapCatalogResult(declined, null, params({ question: "Publish it now", batchId: BATCH, callerRole: "store_manager" }));
      expect((manager as { body: { links: unknown[] } }).body.links).toEqual([]);
    });

    it("evidence_unavailable with a recorded import_not_current is that refusal; with not_found the 404; else unavailable", () => {
      const failed = { kind: "fallback", reason: "evidence_unavailable" } as never;
      expect(mapCatalogResult(failed, "import_not_current", params({ templateId: "C-02", batchId: BATCH }))).toEqual({
        kind: "body",
        body: { kind: "refusal", family: "answer", code: "import_not_current" },
      });
      expect(mapCatalogResult(failed, "not_found", params({ templateId: "C-02", batchId: BATCH }))).toEqual({ kind: "not_found" });
      expect(mapCatalogResult(failed, null, params({ templateId: "C-02", batchId: BATCH }))).toEqual({
        kind: "body",
        body: { kind: "unavailable", family: "gateway", code: "evidence_unavailable" },
      });
    });

    it("not_authorized and store_out_of_scope are the non-disclosing 404; an unknown reason is a fault", () => {
      const p = params({ templateId: "C-03" });
      expect(mapCatalogResult({ kind: "fallback", reason: "not_authorized" } as never, null, p)).toEqual({ kind: "not_found" });
      expect(mapCatalogResult({ kind: "fallback", reason: "store_out_of_scope" } as never, null, p)).toEqual({ kind: "not_found" });
      expect(mapCatalogResult({ kind: "fallback", reason: "provider_error" } as never, null, p).kind).toBe("fault");
      expect(mapCatalogResult({ kind: "declined", decline: { code: "made_up" } } as never, null, p).kind).toBe("fault");
    });
  });
});
