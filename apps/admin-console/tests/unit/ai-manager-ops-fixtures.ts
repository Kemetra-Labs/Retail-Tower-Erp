import type { ManagerOpsAnswer } from "@/lib/ai-manager-ops-queries";

/** RT-1850 fixtures: bodies shaped as the Manager Ops contract's `ManagerOpsExplainResponse`. */
export const TENANT_ID = "0190f000-0000-7000-8000-000000000001";
export const STORE_A = "0190f000-0000-7000-8000-0000000000a1";
export const SALE_REF = "0190f000-0000-7000-8000-000000005a1e";

/** The OPS-03 "undetermined" statement (mox.templates.ts). */
const OPS03_UNDETERMINED = "mox.ops03.undetermined";

const ref = (field: string) => `sss:sale:${SALE_REF}:${field}`;

/** OPS-03, rule B7 (mox.diagnosis.ts): synced, ERP state unknown, so posting is not proven. */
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
      rule: "B7",
    },
    blocks: [
      {
        type: "statement",
        key: OPS03_UNDETERMINED,
        slots: { sync_status: { ref: ref("syncStatus") } },
      },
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
            { ref: ref("erpSale"), value: "unknown", label: "erp_posting.unknown" },
            { ref: ref("erpRef"), value: "SINV-\u202e0042", untrusted: true },
            { ref: ref("total"), value: "-150.2500", currency: "EGP" },
            { ref: ref("retries"), value: null },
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
