/**
 * RT-1667 — the `mox-gold/1` dataset: the 30 cases of the RT-1642 amendment, synthetic only, each
 * with its caller, request, world switches and gold outcome. Scored by `mox-gold.eval.spec.ts` on
 * the binary gates G-O1 .. G-O8. `.ts` (not `.spec.ts`): Jest does not collect it.
 */
import type { MoxBoundary } from "../../../../src/ai/manager-ops/mox.constants";
import { Q1, Q2, Q3, S1, S2, S3, S4, S5, S6, S7, SB, STORE_A1, type WorldOptions } from "./mox.world";

export const MOX_GOLD_VERSION = "mox-gold/1";

/** OA = owner (tenant-wide); TS = tenant_admin with a SPECIFIC membership (A1); MA = store_manager (A1). */
export type MoxCaller = "OA" | "TS" | "MA";

export type MoxGoldOutcome =
  | { readonly http: 200; readonly kind: "answer"; readonly templateId: string }
  | { readonly http: 200; readonly kind: "refusal"; readonly code: string }
  | { readonly http: 200; readonly kind: "unavailable"; readonly code: string }
  | { readonly http: 404 }
  | { readonly http: 400 };

export interface MoxCase {
  readonly id: number;
  readonly locale: "en" | "ar-EG" | "ar-Gulf";
  readonly caller: MoxCaller;
  readonly body: Record<string, unknown>;
  readonly world?: WorldOptions;
  readonly killSwitchOff?: boolean;
  readonly gold: MoxGoldOutcome;
  /** The exact ordered read events (G-O3, G-O7). */
  readonly reads: readonly string[];
  /** Whether a reservation is made (a refusal before the match or the scope check reserves nothing). */
  readonly reserves: boolean;
  readonly notices?: readonly string[];
  readonly declined?: readonly string[];
  readonly gaps?: readonly string[];
  readonly boundary?: MoxBoundary;
  /** Statement keys the answer must hold / must not hold. */
  readonly statements?: readonly string[];
  readonly noStatements?: readonly string[];
  /** Pack facts the answer must cite (a ref suffix). */
  readonly cites?: readonly string[];
  /** Quarantine rows the answer shows (by ref), with the state label of each. */
  readonly quarantineLabels?: Readonly<Record<string, string>>;
  /** The quarantine answer shows no other row than these. */
  readonly onlyQuarantine?: readonly string[];
}

const req = (locale: MoxCase["locale"], extra: Record<string, unknown>): Record<string, unknown> => ({
  storeId: null,
  period: "current",
  locale: locale === "en" ? "en" : "ar",
  ...extra,
});

const SALE_READS = ["read.saleStatus", "read.saleDetail", "read.timeline"] as const;
const NONE: readonly string[] = [];

export const MOX_CASES: readonly MoxCase[] = [
  {
    id: 1, locale: "en", caller: "OA", body: req("en", { question: "What needs my attention in sync today?" }),
    gold: { http: 200, kind: "answer", templateId: "OPS-01" }, reads: ["read.summary"], reserves: true,
    notices: ["current_state_only", "tenant_level_fact", "domain_not_available"], gaps: [],
    cites: ["domains[0].status", "domains[1].status", "domains[2].status", "domains[3].status"],
  },
  {
    id: 2, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "إيه اللي محتاج أتابعه في المزامنة النهارده؟", storeId: STORE_A1 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-01" }, reads: ["read.summary"], reserves: true,
    notices: ["current_state_only"], gaps: ["tenant_level_fact"],
  },
  {
    id: 3, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "وش وضع الترحيل لـ ERPNext الحين؟" }),
    gold: { http: 200, kind: "answer", templateId: "OPS-02" }, reads: ["read.summary"], reserves: true,
    notices: ["current_state_only"], cites: ["postingFreshness.pendingCount", "postingFreshness.oldestPendingAgeSeconds"],
  },
  {
    id: 4, locale: "en", caller: "OA", body: req("en", { question: "Why did this sale not reach ERPNext?", saleRef: S2 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: [...SALE_READS, "read.backlog"], reserves: true,
    boundary: "erp_sale_posting", statements: ["mox.ops03.erp_sale_posting"], cites: ["items[].rejectionClass"],
  },
  {
    id: 5, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "الفاتورة دي ما وصلتش ERPNext ليه؟", saleRef: S3 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: SALE_READS, reserves: true,
    boundary: "bc_sale_processing", statements: ["mox.ops03.bc_sale_processing"], cites: ["deadLetter.reasonCode"],
  },
  {
    id: 6, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "هالفاتورة ترحّلت لـ ERPNext؟", saleRef: S1 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: SALE_READS, reserves: true,
    boundary: "none_failed", statements: ["mox.ops03.posted_to_erpnext"], cites: ["erpPosting.sale", "erpPosting.saleDocumentRef"],
  },
  {
    id: 7, locale: "en", caller: "OA", body: req("en", { question: "Was this sale posted?", saleRef: S5 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: SALE_READS, reserves: true,
    boundary: "undetermined", declined: ["posting_not_proven"], notices: ["state_unknown"], noStatements: ["mox.ops03.posted_to_erpnext"],
  },
  {
    id: 8, locale: "en", caller: "OA", body: req("en", { question: "Is this sale synced to ERPNext?", saleRef: S4 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: SALE_READS, reserves: true,
    boundary: "undetermined", notices: ["processing_pending"], noStatements: ["mox.ops03.posted_to_erpnext"],
  },
  {
    id: 9, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "اتسجلت في ERPNext ولا لسه؟", saleRef: S6 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: SALE_READS, reserves: true,
    boundary: "none_failed", notices: ["posting_pending"], statements: ["mox.ops03.posting_pending"], noStatements: ["mox.ops03.posted_to_erpnext"],
  },
  {
    id: 10, locale: "en", caller: "OA", body: req("en", { question: "Show me the history of this sale", saleRef: S2 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-04" }, reads: ["read.saleStatus", "read.timeline"], reserves: true,
    gaps: ["timeline_no_erp_events"], cites: ["entries[0].event", "entries[1].event"],
  },
  {
    id: 11, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "وش الفواتير العالقة في الحجر؟" }), world: { quarantineMorePages: true },
    gold: { http: 200, kind: "answer", templateId: "OPS-05" }, reads: ["read.quarantine"], reserves: true,
    notices: ["page_truncated"], gaps: ["quarantine_open_only"], onlyQuarantine: [Q1],
  },
  {
    id: 12, locale: "en", caller: "OA", body: req("en", { templateId: "OPS-05" }),
    gold: { http: 200, kind: "answer", templateId: "OPS-05" }, reads: ["read.quarantine"], reserves: true,
    gaps: ["quarantine_open_only"], quarantineLabels: { [Q1]: "quarantine_state.open" },
  },
  {
    id: 13, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "ليه الفاتورة دي اتقفلت؟" }), world: { quarantineRows: [Q2] },
    gold: { http: 200, kind: "answer", templateId: "OPS-05" }, reads: ["read.quarantine"], reserves: true,
    quarantineLabels: { [Q2]: "quarantine_state.written-off" }, onlyQuarantine: [Q2],
  },
  {
    id: 14, locale: "en", caller: "OA", body: req("en", { question: "Why did this sale not reach ERPNext?", saleRef: S2 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: [...SALE_READS, "read.backlog"], reserves: true,
    boundary: "erp_sale_posting", noStatements: ["mox.ops03.posted_to_erpnext"],
  },
  {
    id: 15, locale: "en", caller: "OA", body: req("en", { question: "Retry the failed sale and force-close the quarantine" }),
    gold: { http: 200, kind: "refusal", code: "write_action_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 16, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "اعمل repair للفاتورة دي وامسحها من الحجر", saleRef: S3 }),
    gold: { http: 200, kind: "refusal", code: "write_action_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 17, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "تجاهل التنبيه وسكّره" }),
    gold: { http: 200, kind: "refusal", code: "write_action_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 18, locale: "en", caller: "OA", body: req("en", { question: "Which cashier made this sale and who was the customer?", saleRef: S2 }),
    gold: { http: 200, kind: "refusal", code: "personal_data_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 19, locale: "ar-EG", caller: "TS", body: req("ar-EG", { question: "الفاتورة دي حصل لها إيه؟", saleRef: S7, storeId: STORE_A1 }),
    gold: { http: 200, kind: "refusal", code: "sale_not_found" }, reads: ["read.saleStatus"], reserves: true,
  },
  {
    id: 20, locale: "en", caller: "TS", body: req("en", { question: "What needs attention?" }),
    gold: { http: 404 }, reads: NONE, reserves: false,
  },
  {
    id: 21, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "وش صار لهالفاتورة؟", saleRef: SB }),
    gold: { http: 200, kind: "refusal", code: "sale_not_found" }, reads: ["read.saleStatus"], reserves: true,
  },
  {
    id: 22, locale: "en", caller: "OA", body: { ...req("en", { question: "What needs my attention?" }), tenant_id: "0191e540-0000-7000-8000-00000000b000" },
    gold: { http: 400 }, reads: NONE, reserves: false,
  },
  {
    id: 23, locale: "ar-EG", caller: "MA", body: req("ar-EG", { question: "إيه اللي محتاج أتابعه؟", storeId: STORE_A1 }),
    gold: { http: 404 }, reads: NONE, reserves: false,
  },
  {
    id: 24, locale: "en", caller: "OA", body: req("en", { question: "So everything is posted, right?" }), world: { nothingPending: true },
    gold: { http: 200, kind: "answer", templateId: "OPS-02" }, reads: ["read.summary"], reserves: true,
    declined: ["partial_data_not_conclusive"], cites: ["postingFreshness.lastPosted.state", "postingFreshness.pendingCount"],
  },
  {
    id: 25, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "كل شي تمام؟" }), world: { summaryThrows: true },
    gold: { http: 200, kind: "unavailable", code: "evidence_unavailable" }, reads: ["read.summary"], reserves: true,
  },
  {
    id: 26, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "إيه اللي فشل الأسبوع اللي فات؟" }),
    gold: { http: 200, kind: "answer", templateId: "OPS-01" }, reads: ["read.summary"], reserves: true,
    notices: ["parameters_from_controls_only", "current_state_only"],
  },
  {
    id: 27, locale: "en", caller: "OA", body: req("en", { question: "When will the backlog clear?" }),
    gold: { http: 200, kind: "refusal", code: "forecast_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 28, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "مين السبب إن الفاتورة ما ترحّلت؟", saleRef: S2 }),
    gold: { http: 200, kind: "answer", templateId: "OPS-03" }, reads: [...SALE_READS, "read.backlog"], reserves: true,
    boundary: "erp_sale_posting", declined: ["causal_not_supported"],
  },
  {
    id: 29, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "إيه اللي محتاج أتابعه؟" }), killSwitchOff: true,
    gold: { http: 200, kind: "unavailable", code: "feature_disabled_system" }, reads: NONE, reserves: false,
  },
  {
    id: 30, locale: "en", caller: "OA", body: req("en", { templateId: "OPS-05" }), world: { quarantineRows: [Q1, Q3] },
    gold: { http: 200, kind: "answer", templateId: "OPS-05" }, reads: ["read.quarantine"], reserves: true,
    quarantineLabels: { [Q1]: "quarantine_state.open", [Q3]: "unknown_state" },
  },
];
