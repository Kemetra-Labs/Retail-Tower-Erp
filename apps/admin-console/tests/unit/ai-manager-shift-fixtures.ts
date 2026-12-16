import type { ManagerShiftAnswer } from "@/lib/ai-manager-shift-queries";

/** RT-1849 fixtures: bodies shaped as the RT-1831 shift contract's `ManagerShiftExplainResponse`. */
export const TENANT_ID = "0190f000-0000-7000-8000-000000000001";
export const STORE_A = "0190f000-0000-7000-8000-0000000000a1";
export const STORE_B = "0190f000-0000-7000-8000-0000000000b2";
export const SHIFT_ID = "0190f000-0000-7000-8000-00000000c105";
export const REQUEST_ID = "0190f000-0000-7000-8000-00000000e154";

export const STORES = [
  { id: STORE_A, name: "Maadi", timezone: "Africa/Cairo" },
  { id: STORE_B, name: "Nasr City", timezone: "Asia/Dubai" },
];

/** The T-S1 shortage statement (msh.templates.ts). */
const TS1_SHORTAGE = "msh.ts1.variance.shortage";

const ref = (field: string) => `shd:${STORE_A}:${field}`;

/** T-S1 one close: a shortage statement and one row of the close's recorded figures. */
export function shiftAnswerBody(over: Partial<ManagerShiftAnswer> = {}): ManagerShiftAnswer {
  return {
    kind: "answer",
    templateId: "T-S1",
    templateVersion: "msh-templates/1",
    outputSchemaId: "manager_shift.answer/1",
    asOf: null,
    sources: [
      {
        operationId: "consoleGetShiftClose",
        contractVersion: "1.0.0",
        completeness: "received_only",
        asOf: null,
        readAt: "2026-12-15T18:00:00Z",
        complete: true,
        pagesRead: 1,
        rowsReturned: 1,
      },
    ],
    blocks: [
      {
        type: "statement",
        key: TS1_SHORTAGE,
        slots: { variance: { ref: ref("variance") } },
      },
      {
        type: "table",
        columns: ["store", "variance", "variance_direction", "counted_cash", "sale_count"],
        rows: [
          [
            { ref: ref("storeId"), value: STORE_A },
            { ref: ref("variance"), value: "-12.5000" },
            {
              ref: ref("varianceDirection"),
              value: "shortage",
              label: "variance_direction.shortage",
            },
            { ref: ref("countedCash"), value: null },
            { ref: ref("saleCount"), value: 37 },
          ],
        ],
      },
    ],
    citations: [
      { ref: ref("storeId"), operationId: "consoleGetShiftClose", fieldPath: "$.storeId" },
      { ref: ref("variance"), operationId: "consoleGetShiftClose", fieldPath: "$.variance" },
      {
        ref: ref("varianceDirection"),
        operationId: "consoleGetShiftClose",
        fieldPath: "$.varianceDirection",
      },
      { ref: ref("countedCash"), operationId: "consoleGetShiftClose", fieldPath: "$.countedCash" },
      { ref: ref("saleCount"), operationId: "consoleGetShiftClose", fieldPath: "$.saleCount" },
    ],
    notices: ["received_only", "close_may_be_pending"],
    declined: ["person_not_named"],
    gaps: ["SG-1"],
    ledger: {
      routeKey: "deterministic_no_model",
      routing_tier: 0,
      task_class: "manager_shift_deterministic_answer",
      classifier_version: "msh-match/2",
      catalogue_version: "msh-templates/1",
      latency_ms: 4,
    },
    ...over,
  };
}

export const shiftRefusalBody = (code: string) => ({ kind: "refusal", family: "answer", code });
export const shiftUnavailableBody = (code: string) => ({
  kind: "unavailable",
  family: "gateway",
  code,
});
export const apiError = (code: string) => ({
  error: { code, message: "x", request_id: REQUEST_ID },
});
