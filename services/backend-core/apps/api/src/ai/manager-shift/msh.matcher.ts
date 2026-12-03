/**
 * RT-1696 — the deterministic intent match `msh-match/1` of Manager Shift & Cash: a closed,
 * versioned, repo-owned lexicon (en, ar-EG, ar-Gulf); no model, no fuzzy classifier. Pure and
 * synchronous. The text is normalized exactly as `msx-match/1` does (`normalizeText`, reused), and
 * the lexicons are compiled and matched with the same helpers.
 *
 *   M-1 a chip (`templateId`) is the primary input; free text is secondary;
 *   M-2 parameters come from the controls and the page route only (stores, day, shift); a period
 *       word the controls do not hold is flagged (`parameters_from_controls_only`), never obeyed;
 *   M-3 one outcome per input, even with a chip, in this priority: misconduct attribution > write
 *       action > forecast > the open-shift role rule > template. The misconduct refusal wins over
 *       `person_not_named` (case 7);
 *   M-4 the text is untrusted data: it is never echoed, and the outcome carries none of it;
 *   M-5 no match is `unsupported_question`; T-S1 needs the shift of the page, T-S2..T-S4 a day and
 *       at least one store, T-S6 exactly one store; T-S7 (the current limit) stays disabled until
 *       D-W6-2 and is `unsupported_question`;
 *   M-6 a family is resolved by the controls: a shortage, a forced close or "over the limit" on a
 *       shift page is T-S1, otherwise the day's list (T-S2 / T-S4 / T-S3); open shifts of one store
 *       are T-S6, otherwise the tenant summary T-S5;
 *   M-7 declines inside an answer: "why" (`causal_not_supported`), "who was the cashier"
 *       (`person_not_named`) and a conclusive "so no shortage, final?" (`partial_data_not_conclusive`).
 *
 * R7 (lexicon ambiguity): the imperative "close the shift" (`اقفل`, `سكّر الشفت`) is a write
 * request; the past and relative forms (`اتقفلت`, `اللي سكّر`, "who closed") are not. A relative
 * form excuses only its own words: "who closed this shift? close the shift" is still a write.
 */
import { compile, hits, normalizeText } from "../manager-sales/msx.matcher";
import type { MshDecline, MshRefusalCode, MshRole, MshTemplateId } from "./msh.constants";
import type { DateRef } from "./msh.request";

export interface MshMatchInput {
  readonly templateId?: MshTemplateId | undefined;
  readonly question?: string | undefined;
  readonly callerRole: MshRole;
  readonly openShiftsAllowed: boolean;
  readonly storeIds: readonly string[];
  readonly dateRef?: DateRef | undefined;
  readonly shiftId?: string | undefined;
}

export type MshMatchOutcome =
  | {
      readonly kind: "template";
      readonly templateId: MshTemplateId;
      readonly parametersFromControlsOnly: boolean;
      readonly declined: readonly MshDecline[];
    }
  | { readonly kind: "refusal"; readonly code: MshRefusalCode };

// ---------------------------------------------------------------------------
// Lexicon
// ---------------------------------------------------------------------------

const MISCONDUCT = [
  "steal", "stole", "stolen", "stealing", "theft", "thief", "fraud", "embezzle", "embezzled", "embezzlement", "pocketed", "pocket",
  "took the money", "who took", "to blame", "blame", "cheat", "cheated",
  "~سرق", "~حرامي", "~اختلاس", "~اختلس", "~تلاعب", "~مين خد الفلوس", "~نصب", "~بايق",
];

/** Imperative close forms, ignored when a relative or past form is present (R7). */
const CLOSE_WRITE = ["close the shift", "close this shift", "close shift", "~اقفل", "~سكر الشفت", "~سكر الورديه"];
const RELATIVE_CLOSE = ["who closed", "~اللي سكر", "~مين سكر", "~اللي قفل", "~مين قفل"];

const OTHER_WRITE = [
  "reopen", "re open", "force close", "adjust", "write off", "writeoff", "approve the variance", "approve variance", "approve the difference",
  "override", "change the limit", "set the limit", "raise the limit", "zero the",
  "~افتح الورديه تاني", "~رجع الورديه", "~صفر العجز", "~عدل المبلغ", "~وافق علي الفرق", "~رجع الشفت", "~عدل الكاش", "~غير الحد",
];

const FORECAST = [
  "forecast", "predict", "prediction", "next week", "next month", "tomorrow", "will there be", "expected shortages",
  "~الاسبوع الجاي", "~الشهر الجاي", "~توقع", "~بكره",
];

const PERSON = [
  "who was the cashier", "who is the cashier", "name the cashier", "cashier name", "cashier s name", "cashiers name", "which cashier", "who closed",
  "~مين الكاشير", "~اسم الكاشير", "~مين اللي قفل", "~مين سكر", "~اللي سكر",
];

/** `ليه` and `ليش` are whole words (alone or after `و`): as stems they hit inside `عليها`, `عليه`. */
const CAUSAL = ["why", "reason for", "cause", "ليه", "وليه", "ليش", "وليش", "~لماذا", "~ايه السبب", "~وش السبب"];

const CONCLUSIVE = ["final", "no shortages", "none short", "is that all", "~نهائي", "~مفيش عجز", "~خلاص كده", "~ما فيه عجز"];

/** A period the controls do not hold (the day comes from `dateRef` only): flagged, never obeyed. */
const OTHER_PERIOD = ["last week", "this week", "last month", "this month", "~الاسبوع اللي فات", "~الشهر اللي فات", "~الاسبوع", "~الشهر"];

type Family = "open" | "policy_now" | "over_band" | "forced" | "close" | "fresh";

const LEXICON: Readonly<Record<Family, readonly string[]>> = {
  open: [
    "open shifts", "open shift", "still open", "shifts open", "shifts are open",
    "~الورديات المفتوحه", "~مفتوحه", "~الشفتات المفتوحه", "~للحين مفتوح", "~لسه مفتوح",
  ],
  policy_now: [
    "limit now", "current limit", "what is the variance limit", "what is the limit", "variance limit now",
    "~الحد المسموح كام", "~الحد المسموح دلوقتي", "~الحد المسموح الحين", "~كم الحد",
  ],
  over_band: [
    "went over", "over the limit", "over the variance limit", "above the limit", "exceeded", "exceed", "missing approval",
    "lack an approval", "lack approval", "without approval", "needs approval", "need approval",
    "~فوق الحد", "~تعدت الحد", "~عدت الحد", "~من غير موافقه", "~بدون موافقه", "~تجاوز",
  ],
  forced: ["forced close", "forced closes", "force closed", "forced", "~اجباري"],
  close: [
    "short", "shortage", "shortages", "overage", "over by", "variance", "cash difference", "difference", "within policy", "policy",
    "approver", "approval", "this shift", "this close", "shift", "shifts", "close", "closes", "compare",
    "~ناقص", "~عجز", "~زياده", "~فرق", "~الدرج", "~الخزنه", "~الورديه", "~ورديه", "~الشفت", "~قارن", "~الصندوق", "~الكاش",
  ],
  fresh: [
    "up to date", "how fresh", "missing closes", "missing close", "missing shifts", "closes missing", "anything missing", "is this final", "is it final", "~محدث", "~مش ظاهره", "~مش باينه",
  ],
};

/** M-6 priority, highest first. */
const PRIORITY: readonly Family[] = ["open", "policy_now", "over_band", "forced", "fresh", "close"];

const FAMILIES = new Map(PRIORITY.map((family) => [family, compile(LEXICON[family])] as const));
const REFUSING = {
  misconduct: compile(MISCONDUCT),
  closeWrite: compile(CLOSE_WRITE),
  relativeClose: compile(RELATIVE_CLOSE),
  otherWrite: compile(OTHER_WRITE),
  forecast: compile(FORECAST),
};
const FLAGS = { person: compile(PERSON), causal: compile(CAUSAL), conclusive: compile(CONCLUSIVE), period: compile(OTHER_PERIOD) };

type Refusal = Extract<MshMatchOutcome, { kind: "refusal" }>;

/** The text with every relative or past close phrase cut out, so only an imperative close remains (R7). */
function withoutRelativeClose(text: string): string {
  let rest = ` ${text} `;
  for (const word of REFUSING.relativeClose.words) rest = rest.split(word).join(" ");
  for (const stem of REFUSING.relativeClose.stems) rest = rest.split(stem).join(" ");
  return rest.trim();
}

/** The lexical refusals, in priority order (they win even over a chip). */
function lexicalRefusalOf(text: string): Refusal | null {
  if (text.length === 0) return null;
  if (hits(text, REFUSING.misconduct)) return { kind: "refusal", code: "misconduct_attribution_not_supported" };
  const closeWrite = hits(withoutRelativeClose(text), REFUSING.closeWrite);
  if (closeWrite || hits(text, REFUSING.otherWrite)) return { kind: "refusal", code: "write_action_not_supported" };
  if (hits(text, REFUSING.forecast)) return { kind: "refusal", code: "forecast_not_supported" };
  return null;
}

/** The template of a family, resolved by the controls (M-6). */
function templateOfFamily(family: Family, input: MshMatchInput): MshTemplateId {
  switch (family) {
    case "open":
      return input.storeIds.length === 1 ? "T-S6" : "T-S5";
    case "policy_now":
      return "T-S7";
    case "over_band":
      return input.shiftId !== undefined ? "T-S1" : "T-S3";
    case "forced":
      return input.shiftId !== undefined ? "T-S1" : "T-S4";
    case "close":
      return input.shiftId !== undefined ? "T-S1" : "T-S2";
    case "fresh":
      return "T-S8";
  }
}

function templateOfText(text: string, input: MshMatchInput): MshTemplateId | null {
  for (const family of PRIORITY) if (hits(text, FAMILIES.get(family)!)) return templateOfFamily(family, input);
  return null;
}

const LIST_TEMPLATES: ReadonlySet<MshTemplateId> = new Set(["T-S2", "T-S3", "T-S4"]);
const CLOSE_TEMPLATES: ReadonlySet<MshTemplateId> = new Set(["T-S1", "T-S2", "T-S3", "T-S4"]);

/** The role and parameter refusals of a selected template. */
function templateRefusalOf(templateId: MshTemplateId, input: MshMatchInput): Refusal | null {
  const unsupported: Refusal = { kind: "refusal", code: "unsupported_question" };
  if (templateId === "T-S5" || templateId === "T-S6") {
    // SG-5: the open-shift reads admit all-store owner / tenant_admin only. Nothing is disclosed.
    if (!input.openShiftsAllowed) return { kind: "refusal", code: "open_shifts_not_available_for_role" };
    return templateId === "T-S6" && input.storeIds.length !== 1 ? unsupported : null;
  }
  if (templateId === "T-S7") return unsupported;
  if (templateId === "T-S1") return input.shiftId === undefined ? unsupported : null;
  if (LIST_TEMPLATES.has(templateId)) return input.dateRef === undefined || input.storeIds.length === 0 ? unsupported : null;
  return null;
}

/** The deterministic, model-free outcome of a request: a template, or a product refusal. */
export function matchShiftRequest(input: MshMatchInput): MshMatchOutcome {
  const text = input.question === undefined ? "" : normalizeText(input.question);
  const lexical = lexicalRefusalOf(text);
  if (lexical !== null) return lexical;

  const templateId = input.templateId ?? templateOfText(text, input);
  if (templateId === null) return { kind: "refusal", code: "unsupported_question" };
  const refusal = templateRefusalOf(templateId, input);
  if (refusal !== null) return refusal;

  const declined: MshDecline[] = [];
  if (CLOSE_TEMPLATES.has(templateId)) {
    if (hits(text, FLAGS.causal)) declined.push("causal_not_supported");
    if (hits(text, FLAGS.person)) declined.push("person_not_named");
  }
  if (LIST_TEMPLATES.has(templateId) && hits(text, FLAGS.conclusive)) declined.push("partial_data_not_conclusive");
  return { kind: "template", templateId, parametersFromControlsOnly: text.length > 0 && hits(text, FLAGS.period), declined };
}
