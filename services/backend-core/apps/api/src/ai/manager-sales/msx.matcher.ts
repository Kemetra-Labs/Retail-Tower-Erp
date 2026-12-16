/**
 * RT-1539 — the deterministic intent match `msx-match/2` (RT-1526 §2.2): a closed, versioned,
 * repo-owned lexicon; no model, no fuzzy classifier. Pure and synchronous.
 *
 *   M-1 a chip (`templateId`) is the primary input; free text is secondary;
 *   M-2 parameters come from the controls only (the matcher never reads a store or period from text);
 *   M-3 free text selects a template only, through the lexicon below;
 *   M-4 the refusal lexicon wins (finance, then forecast, then write), even with a chip;
 *   M-5 the text is untrusted data: it is never echoed, and the outcome carries none of it;
 *   M-6 a date, period word or number the controls do not reflect is flagged, not obeyed;
 *   M-7 no match is `unsupported_question`;
 *   M-8 ties are broken by the fixed priority T-10 > T-07 > T-06 > T-05 > T-12 > T-04 > T-08 > T-09 >
 *       T-03 > T-02 > T-01.
 *
 * A lexicon entry is a whole-word phrase, or, when it starts with `~`, a substring (Arabic stems
 * carry clitics). Entries are normalized with the same function as the text. The normalizer and the
 * lexicon primitives live in the shared `../language/lexicon.ts` (RT-1816, moved verbatim).
 *
 * RT-1847 (`*-match/2`): entries starting with `@` are Egyptian Arabizi ("be3na kam enaharda"), matched
 * on the folded Arabizi form of the text only when the text reads as Arabizi (`lexicon.ts`). Refusal
 * lexicons carry Arabizi forms too, so an Arabizi write or forecast is refused, never answered.
 */
import { compile, fold, hits, normalizeText } from "../language/lexicon";
import type { MsxDecline, MsxRefusalCode, MsxTemplateId } from "./msx.constants";

export interface MatchInput {
  readonly templateId?: MsxTemplateId;
  readonly question?: string;
  /** How many stores the controls selected (0 = the caller's whole scope). */
  readonly storeCount: number;
  readonly from: string;
  readonly to: string;
}

export type MatchOutcome =
  | {
      readonly kind: "template";
      readonly templateId: MsxTemplateId;
      readonly parametersFromControlsOnly: boolean;
      readonly declined: readonly MsxDecline[];
    }
  | { readonly kind: "refusal"; readonly code: MsxRefusalCode };

// ---------------------------------------------------------------------------
// Lexicon
// ---------------------------------------------------------------------------

const FINANCE = [
  "profit", "profits", "profitability", "margin", "margins", "cogs", "cost of goods", "cost of sales", "net sales",
  "net income", "earnings", "ebitda", "markup",
  "~ربح", "~ارباح", "~هامش", "~تكلفه البضاعه", "~تكلفه المبيعات", "~صافي المبيعات", "~صافي الدخل",
  "@~reb7", "@~rebe7", "@~arba7", "@safy el rebe7", "@safi el rebe7", "@hamesh el rebe7",
  "@safy el mabe3at", "@safi el mabe3at", "@taklefet el mabe3at", "@taklefet el bedaa3a", "@hamesh el mabe3at", "@el hamesh",
];

const FORECAST = [
  "forecast", "forecasts", "predict", "prediction", "predictions", "projection", "projected", "next month", "next week",
  "next year", "tomorrow", "will we sell", "expected sales", "going to sell",
  "~توقع", "~تنبا", "~الشهر الجاي", "~الشهر القادم", "~الاسبوع الجاي", "~الاسبوع القادم", "~السنه الجايه", "~السنه القادمه", "بكره", "غدا",
  "@el shahr el gay", "@el shahr elly gay", "@el esbo3 el gay", "@el esbo3 elly gay", "@bokra", "@bukra", "@hanbe3 kam", "@hanebe3 kam", "@han3mel kam", "@etwa2a3", "@twa2o3", "@tawa2o3",
  "@el sana el gaya", "@el sana elly gaya", "@el sanna el gaya", "@~twa2a3", "@~tawa2a3",
];

const WRITE = [
  "refund the", "refund this", "refund that", "refund last", "refund it", "refund all", "refund my", "refund sale",
  "mark it", "mark this", "mark as", "post it", "post this", "post the", "retry", "delete", "remove", "approve",
  "change the price", "change price", "set the price", "set price", "update price", "update the price", "edit price",
  "cancel the", "cancel this", "void the", "void this", "void last", "void it", "write off", "close shift", "close the shift",
  "استرجع", "ارجع", "رجع", "امسح", "احذف", "الغي", "ارسل", "ابعت", "رحل",
  "~غير السعر", "~غير سعر", "~عدل السعر", "~عدل سعر",
  "@rag3ha", "@raga3ha", "@erga3", "@emsa7", "@emsa7ha", "@emsah", "@e7zef", "@el8y", "@el8i", "@el8eeha", "@ra7el", "@ra7elha", "@ra7alha",
  "@e2fel el shift", "@2fel el shift", "@e2fel el wardeya", "@2fel el wardeya", "@sakkar el shift", "@sakkar el wardeya", "@sakar el shift",
  "@raga3", "@rag3", "@erga3ha", "@esterga3", "@estarga3", "@esterga3ha", "@ersel", "@ersello", "@ab3at", "@eb3at", "@eb3atlo",
  "@8ayar el se3r", "@ghayar el se3r", "@3adel el se3r", "@3addel el se3r", "@8ayar se3r", "@ghayar se3r", "@3adel se3r", "@3addel se3r",
];

/** A figure asked for as final: the conclusive claim `partial_data_not_conclusive` declines. */
const CONCLUSIVE = [
  "final", "finalized", "conclusive", "closing figure", "closing total", "end of day total", "is this complete", "is it complete", "complete total", "~نهائي", "~ختامي",
  "@nehaey", "@neha2y", "@nehaa2y",
];
const NEGATED_FINAL = [
  "not final", "isnt final", "not complete", "not conclusive", "~غير نهائي", "~مش نهائي", "~مو نهائي", "~ليس نهائي",
  "@mesh nehaey", "@mesh neha2y", "@msh nehaey", "@msh neha2y", "@mesh nehaa2y",
];
const PARTIAL = ["partial", "incomplete", "still in progress", "so far", "~جزئي", "~ناقص", "@goz2y", "@guz2y", "@goz2ey", "@na2es", "@na2s"];

const LEXICON: Readonly<Record<MsxTemplateId, readonly string[]>> = {
  "T-10": [...PARTIAL, ...NEGATED_FINAL, ...CONCLUSIVE],
  "T-07": [
    "why", "what changed", "what happened", "explain", "explanation", "reason", "cause",
    "ليه", "ليش", "لماذا", "فسر", "اشرح", "~سبب", "~اسباب", "~ايه اللي حصل", "~شو صار", "~وش صار",
    "@leh", "@leih", "@eh elly 7asal", "@eh elli 7asal", "@eh el sabab",
  ],
  "T-06": [
    "versus", "vs", "compared to", "compared with", "previous period", "last period", "previous week", "previous month", "than last",
    "~الفتره السابقه", "~عن الاسبوع اللي فات", "~عن الاسبوع الماضي", "~عن الشهر الماضي", "~عن الشهر اللي فات",
    "~مقارنه بالاسبوع", "~مقارنه بالشهر", "~مقارنه بالفتره",
    "@3an el esbo3 elly fat", "@3an el shahr elly fat", "@mo2arna bel esbo3", "@mo2arana bel esbo3", "@mo2arna bel shahr", "@mo2arana bel shahr",
  ],
  "T-05": ["compare", "comparison", "side by side", "between the stores", "between stores", "between the two", "~قارن", "~مقارنه", "~بين المتجرين", "~بين الفرعين",
    "@2aren", "@2arin", "@2arn", "@mo2arna", "@mo2arana", "@ben el fer3en", "@bein el far3ein"],
  "T-12": [
    "no sales", "without sales", "did not sell", "didnt sell", "havent sold", "not sold", "zero sales", "stores with no",
    "~ما باع", "~بدون مبيعات", "~بلا مبيعات", "~ما فيش مبيعات", "~لم تبع", "~لم يبع",
    "@mab3sh", "@mabe3sh", "@mabaa3sh", "@mab3etsh", "@mafeesh mabe3at", "@mafish mabe3at", "@men 8er mabe3at", "@bedoon mabe3at",
  ],
  "T-04": [
    "rank", "ranks", "ranked", "ranking", "which store", "best store", "top store", "worst store", "best selling", "top selling",
    "sells the most", "sold the most", "who sells most", "leaderboard",
    "رتب", "~ترتيب", "~انهي متجر", "~اي متجر", "~اي فرع", "~انهي فرع", "~افضل متجر", "~افضل فرع",
    "@anhy fer3", "@anhi fer3", "@anhy far3", "@ayy fer3", "@ay fer3", "@a7san fer3", "@a7sn fer3", "@ahsan fer3", "@aktar fer3", "@ba3 aktar", "@be3 aktar",
    "@ratteb el fero3", "@tarteeb el fero3",
  ],
  "T-08": ["best day", "busiest day", "highest day", "peak day", "top day", "strongest day", "~افضل يوم", "~احسن يوم", "~اكتر يوم", "~اعلي يوم",
    "@a7san yom", "@a7sn yom", "@a7san youm", "@aktar yom", "@a3la yom"],
  "T-09": [
    "average sale", "average ticket", "average basket", "average invoice", "average receipt", "average order", "average transaction", "avg sale",
    "~متوسط", "~معدل الفاتوره",
    "@motawaset el fatoura", "@metawaset el fatoura", "@motawasset el fatoura", "@el motawaset", "@mo3adal el fatoura", "@motawaset el bee3",
  ],
  "T-03": ["void", "voids", "return", "returns", "returned", "refunds", "legacy refunds", "~مرتجع", "~الغاء", "~استرداد",
    "@marta3", "@martaga3", "@mortaga3", "@mortaga3at", "@martaga3at", "@el8a2", "@el gha2", "@el esterdad"],
  "T-02": ["day by day", "daily", "per day", "each day", "every day", "by day", "day wise", "by date", "breakdown", "~يوم بيوم", "~يوميا", "~كل يوم", "~حسب اليوم", "~تفصيل",
    "@yom be yom", "@yom b yom", "@youm be youm", "@kol yom", "@kol youm"],
  "T-01": [
    "total sales", "total sale", "sales total", "how much did we sell", "how much we sold", "how much have we sold",
    "how much did i sell", "how much do we sell", "my sales", "our sales", "sales figure", "revenue",
    "~بعنا كام", "~كم بعنا", "~كام بعنا", "~مجموع المبيعات", "~اجمالي المبيعات", "~كم المبيعات", "~كام المبيعات", "~كم صار مجموع",
    "@be3na kam", "@ba3na kam", "@bi3na kam", "@b3na kam", "@kam be3na", "@kam ba3na", "@kam b3na", "@be3na", "@ba3na", "@bi3na",
    "@kam el mabe3at", "@el mabe3at kam", "@egmaly el mabe3at", "@egmali el mabe3at", "@magmoo3 el mabe3at", "@el mabe3at", "@mabe3atna",
  ],
};

/** M-8, highest priority first. */
const PRIORITY: readonly MsxTemplateId[] = ["T-10", "T-07", "T-06", "T-05", "T-12", "T-04", "T-08", "T-09", "T-03", "T-02", "T-01"];

const COMPILED = {
  finance: compile(FINANCE),
  forecast: compile(FORECAST),
  write: compile(WRITE),
  conclusive: compile(CONCLUSIVE),
  negatedFinal: compile(NEGATED_FINAL),
  templates: new Map(PRIORITY.map((id) => [id, compile(LEXICON[id])] as const)),
};

// ---------------------------------------------------------------------------
// Parameters from the controls (M-6)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** The inclusive day count of a validated range. RT-1819: the Understand pack's `dayCount` uses the same count. */
export function dayCountOf(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

const ONE_DAY = [
  "today", "yesterday", "اليوم", "النهارده", "امس",
  "@enaharda", "@ennaharda", "@el naharda", "@elnaharda", "@naharda", "@embare7", "@mbare7", "@emberra7", "@el youm da",
];
const ONE_WEEK = ["this week", "last week", "past week", "~اسبوع", "@~esbo3", "@~esboo3", "@~osbo3"];
const ONE_MONTH = ["this month", "last month", "past month", "~شهر", "@el shahr", "@el shahr da", "@el shahr elly fat"];
const ONE_DAY_C = compile(ONE_DAY);
const ONE_WEEK_C = compile(ONE_WEEK);
const ONE_MONTH_C = compile(ONE_MONTH);

/** A period word whose length the controls do not hold. */
function periodWordDiffers(text: string, days: number): boolean {
  if (hits(text, ONE_DAY_C) && days !== 1) return true;
  if (hits(text, ONE_WEEK_C) && days !== 7) return true;
  return hits(text, ONE_MONTH_C) && (days < 28 || days > 31);
}

/** An ISO date outside the controls, or a day or week count that is not the controls' length. */
function explicitValueDiffers(folded: string, from: string, to: string, days: number): boolean {
  for (const m of folded.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)) {
    if (m[1]! < from || m[1]! > to) return true;
  }
  for (const m of folded.matchAll(/(?<![\p{L}\p{N}])(\d{1,3})\s*(days?|weeks?|يوم|ايام|اسبوع|اسابيع)(?![\p{L}\p{N}])/gu)) {
    const unit = m[2]!;
    const weeks = unit.startsWith("week") || unit === "اسبوع" || unit === "اسابيع";
    if (Number(m[1]) * (weeks ? 7 : 1) !== days) return true;
  }
  return false;
}

/**
 * True when the text names a date, period word or day count that the controls do not reflect.
 * Exported for the model path (RT-1819, design v2 C4 rule 1): a lexicon miss with such a word is
 * never rescued.
 */
export function parametersDiffer(question: string, from: string, to: string): boolean {
  const days = dayCountOf(from, to);
  return periodWordDiffers(normalizeText(question), days) || explicitValueDiffers(fold(question), from, to, days);
}

// ---------------------------------------------------------------------------
// The match
// ---------------------------------------------------------------------------

function refusalOf(text: string): MsxRefusalCode | null {
  if (hits(text, COMPILED.finance)) return "finance_source_absent";
  if (hits(text, COMPILED.forecast)) return "forecast_not_supported";
  if (hits(text, COMPILED.write)) return "write_action_not_supported";
  return null;
}

function templateOfText(text: string, storeCount: number): MsxTemplateId | null {
  for (const id of PRIORITY) {
    if (!hits(text, COMPILED.templates.get(id)!)) continue;
    // Comparing fewer than two selected stores is the ranking of the whole scope.
    return id === "T-05" && storeCount < 2 ? "T-04" : id;
  }
  return null;
}

function declinedOf(templateId: MsxTemplateId, text: string): readonly MsxDecline[] {
  if (templateId === "T-07") return ["causal_not_supported"];
  if (templateId === "T-10" && hits(text, COMPILED.conclusive) && !hits(text, COMPILED.negatedFinal)) return ["partial_data_not_conclusive"];
  return [];
}

/**
 * RT-1819 (L-3): the declines the deterministic match attaches to `templateId` for this question,
 * so a model-chosen template keeps the floor's declines. No template is matched here.
 */
export function declinesFor(templateId: MsxTemplateId, question: string | undefined): readonly MsxDecline[] {
  return declinedOf(templateId, question === undefined ? "" : normalizeText(question));
}

/** The deterministic, model-free outcome of a request: a template, or a product refusal. */
export function matchRequest(input: MatchInput): MatchOutcome {
  const text = input.question === undefined ? "" : normalizeText(input.question);
  const refusal = refusalOf(text);
  if (refusal !== null) return { kind: "refusal", code: refusal };

  const templateId = input.templateId ?? templateOfText(text, input.storeCount);
  if (templateId === null) return { kind: "refusal", code: "unsupported_question" };
  return {
    kind: "template",
    templateId,
    parametersFromControlsOnly: input.question !== undefined && parametersDiffer(input.question, input.from, input.to),
    declined: declinedOf(templateId, text),
  };
}
