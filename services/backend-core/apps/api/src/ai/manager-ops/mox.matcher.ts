/**
 * RT-1667 — the deterministic intent match `mox-match/2` of the Manager Ops sync doctor: a closed,
 * versioned, repo-owned lexicon; no model, no fuzzy classifier. Pure and synchronous. The text is
 * normalized exactly as `msx-match/2` does (`normalizeText`, reused).
 *
 *   M-1 a chip (`templateId`) is the primary input; free text is secondary;
 *   M-2 parameters come from the controls only (store, sale, period); a past-period word is flagged
 *       (`parameters_from_controls_only`), never obeyed, and alone selects OPS-01;
 *   M-3 the refusal lexicons win, in this order, even with a chip: write (imperative forms only, so
 *       "was the retry done?" stays a question; the sales lexicon's bare `retry` is NOT copied),
 *       personal data (names), forecast;
 *   M-4 the text is untrusted data: it is never echoed, and the outcome carries none of it;
 *   M-5 no match is `unsupported_question`; OPS-03 / OPS-04 without a sale is
 *       `sale_selection_required` (the panel asks the caller to choose a sale; nothing is read);
 *   M-6 ties are broken by the fixed priority OPS-06 > OPS-03 > OPS-04 > OPS-05 > OPS-02 > OPS-01;
 *   M-7 declines inside an answer: a causal "who is to blame" question (`causal_not_supported`) and a
 *       conclusive "so everything is posted" claim (`partial_data_not_conclusive`).
 *
 * An entry is a whole-word phrase, or, when it starts with `~`, a substring (Arabic stems carry
 * clitics). Entries are normalized with the same function as the text.
 *
 * Deviations from the RT-1642 amendment lexicon (minimal, each needed by a `mox-gold/1` case): the
 * ar-EG «محتاج أتابع» is a stem (the text has «أتابعه»); added OPS-01 «إيه اللي فشل» / "what failed"
 * (case 26) and «كل شي تمام» (case 25); OPS-02 «وضع الترحيل» (case 3) and the conclusive phrases
 * (case 24); OPS-03 «اتسجلت في ERPNext» (case 9) and the English "was this sale posted" / "synced to
 * ERPNext" forms (cases 7, 8); OPS-04 «حصل لها إيه» and the stem «وش صار» (cases 19, 21); OPS-05
 * «اتقفلت» (case 13); the names lexicon is «مين اللي», never a bare «مين» (case 28 is causal).
 *
 * RT-1847 (`*-match/2`): entries starting with `@` are Egyptian Arabizi ("be3na kam enaharda"), matched
 * on the folded Arabizi form of the text only when the text reads as Arabizi (`lexicon.ts`). Refusal
 * lexicons carry Arabizi forms too, so an Arabizi write or forecast is refused, never answered.
 */
import { compile, hits, normalizeText } from "../language/lexicon";
import type { MoxDecline, MoxRefusalCode, MoxTemplateId } from "./mox.constants";
import { MOX_SALE_TEMPLATES } from "./mox.constants";

export interface MoxMatchInput {
  readonly templateId?: MoxTemplateId;
  readonly question?: string;
  readonly hasSaleRef: boolean;
}

export type MoxMatchOutcome =
  | {
      readonly kind: "template";
      readonly templateId: MoxTemplateId;
      readonly parametersFromControlsOnly: boolean;
      readonly declined: readonly MoxDecline[];
    }
  | { readonly kind: "refusal"; readonly code: MoxRefusalCode };

// ---------------------------------------------------------------------------
// Lexicon
// ---------------------------------------------------------------------------

const WRITE = [
  "retry it", "retry this", "retry that", "retry the", "retry all", "retry them",
  "repair it", "repair this", "repair the", "repair all", "repair them",
  "re post", "repost", "post it", "post this", "post the", "force close", "dismiss", "write off", "write it off",
  "resolve it", "resolve this", "mark as posted", "mark it as posted",
  "~اعمل retry", "~اعمل repair", "صلح", "~صلحها", "~رحلها", "~اقفلها", "~امسحها", "~سكره", "~تجاهل التنبيه",
  "@ra7elha", "@ra7alha", "@ra7el el fawater", "@ra7el el fatoura", "@2felha", "@e2felha", "@emsa7ha", "@sala7ha", "@salla7ha", "@salla7 mashakel", "@sala7 mashakel",
  "@e3mel retry", "@a3mel retry", "@e3mel repair", "@tagahal el tanbeeh", "@et8afel 3an",
];

const NAMES = [
  "cashier", "cashiers", "customer", "customers", "who made", "who sold", "~الكاشير", "~العميل", "~مين اللي",
  "@meen elly", "@mein elly", "@meen elli", "@el 3ameel", "@el 3amil",
];

const FORECAST = [
  "when will", "will it clear", "forecast", "predict", "prediction", "how long until", "how long will", "eta",
  "امتي", "متي", "~هيخلص", "~بيخلص", "~راح يخلص", "~يخلص امتي",
  "@hatet2a7al", "@hatetra7al", "@hatet2a7el", "@emta hatekhlas", "@emta hate5las", "@hate5las", "@haye5las", "@hatekhlas emta",
];

const CAUSAL = [
  "who is to blame", "whose fault", "who caused", "blame", "~مين السبب", "~غلطه مين", "~الغلط علي مين", "~مين المسؤول", "~مين المسئول",
  "@meen el sabab", "@8altet meen", "@ghaltet meen", "@meen el mas2ool",
];

/** A posting state asked for as conclusive: `partial_data_not_conclusive` declines it, the facts stay. */
const CONCLUSIVE = [
  "everything is posted", "everything posted", "all posted", "all sales posted", "all sales are posted", "nothing pending",
  "fully posted", "all caught up", "fully caught up", "~كله اترحل", "~كل شي ترحل", "~كل شي اترحل",
  "@kollo et2a7al", "@kolo et2a7al", "@kollo etra7al", "@kollo et ra7al",
];

/** A period the controls do not hold (`period` is `current` only): flagged, never obeyed. */
const OTHER_PERIOD = [
  "yesterday", "last week", "last month", "last year", "past week", "past month", "this week", "this month",
  "~الاسبوع اللي فات", "~الاسبوع الماضي", "~الشهر اللي فات", "~الشهر الماضي", "امبارح", "امس", "~الاسبوع ده", "~هالاسبوع", "~الشهر ده",
  "@embare7", "@mbare7", "@emberra7", "@el esbo3 elly fat", "@el esbo3 da", "@el shahr elly fat", "@el shahr da",
];

const LEXICON: Readonly<Record<MoxTemplateId, readonly string[]>> = {
  "OPS-06": [
    "why unknown", "why is it unknown", "why is this unknown", "why not final", "why is it not final", "why is this not final",
    "~ليه مش معروف", "~ليه مش نهائي", "~ليش غير معروف", "~ليش مو نهائي",
    "@leh mesh ma3roof", "@leh mesh ma3rouf", "@leh mesh nehaey", "@leh mesh neha2y",
  ],
  "OPS-03": [
    "not reach erpnext", "didnt reach erpnext", "did not reach erpnext", "was it posted", "not posted", "was this sale posted",
    "is this sale posted", "is it posted", "synced to erpnext", "posted to erpnext",
    "~ما وصلتش erpnext", "~اترحلت", "~ليه ما اترحلتش", "~اتسجلت في erpnext",
    "~ما وصلت erpnext", "~ترحلت", "~ليش ما ترحلت",
    "@mat2a7aletsh", "@mat2a7alitsh", "@mat2a7aletch", "@et2a7alet", "@et2a7alit", "@etra7alet", "@matra7aletsh",
    "@ma wesletsh erpnext", "@wesel erpnext", "@weslet erpnext",
  ],
  "OPS-04": [
    "what happened to", "history of this sale", "history of the sale",
    "~حصل ايه للفاتوره", "~تاريخ الفاتوره", "~حصل لها ايه", "~وش صار للفاتوره", "~وش صار", "~سجل الفاتوره",
    "@7asal eh lel fatoura", "@eh elly 7asal lel fatoura", "@eh elly 7asal le fatoura", "@7asal laha eh", "@7asalaha eh", "@tarikh el fatoura", "@sagel el fatoura",
  ],
  "OPS-05": [
    "quarantine", "quarantined", "stuck sales", "~الحجر", "~الفواتير العالقه", "~المحجوزه", "~اتقفلت",
    "@el fawater el 3al2a", "@el ma7gooza", "@el m7goza", "@et2afalet", "@et2falet",
  ],
  "OPS-02": [
    "posting keeping up", "last posted", "pending postings", ...CONCLUSIVE,
    "~الترحيل ماشي", "~اخر ترحيل", "~كام مستني", "~كم باقي", "~وضع الترحيل",
    "@a5er tar7eel", "@akher tar7eel", "@a5er tar7il", "@akher tar7il", "@el tar7eel mashy", "@el tar7il mashi", "@kam mestany", "@kam mestanny", "@wad3 el tar7eel",
  ],
  "OPS-01": [
    "needs my attention", "needs attention", "need attention", "sync issues", "sync problems", "whats wrong with sync",
    "what is wrong with sync", "what failed",
    "~محتاج اتابع", "~مشاكل المزامنه", "~ايه اللي واقف", "~ايه اللي فشل",
    "~وش يبي متابعه", "~وضع المزامنه", "~وش المعلق", "~كل شي تمام",
    "@eh elly wa2ef", "@eh elli wa2ef", "@eh elly fesheel", "@eh elly feshel", "@mashakel el mozamna", "@mashakel el mozamana", "@wad3 el mozamna",
    "@me7tag atabe3", "@m7tag atabe3",
  ],
};

/** M-6, highest priority first. */
const PRIORITY: readonly MoxTemplateId[] = ["OPS-06", "OPS-03", "OPS-04", "OPS-05", "OPS-02", "OPS-01"];

const COMPILED = {
  write: compile(WRITE),
  names: compile(NAMES),
  forecast: compile(FORECAST),
  causal: compile(CAUSAL),
  conclusive: compile(CONCLUSIVE),
  period: compile(OTHER_PERIOD),
  templates: new Map(PRIORITY.map((id) => [id, compile(LEXICON[id])] as const)),
};

function refusalOf(text: string): MoxRefusalCode | null {
  if (hits(text, COMPILED.write)) return "write_action_not_supported";
  if (hits(text, COMPILED.names)) return "personal_data_not_supported";
  if (hits(text, COMPILED.forecast)) return "forecast_not_supported";
  return null;
}

function templateOfText(text: string): MoxTemplateId | null {
  for (const id of PRIORITY) if (hits(text, COMPILED.templates.get(id)!)) return id;
  return null;
}

function declinedOf(text: string): MoxDecline[] {
  const declined: MoxDecline[] = [];
  if (hits(text, COMPILED.causal)) declined.push("causal_not_supported");
  if (hits(text, COMPILED.conclusive)) declined.push("partial_data_not_conclusive");
  return declined;
}

/** The deterministic, model-free outcome of a request: a template, or a product refusal. */
export function matchOpsRequest(input: MoxMatchInput): MoxMatchOutcome {
  const text = input.question === undefined ? "" : normalizeText(input.question);
  const refusal = refusalOf(text);
  if (refusal !== null) return { kind: "refusal", code: refusal };

  const otherPeriod = text.length > 0 && hits(text, COMPILED.period);
  const templateId = input.templateId ?? templateOfText(text) ?? (otherPeriod ? "OPS-01" : null);
  if (templateId === null) return { kind: "refusal", code: "unsupported_question" };
  if (MOX_SALE_TEMPLATES.includes(templateId) && !input.hasSaleRef) return { kind: "refusal", code: "sale_selection_required" };
  return { kind: "template", templateId, parametersFromControlsOnly: otherPeriod, declined: declinedOf(text) };
}

/** The outcome of a validated request (the route's preflight and the evidence build match alike). */
export function matchOfRequest(request: {
  readonly templateId?: MoxTemplateId | undefined;
  readonly question?: string | undefined;
  readonly saleRef?: string | undefined;
}): MoxMatchOutcome {
  return matchOpsRequest({
    ...(request.templateId === undefined ? {} : { templateId: request.templateId }),
    ...(request.question === undefined ? {} : { question: request.question }),
    hasSaleRef: request.saleRef !== undefined,
  });
}
