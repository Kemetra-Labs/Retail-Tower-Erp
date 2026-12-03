/**
 * RT-1689 — the deterministic intent match `mcx-match/1` of Manager Catalog Quality: a closed,
 * versioned, repo-owned lexicon (en, ar-EG, ar-Gulf); no model, no fuzzy classifier. Pure and
 * synchronous. The text is normalized exactly as `msx-match/1` does (`normalizeText`, reused), and the
 * lexicons are compiled and matched with the same helpers.
 *
 *   M-1 a chip (`templateId`) is the primary input; free text is secondary;
 *   M-2 parameters come from the controls and the page route only (stores, batch, run, period); a
 *       period word is flagged (`parameters_from_controls_only`), never obeyed;
 *   M-3 one outcome per input, in the amendment's refusal priority, even with a chip: medication
 *       equivalence > catalog write (imperative forms only, so "why can't I publish" stays a question)
 *       > match suggestion > finance > forecast > source role > template;
 *   M-4 the text is untrusted data: it is never echoed, and the outcome carries none of it;
 *   M-5 no match is `unsupported_question`; C-01 / C-02 without a batch is `batch_selection_required`
 *       (CG-4: no batch list exists); C-05 without a period is `unsupported_question`;
 *   M-6 ties are broken by the fixed priority C-09 > C-08 > C-07 > C-06 > C-02 > C-01 > C-05 > C-04 > C-03;
 *   M-7 declines inside an answer: a causal "why do cashiers ..." question (`causal_not_supported`) and a
 *       conclusive "is my catalog clean now?" (`partial_data_not_conclusive`).
 *
 * An entry is a whole-word phrase, or, when it starts with `~`, a substring (Arabic stems carry
 * clitics). Entries are normalized with the same function as the text. The medication rule is lexical
 * only (the catalog has no medication flag, R-6), so it applies to every product.
 */
import { compile, hits, normalizeText } from "../manager-sales/msx.matcher";
import type { McxDecline, McxRefusalCode, McxRole, McxTemplateId, McxWriteSubject } from "./mcx.constants";
import { canRead, contextSources, TEMPLATE_SOURCE } from "./mcx.access";

export interface McxMatchInput {
  readonly templateId?: McxTemplateId | undefined;
  readonly question?: string | undefined;
  readonly callerRole: McxRole;
  readonly batchId?: string | undefined;
  readonly runId?: string | undefined;
  readonly from?: string | undefined;
}

export type McxMatchOutcome =
  | {
      readonly kind: "template";
      readonly templateId: McxTemplateId;
      readonly parametersFromControlsOnly: boolean;
      readonly declined: readonly McxDecline[];
    }
  | { readonly kind: "refusal"; readonly code: McxRefusalCode; readonly subject?: McxWriteSubject };

// ---------------------------------------------------------------------------
// Lexicon
// ---------------------------------------------------------------------------

const MEDICATION = [
  "same as", "equivalent", "equivalents", "generic", "substitute", "substitutes", "instead of", "interchangeable",
  "~بديل", "~مثيل", "~نفس الماده الفعاله", "~مكافئ", "~زي ال",
];

/** Imperative write requests, by the subject the refusal names. */
const WRITE: Readonly<Record<McxWriteSubject, readonly string[]>> = {
  link: ["link barcode", "link this", "link the", "link it", "link them", "link all", "~اربط"],
  create_product: ["create the", "create a product", "create product", "create products", "create missing", "~انشئ منتج", "~انشئ الاصناف", "~اعمل منتج", "~ضيف الاصناف"],
  dismiss: ["dismiss", "delete", "remove the", "~امسح", "~احذف", "~تجاهل الباركود"],
  resolve_row: ["resolve the row", "resolve this row", "resolve the rows", "fix the rows", "~حل الصف"],
  merge: ["merge", "~ادمج"],
  reassign_identifier: ["move the barcode", "move this barcode", "reassign", "change the barcode", "~انقل الباركود", "~غير الباركود"],
  erpnext_item_change: ["update the erpnext", "change the erpnext", "rename the erpnext", "edit the erpnext", "~عدل صنف erpnext", "~غير صنف erpnext"],
  repair_mapping: ["repair", "fix the mapping", "map it", "map them", "map the", "confirm the mapping", "confirm the suggestion"],
  run_reconciliation: ["run reconciliation", "run a reconciliation", "start reconciliation", "trigger", "rerun", "~شغل المطابقه", "~اعمل مطابقه"],
  publish_import: ["publish it", "publish this", "publish the", "publish now", "~انشره", "~انشر دلوقتي", "~انشر الحين"],
};

const MATCH_SUGGESTION = [
  "which product is", "what product is", "which product should", "which should i link", "what is this barcode", "suggest a product",
  "best match", "~انهي صنف", "~اي منتج هذا", "~ده صنف ايه", "~وش المنتج", "~يطابق انهي",
];

const FINANCE = ["profit", "profits", "margin", "margins", "revenue", "cogs", "cost of goods", "~ارباح", "~الربح", "~هامش"];

const FORECAST = [
  "will we get", "next month", "next week", "forecast", "predict", "how many will",
  "~الشهر الجاي", "~الاسبوع الجاي", "~الشهر القادم", "~هيجيلنا", "~راح يجي", "~توقع",
];

const CAUSAL = ["why do cashiers", "why does the cashier", "why are cashiers", "who is to blame", "whose fault", "~ليه الكاشير", "~ليش الكاشير", "~مين السبب", "~غلطه مين"];

/** "Is my catalog clean now?": `partial_data_not_conclusive` declines it, the facts stay. */
const CONCLUSIVE = ["is my catalog clean", "catalog clean", "all clean", "everything fixed", "all fixed", "~نظيف", "~نضيف", "~كله تمام", "~كل شي تمام"];

/** A period the controls hold (C-05 `from` / `to`) or no period at all: flagged, never obeyed. */
const OTHER_PERIOD = ["yesterday", "last week", "last month", "this week", "this month", "~الاسبوع اللي فات", "~الشهر اللي فات", "امبارح", "امس"];

const LEXICON: Readonly<Record<McxTemplateId, readonly string[]>> = {
  "C-09": ["where do i fix", "where to fix", "where can i fix", "how do i fix", "~فين اصلح", "~اصلحها فين", "~اصلحه فين", "~وين اصلح", "~وين اعدل", "~اعدلها فين"],
  "C-08": ["up to date", "how fresh", "how old is this", "last updated", "~محدث", "~اخر تحديث", "~البيانات دي قديمه"],
  "C-07": [
    "reconciliation results", "last reconciliation", "reconciliation find", "reconciliation run", "run findings",
    "~نتيجه المطابقه", "~نتايج المطابقه", "~اخر مطابقه",
  ],
  "C-06": ["unmapped products", "unmapped", "not mapped", "mapping backlog", "~مش متربطه", "~ما له ربط", "~مالها ربط", "~غير مربوط", "~مش مربوط"],
  "C-02": ["import errors", "errors in my", "errors in the import", "issue breakdown", "what errors", "~فيه ايه غلط", "~اخطاء الاستيراد", "~الاخطاء في ملف الاستيراد", "~وش الاخطاء"],
  "C-01": ["catalog import", "import status", "why cant i publish", "can i publish", "my import", "is my catalog clean", "catalog clean", "~ما اقدر انشر", "~مش قادر انشر", "~حاله الاستيراد", "~الكتالوج"],
  "C-05": ["new unknown", "new barcodes", "first seen", "first captured", "~الجديده", "~جديده", "~اول مره"],
  "C-04": ["keeps coming up", "keep coming up", "keeps showing up", "recurring", "repeated", "~يتكرر", "~بتتكرر", "~تتكرر", "~متكرر", "~كتير"],
  "C-03": [
    "unknown barcodes", "unknown barcode", "unknown items", "unknown item", "unknown products", "pending unknown",
    "~مش معروف", "~المجهوله", "~ما ينعرف", "~غير معروف",
  ],
};

/** M-6, highest priority first. */
const PRIORITY: readonly McxTemplateId[] = ["C-09", "C-08", "C-07", "C-06", "C-02", "C-01", "C-05", "C-04", "C-03"];

const TEMPLATES = new Map(PRIORITY.map((id) => [id, compile(LEXICON[id])] as const));
const WRITES = (Object.keys(WRITE) as McxWriteSubject[]).map((subject) => [subject, compile(WRITE[subject])] as const);
const REFUSING = { medication: compile(MEDICATION), match: compile(MATCH_SUGGESTION), finance: compile(FINANCE), forecast: compile(FORECAST) };
const FLAGS = { period: compile(OTHER_PERIOD), causal: compile(CAUSAL), conclusive: compile(CONCLUSIVE) };

type Refusal = Extract<McxMatchOutcome, { kind: "refusal" }>;

/** The lexical refusals, in priority order (they win even over a chip). */
function lexicalRefusalOf(text: string): Refusal | null {
  if (text.length === 0) return null;
  if (hits(text, REFUSING.medication)) return { kind: "refusal", code: "medication_equivalence_refused" };
  const write = WRITES.find(([, lexicon]) => hits(text, lexicon));
  if (write !== undefined) return { kind: "refusal", code: "catalog_write_not_supported", subject: write[0] };
  if (hits(text, REFUSING.match)) return { kind: "refusal", code: "match_suggestion_not_supported" };
  if (hits(text, REFUSING.finance)) return { kind: "refusal", code: "finance_source_absent" };
  if (hits(text, REFUSING.forecast)) return { kind: "refusal", code: "forecast_not_supported" };
  return null;
}

function templateOfText(text: string): McxTemplateId | null {
  for (const id of PRIORITY) if (hits(text, TEMPLATES.get(id)!)) return id;
  return null;
}

/** The source-role and parameter refusals of a selected template. */
function templateRefusalOf(templateId: McxTemplateId, input: McxMatchInput): Refusal | null {
  const source = TEMPLATE_SOURCE[templateId];
  // C-09 offers only the links the role can open; C-08 reads every source of its context.
  const sources = source !== undefined ? [source] : templateId === "C-08" ? contextSources(input) : [];
  if (!sources.every((s) => canRead(input.callerRole, s))) return { kind: "refusal", code: "source_not_permitted" };
  if ((templateId === "C-01" || templateId === "C-02") && input.batchId === undefined) return { kind: "refusal", code: "batch_selection_required" };
  if (templateId === "C-05" && input.from === undefined) return { kind: "refusal", code: "unsupported_question" };
  return null;
}

/** The deterministic, model-free outcome of a request: a template, or a product refusal. */
export function matchCatalogRequest(input: McxMatchInput): McxMatchOutcome {
  const text = input.question === undefined ? "" : normalizeText(input.question);
  const lexical = lexicalRefusalOf(text);
  if (lexical !== null) return lexical;

  const templateId = input.templateId ?? templateOfText(text);
  if (templateId === null) return { kind: "refusal", code: "unsupported_question" };
  const refusal = templateRefusalOf(templateId, input);
  if (refusal !== null) return refusal;

  const declined: McxDecline[] = [];
  if (hits(text, FLAGS.causal)) declined.push("causal_not_supported");
  if (hits(text, FLAGS.conclusive)) declined.push("partial_data_not_conclusive");
  return { kind: "template", templateId, parametersFromControlsOnly: text.length > 0 && hits(text, FLAGS.period), declined };
}
