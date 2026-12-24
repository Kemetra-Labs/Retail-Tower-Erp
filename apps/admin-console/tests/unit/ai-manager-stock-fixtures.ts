import type { ManagerStockAnswer } from "@/lib/ai-manager-stock-queries";

/** RTV-64 fixtures: bodies shaped as the Manager Stock contract's `ManagerStockExplainResponse`. */
export const TENANT_ID = "0190f000-0000-7000-8000-000000000001";
export const STORE_A = "0190f000-0000-7000-8000-0000000000a1";
export const PRODUCT_ID = "0190f000-0000-7000-8000-0000000000c1";
const AS_OF = "2026-12-23T08:00:00Z";
const NAME = "Panadol\u202E Extra";

const ref = (row: string, field: string) => `rsl:product:${row}:${field}`;
const cell = (row: string, field: string, value: string | number | null, extra: object = {}) => ({
  ref: ref(row, field),
  value,
  ...extra,
});

/** ST-02: one product to reorder, and one whose figure cannot be relied on. */
export function stockAnswerBody(over: Partial<ManagerStockAnswer> = {}): ManagerStockAnswer {
  return {
    kind: "answer",
    templateId: "ST-02",
    templateVersion: "mst-templates/1",
    outputSchemaId: "manager_stock.answer/1",
    asOf: AS_OF,
    sources: [
      {
        operationId: "consoleListReorderSuggestions",
        contractVersion: "1.2.0-draft",
        asOf: AS_OF,
        readAt: AS_OF,
        complete: false,
        pagesRead: 1,
        rowsReturned: 2,
      },
    ],
    blocks: [
      { type: "statement", key: "mst.st02.to_reorder", slots: {} },
      {
        type: "table",
        columns: ["product", "store", "on_hand", "days_left", "suggested"],
        rows: [
          [
            cell("a", "productName", NAME, { untrusted: true }),
            cell("a", "storeId", STORE_A),
            cell("a", "onHand", "12.5000"),
            cell("a", "daysOfCover", "3.0"),
            cell("a", "suggestedQuantity", "40.0000"),
          ],
        ],
      },
      { type: "statement", key: "mst.st02.cannot_say", slots: {} },
      {
        type: "table",
        columns: ["product", "store", "on_hand", "days_left", "reason", "last_counted_at"],
        rows: [
          [
            cell("b", "productName", "Brufen", { untrusted: true }),
            cell("b", "storeId", STORE_A),
            cell("b", "onHand", null),
            cell("b", "daysOfCover", null),
            cell("b", "trust.reason", "never_counted", { label: "trust_reason.never_counted" }),
            cell("b", "trust.lastCountedAt", null),
          ],
        ],
      },
    ],
    citations: [],
    notices: ["received_only", "figure_not_trusted", "truncated_list"],
    declined: ["partial_data_not_conclusive"],
    gaps: ["terminals_may_hold_unsent_sales"],
    ledger: {
      routeKey: "deterministic_no_model",
      routing_tier: 0,
      task_class: "manager_stock_deterministic_answer",
      classifier_version: "mst-match/1",
      catalogue_version: "mst-templates/1",
      latency_ms: 3,
    },
    ...over,
  };
}
