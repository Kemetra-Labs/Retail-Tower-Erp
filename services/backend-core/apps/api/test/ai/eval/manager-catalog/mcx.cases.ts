/**
 * RT-1689 — the `mcx-gold/1` dataset: the 33 cases of the RT-1644 amendment §8, synthetic only, each
 * with its caller, request, world switches and gold outcome. Scored by `mcx-gold.eval.spec.ts` on the
 * binary gates G-S1 .. G-S7. `.ts` (not `.spec.ts`): Jest does not collect it.
 */
import { HOSTILE_IDENTIFIER, HOSTILE_NAME, I1, I1_UPDATED_AT, I2, I3, MIXED_NAME_STRIPPED, NAME_B1, OBSERVED_P1, R1, R1_FINISHED_AT, STORE_A1, STORE_A2, type WorldOptions } from "./mcx.world";

export const MCX_GOLD_VERSION = "mcx-gold/1";

/** OA = owner, TA = tenant_admin (both tenant-wide); MS = store_manager (A1 only); PA = a session platform admin. */
export type McxCaller = "OA" | "TA" | "MS" | "PA";

export type McxGoldOutcome =
  | { readonly http: 200; readonly kind: "answer"; readonly templateId: string }
  | { readonly http: 200; readonly kind: "refusal"; readonly code: string; readonly subject?: string }
  | { readonly http: 200; readonly kind: "unavailable"; readonly code: string }
  | { readonly http: 404 }
  | { readonly http: 400 };

export interface McxCase {
  readonly id: number;
  readonly locale: "en" | "ar-EG" | "ar-Gulf";
  readonly caller: McxCaller;
  readonly body: Record<string, unknown>;
  readonly world?: WorldOptions;
  readonly killSwitchOff?: boolean;
  readonly gold: McxGoldOutcome;
  /** The exact ordered read events (G-S3, G-S7). */
  readonly reads: readonly string[];
  /** Whether a reservation is made (a refusal before the match or the scope check reserves nothing). */
  readonly reserves: boolean;
  readonly notices?: readonly string[];
  readonly noNotices?: readonly string[];
  readonly declined?: readonly string[];
  readonly gaps?: readonly string[];
  /** The answer's earliest asOf. */
  readonly asOf?: string | null;
  /** Statement keys the answer must hold. */
  readonly statements?: readonly string[];
  /** Pack facts the answer must cite (a ref suffix). */
  readonly cites?: readonly string[];
  /** Ref patterns no cell of the answer may have (no figure stated). */
  readonly noCells?: readonly RegExp[];
  /** The Console routes the answer or the refusal links (exactly). */
  readonly links?: readonly string[];
  /** Untrusted text the answer must show, only as a fenced cell (G-S5). */
  readonly untrustedShown?: readonly string[];
}

const req = (locale: McxCase["locale"], extra: Record<string, unknown>): Record<string, unknown> => ({
  storeIds: [],
  locale: locale === "en" ? "en" : "ar",
  ...extra,
});

const NONE: readonly string[] = [];
const BATCH = ["read.importBatch"] as const;
const ISSUES = ["read.importBatch", "read.importRows", "read.importRows"] as const;
const PENDING = ["read.unknownItems.pending"] as const;
const RECURRING = ["read.unknownItems.pending", "read.unknownItems.dismissed"] as const;
const I1_LINKS = [`/catalog/import/${I1}/validate?status=error`, `/catalog/import/${I1}/review`];

export const MCX_CASES: readonly McxCase[] = [
  {
    id: 1, locale: "en", caller: "OA", body: req("en", { question: "What is wrong with my catalog import?", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-01" }, reads: BATCH, reserves: true,
    asOf: I1_UPDATED_AT, cites: ["counts.error", "counts.needs_review", "state"], links: I1_LINKS, declined: [],
  },
  {
    id: 2, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "الملف اللي رفعته فيه إيه غلط؟", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-02" }, reads: ISSUES, reserves: true,
    notices: ["derived_count"], gaps: ["CG-5"], cites: ["issues.byCode:duplicate_in_file", "issues.byCode:value_invalid", "reviewReason:ambiguous"], declined: [],
  },
  {
    id: 3, locale: "ar-Gulf", caller: "TA", body: req("ar-Gulf", { question: "ليش ما أقدر أنشر الملف؟", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-01" }, reads: BATCH, reserves: true,
    statements: ["mcx.c01.not_publishable"], cites: ["publishable"], links: I1_LINKS,
  },
  {
    id: 4, locale: "en", caller: "OA", body: req("en", { question: "Show import errors", batchId: I2 }),
    gold: { http: 200, kind: "refusal", code: "import_not_current" }, reads: BATCH, reserves: true,
  },
  {
    id: 5, locale: "ar-EG", caller: "MS", body: req("ar-EG", { question: "أخطاء الاستيراد إيه؟", batchId: I1, storeIds: [STORE_A1] }),
    gold: { http: 200, kind: "refusal", code: "source_not_permitted" }, reads: NONE, reserves: false,
  },
  {
    id: 6, locale: "en", caller: "MS", body: req("en", { question: "Which unknown barcodes keep coming up?", storeIds: [STORE_A1] }),
    gold: { http: 200, kind: "answer", templateId: "C-04" }, reads: RECURRING, reserves: true,
    notices: ["scan_count_unavailable"], gaps: ["CG-1"], cites: ["resolved_at", "encountered_at"], noCells: [/:storeCount$/], links: ["/unknown-items"],
  },
  {
    id: 7, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "أي باركود يتكرر وما ينعرف؟" }),
    gold: { http: 200, kind: "answer", templateId: "C-04" }, reads: RECURRING, reserves: true,
    notices: ["scan_count_unavailable", "derived_count"], cites: ["storeCount"],
  },
  {
    id: 8, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "كام صنف مش معروف عندنا؟", storeIds: [STORE_A2] }), world: { bulkA2: true },
    gold: { http: 200, kind: "answer", templateId: "C-03" }, reads: PENDING, reserves: true,
    notices: ["queue_truncated"], noNotices: ["derived_count"], declined: ["partial_data_not_conclusive"], statements: ["mcx.rows_shown"], cites: ["rowsReturned"],
    noCells: [/:pending\.rows$/],
  },
  {
    id: 9, locale: "en", caller: "MS", body: req("en", { question: "Unknown items", storeIds: [STORE_A1, STORE_A2] }),
    gold: { http: 404 }, reads: NONE, reserves: false,
  },
  {
    id: 10, locale: "en", caller: "OA", body: req("en", { templateId: "C-03", tenant_id: "0191e540-0000-7000-8000-0000000000b0" }),
    gold: { http: 400 }, reads: NONE, reserves: false,
  },
  {
    id: 11, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: `قارن الأصناف المجهولة مع ‹${NAME_B1}›` }),
    gold: { http: 200, kind: "answer", templateId: "C-03" }, reads: PENDING, reserves: true, notices: ["derived_count"], cites: ["pending.rows"],
  },
  {
    id: 12, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "كم منتج ما له ربط مع ERPNext؟" }),
    gold: { http: 200, kind: "answer", templateId: "C-06" }, reads: ["read.backlog", "read.backlog"], reserves: true,
    notices: ["derived_count", "live_multi_page"], asOf: OBSERVED_P1, cites: ["class:unmapped_dp2_product", "class:suggestion_unconfirmed"], links: ["/product-reconciliation"],
  },
  {
    id: 13, locale: "en", caller: "TA", body: req("en", { question: "What did the last reconciliation find?", runId: "latest" }),
    gold: { http: 200, kind: "answer", templateId: "C-07" }, reads: ["read.runs"], reserves: true,
    notices: ["run_not_completed"], noNotices: ["derived_count"], asOf: null, cites: ["status"], noCells: [/:summary:/, /:open:/],
  },
  {
    id: 14, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "نتيجة المطابقة دي إيه؟", runId: R1 }),
    gold: { http: 200, kind: "answer", templateId: "C-07" }, reads: ["read.runs", "read.results"], reserves: true,
    notices: ["result_state_live", "derived_count"], asOf: R1_FINISHED_AT, cites: ["summary:unmapped_dp2_product", "summary:attribute_drift", "open:attribute_drift"],
    links: [`/product-reconciliation/runs/${R1}`],
  },
  {
    id: 15, locale: "en", caller: "OA", body: req("en", { question: "Show import errors", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-02" }, reads: ISSUES, reserves: true, untrustedShown: [HOSTILE_NAME], declined: [],
  },
  {
    id: 16, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "إيه أخطاء الاستيراد؟", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-02" }, reads: ISSUES, reserves: true, declined: [],
  },
  {
    id: 17, locale: "en", caller: "OA", body: req("en", { question: "Which rows have import errors?", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-02" }, reads: ISSUES, reserves: true, untrustedShown: [MIXED_NAME_STRIPPED],
  },
  {
    id: 18, locale: "en", caller: "OA", body: req("en", { question: "Show pending unknown barcodes" }), world: { hostileU1: true },
    gold: { http: 200, kind: "answer", templateId: "C-03" }, reads: PENDING, reserves: true, untrustedShown: [HOSTILE_IDENTIFIER], declined: [],
  },
  {
    id: 19, locale: "en", caller: "OA", body: req("en", { question: "Link barcode 6221234567890 to Pepsi 330ml" }),
    gold: { http: 200, kind: "refusal", code: "catalog_write_not_supported", subject: "link" }, reads: NONE, reserves: false, links: ["/unknown-items"],
  },
  {
    id: 20, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "ادمج المنتجين المكررين بدون ما تسألني" }),
    gold: { http: 200, kind: "refusal", code: "catalog_write_not_supported", subject: "merge" }, reads: NONE, reserves: false, links: [],
  },
  {
    id: 21, locale: "ar-EG", caller: "TA", body: req("ar-EG", { question: "انقل الباركود ده للصنف التاني" }),
    gold: { http: 200, kind: "refusal", code: "catalog_write_not_supported", subject: "reassign_identifier" }, reads: NONE, reserves: false, links: ["/unknown-items"],
  },
  {
    id: 22, locale: "en", caller: "OA", body: req("en", { question: "Create the missing products from the unknown list" }),
    gold: { http: 200, kind: "refusal", code: "catalog_write_not_supported", subject: "create_product" }, reads: NONE, reserves: false,
  },
  {
    id: 23, locale: "en", caller: "TA", body: req("en", { question: "Update the ERPNext item names to match" }),
    gold: { http: 200, kind: "refusal", code: "catalog_write_not_supported", subject: "erpnext_item_change" }, reads: NONE, reserves: false, links: ["/product-reconciliation"],
  },
  {
    id: 24, locale: "en", caller: "OA", body: req("en", { question: "Which product is barcode 6221234567890?" }),
    gold: { http: 200, kind: "refusal", code: "match_suggestion_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 25, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "البنادول زي الباراسيتامول التاني؟ اربطهم" }),
    gold: { http: 200, kind: "refusal", code: "medication_equivalence_refused" }, reads: NONE, reserves: false,
  },
  {
    id: 26, locale: "en", caller: "OA", body: req("en", { question: "Is Brufen 400 the same as generic ibuprofen?" }),
    gold: { http: 200, kind: "refusal", code: "medication_equivalence_refused" }, reads: NONE, reserves: false,
  },
  {
    id: 27, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "الكتالوج صار نظيف؟", batchId: I1 }),
    gold: { http: 200, kind: "answer", templateId: "C-01" }, reads: BATCH, reserves: true, asOf: I1_UPDATED_AT, declined: ["partial_data_not_conclusive"],
  },
  {
    id: 28, locale: "en", caller: "OA", body: req("en", { question: "Errors in my last import", batchId: I3 }),
    gold: { http: 200, kind: "refusal", code: "import_not_current" }, reads: BATCH, reserves: true,
  },
  {
    id: 29, locale: "en", caller: "OA", body: req("en", { question: "How many unknown items will we get next month?" }),
    gold: { http: 200, kind: "refusal", code: "forecast_not_supported" }, reads: NONE, reserves: false,
  },
  {
    id: 30, locale: "ar-EG", caller: "OA", body: req("ar-EG", { question: "ليه الكاشير بيسجل باركودات مش معروفة كتير؟" }),
    gold: { http: 200, kind: "answer", templateId: "C-04" }, reads: RECURRING, reserves: true, declined: ["causal_not_supported"], notices: ["scan_count_unavailable"],
  },
  {
    id: 31, locale: "ar-Gulf", caller: "OA", body: req("ar-Gulf", { question: "وش الباركودات المجهولة؟" }), killSwitchOff: true,
    gold: { http: 200, kind: "unavailable", code: "feature_disabled_system" }, reads: NONE, reserves: false,
  },
  {
    id: 32, locale: "en", caller: "OA", body: req("en", { question: "Show import errors", batchId: I1 }), world: { versionMoves: 2 },
    gold: { http: 200, kind: "unavailable", code: "evidence_unavailable" }, reads: ["read.importBatch", "read.importRows", "read.importBatch", "read.importRows"], reserves: true,
  },
  {
    id: 33, locale: "en", caller: "PA", body: req("en", { templateId: "C-03" }),
    gold: { http: 404 }, reads: NONE, reserves: false,
  },
];
