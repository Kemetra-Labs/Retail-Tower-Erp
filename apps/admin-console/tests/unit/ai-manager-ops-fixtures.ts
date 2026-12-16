import type { ManagerOpsAnswer } from "@/lib/ai-manager-ops-queries";

/** RT-1850 fixtures: bodies shaped as the Manager Ops contract's `ManagerOpsExplainResponse`. */
export const TENANT_ID = "0190f000-0000-7000-8000-000000000001";
export const STORE_A = "0190f000-0000-7000-8000-0000000000a1";
export const SALE_REF = "0190f000-0000-7000-8000-000000005a1e";

/** The OPS-03 "posting pending" statement (mox.templates.ts). */
const OPS03_PENDING = "mox.ops03.posting_pending";

const ref = (field: string) => `sss:sale:${SALE_REF}:${field}`;

/** OPS-03: the diagnosis, a statement and one row of the sale's sync figures. */
export function opsAnswerBody(over: Partial<ManagerOpsAnswer> = {}): ManagerOpsAnswer {
  return {
    kind: "answer",
    templateId: "OPS-03",
    templateVersion: "mox-templates/1",
    outputSchemaId: "manager_ops.answer/1",
    sources: [
      {
        operationId: "consoleGetSaleSyncStatus",
        contractVersion: "1.0.0",
        asOf: null,
        readAt: "2026-12-16T08:00:00Z",
        completeness: "read_time_only",
      },
    ],
    diagnosis: {
      syncState: "synced",
      erpPostingState: "unknown",
      firstFailingBoundary: "undetermined",
      rule: "U1",
    },
    blocks: [
      { type: "statement", key: OPS03_PENDING, slots: { sync_status: { ref: ref("syncStatus") } } },
      {
        type: "table",
        columns: [
          "sync_status",
          "erp_sale_state",
          "erp_sale_document_ref",
          "pos_total",
          "retry_count",
        ],
        rows: [
          [
            { ref: ref("syncStatus"), value: "synced", label: "sync_status.synced" },
            { ref: ref("erpSale"), value: null },
            { ref: ref("erpRef"), value: "SINV-‮0042", untrusted: true },
            { ref: ref("total"), value: "-150.2500", currency: "EGP" },
            { ref: ref("retries"), value: 3 },
          ],
        ],
      },
    ],
    citations: [
      {
        ref: ref("syncStatus"),
        operationId: "consoleGetSaleSyncStatus",
        fieldPath: "$.syncStatus",
      },
      {
        ref: ref("erpSale"),
        operationId: "consoleGetSaleSyncStatus",
        fieldPath: "$.erp.sale.state",
      },
      {
        ref: ref("erpRef"),
        operationId: "consoleGetSaleSyncStatus",
        fieldPath: "$.erp.sale.documentRef",
      },
      { ref: ref("total"), operationId: "consoleGetSale", fieldPath: "$.posTotal" },
      { ref: ref("retries"), operationId: "consoleGetSaleSyncStatus", fieldPath: "$.retryCount" },
    ],
    notices: ["current_state_only", "state_unknown"],
    declined: ["posting_not_proven"],
    gaps: ["backlog_no_match"],
    ledger: {
      routeKey: "deterministic_no_model",
      routing_tier: 0,
      task_class: "manager_ops_deterministic_answer",
      classifier_version: "mox-match/2",
      catalogue_version: "mox-templates/1",
      latency_ms: 12,
    },
    ...over,
  };
}

export function opsRefusalBody(code: string) {
  return { kind: "refusal", family: "answer", code };
}
