import type { ManagerCatalogAnswer } from "@/lib/ai-manager-catalog-queries";

/** RTV-56 fixtures: bodies shaped as the Manager Catalog contract's `ManagerCatalogExplainResponse`. */
export const TENANT_ID = "0190f000-0000-7000-8000-000000000001";
export const STORE_A = "0190f000-0000-7000-8000-0000000000a1";
export const BATCH_ID = "0190f000-0000-7000-8000-0000000000ba";
const BARCODE = "6221\u202E0001";

const ref = (field: string) => `ui:tenant:${TENANT_ID}:${field}`;

/** C-04: the unknown barcodes that keep coming back, with the screen to fix them on. */
export function catalogAnswerBody(over: Partial<ManagerCatalogAnswer> = {}): ManagerCatalogAnswer {
  return {
    kind: "answer",
    templateId: "C-04",
    templateVersion: "mcx-templates/1",
    outputSchemaId: "manager_catalog.answer/1",
    asOf: "2026-12-23T08:00:00Z",
    sources: [
      {
        operationId: "tenantAdminListUnknownItems",
        contractVersion: "1.0.0",
        asOf: "2026-12-23T08:00:00Z",
        readAt: "2026-12-23T08:00:00Z",
        complete: false,
        pagesRead: 1,
        rowsReturned: 1,
      },
    ],
    blocks: [
      {
        type: "table",
        columns: ["store", "identifier_value", "pending_rows", "encountered_at"],
        rows: [
          [
            { ref: ref("store"), value: STORE_A },
            { ref: ref("identifier"), value: BARCODE, untrusted: true },
            { ref: ref("count"), value: null },
            { ref: ref("seen"), value: "2026-12-22T10:00:00Z" },
          ],
        ],
      },
    ],
    citations: [],
    links: [
      {
        ref: "link:unknown_items:all",
        route: "/unknown-items",
        labelKey: "mcx.link.unknown_items",
      },
      { ref: "link:evil:all", route: "/settings", labelKey: "mcx.link.unknown_items" },
    ],
    notices: ["queue_truncated"],
    declined: [],
    gaps: ["CG-1"],
    ledger: {
      routeKey: "deterministic_no_model",
      routing_tier: 0,
      task_class: "explain",
      classifier_version: "1",
      catalogue_version: "1",
      latency_ms: 3,
    },
    ...over,
  } as ManagerCatalogAnswer;
}

export function catalogRefusalBody(code: string) {
  return {
    kind: "refusal",
    code,
    links: [
      {
        ref: "link:recon_backlog:all",
        route: "/product-reconciliation",
        labelKey: "mcx.link.recon_backlog",
      },
    ],
  };
}
