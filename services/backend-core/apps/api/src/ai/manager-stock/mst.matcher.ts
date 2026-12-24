/**
 * RTV-64 — the deterministic intent match `mst-match/1` of Manager Stock over the closed lexicon of
 * `mst.lexicon.ts`; no model, no fuzzy classifier. Pure and synchronous.
 *
 *   M-1 a chip (`templateId`) is the primary input; free text is secondary;
 *   M-2 the store and the product come from the controls and the page only; a period word is flagged
 *       (`parameters_from_controls_only`), never obeyed;
 *   M-3 one outcome per input, even with a chip, in this priority: misconduct attribution > write action >
 *       a substitute for a medicine > the money value of stock > forecast > template;
 *   M-4 the text is untrusted data: it is never echoed, and the outcome carries none of it;
 *   M-5 no match is `unsupported_question`; a question about one product (ST-01) without one product at one
 *       store is `product_and_store_required`;
 *   M-6 with a product chosen, every stock question is about that product (ST-01), except how fresh the
 *       figures are (ST-05). Without one, ties go one product > trust > freshness > below the level > reorder;
 *   M-7 declines inside an answer: "why" over a list (`causal_not_supported`: the records' reasons exist for
 *       one product only) and a conclusive "is that all?" (`partial_data_not_conclusive`);
 *   M-8 blame is a person together with what went wrong ("which cashier caused the shortage");
 *   M-9 a request is read clause by clause, so a question does not excuse the request after it. "Order this" and
 *       "اطلب ده" ask for something to be done; "should I order this" and "اطلب ايه" ask to be told. Nothing here
 *       can write, so a request the lexicon misses is at worst answered with the list;
 *   M-10 a future period is a forecast, except beside a stock question ("what will run out next week"), which is
 *       answered with the days of cover as they are and the period flagged (M-2).
 */
import { arabiziForm, cutOut, hits, hitsCut, normalizeText, type Compiled } from "../language/lexicon";
import type { MstDecline, MstRefusalCode, MstTemplateId } from "./mst.constants";
import * as lex from "./mst.lexicon";

export interface MstMatchInput {
  readonly templateId?: MstTemplateId | undefined;
  readonly question?: string | undefined;
  readonly storeIds: readonly string[];
  readonly productId?: string | undefined;
}

export type MstMatchOutcome =
  | {
      readonly kind: "template";
      readonly templateId: MstTemplateId;
      readonly parametersFromControlsOnly: boolean;
      readonly declined: readonly MstDecline[];
    }
  | { readonly kind: "refusal"; readonly code: MstRefusalCode };

/** One clause of the question, and whether a question mark ends it. */
interface Clause {
  readonly text: string;
  readonly isMarked: boolean;
}

const clausesOf = (question: string): Clause[] =>
  [...question.matchAll(/([^.?!؟؛;،,\n]+)([.?!؟]*)/gu)]
    .map(([, text = "", end = ""]) => ({ text: normalizeText(text), isMarked: /[?؟]/u.test(end) }))
    .filter(({ text }) => text.length > 0);

const OPENERS = [...lex.OPENERS.asks.map((words) => ({ words: normalizeText(words), asks: true })), ...lex.OPENERS.plain.map((words) => ({ words: normalizeText(words), asks: false }))];
/** The first token of a text in the Arabizi form ("otlob" and "2otlob" as the text itself is folded). */
const arabiziHead = (text: string): string | undefined => arabiziForm(text)?.split(" ")[0];
const ARABIZI_VERBS = new Set(lex.ARABIZI_VERBS.map((verb) => arabiziHead(`${verb} el`)));

/** The clause without what a request may open with ("please", "can you"), and whether that was said to someone. */
function opened(text: string): { readonly rest: string; readonly isAsked: boolean } {
  let rest = text;
  let isAsked = false;
  for (;;) {
    const opener = OPENERS.find(({ words }) => rest.startsWith(`${words} `));
    if (opener === undefined) return { rest, isAsked };
    rest = rest.slice(opener.words.length + 1);
    isAsked ||= opener.asks;
  }
}

/** M-9: whether the clause asks for something to be done. */
function isRequest({ text, isMarked }: Clause): boolean {
  const { rest, isAsked } = opened(text);
  const [first = "", second = ""] = rest.split(" ");
  const isQuestion = isMarked && !isAsked;
  if (lex.ENGLISH_VERBS.has(first) && second !== "" && !lex.NOUN_AFTER.has(second)) return !isQuestion;
  if (isQuestion || hits(rest, lex.ASKS)) return false;
  // The gate of the Arabizi form is opened by the whole clause, so the verb is read from it.
  return lex.ARABIC_VERB.test(first) || (arabiziForm(rest) !== null && ARABIZI_VERBS.has(arabiziHead(rest))) || hits(rest, lex.REQUESTS);
}

/** The refusal the text asks for by itself, by M-3; a future period is judged with the template (M-10). */
function refusalOf(question: string, text: string): MstRefusalCode | null {
  if (hits(text, lex.BLAME) || (hits(text, lex.PERSON) && hits(text, lex.WENT_WRONG))) return "misconduct_attribution_not_supported";
  if (clausesOf(question).some(isRequest)) return "write_action_not_supported";
  if (hits(text, lex.SUBSTITUTE) || (hits(text, lex.COMPARES) && hits(text, lex.MEDICINE))) return "medication_equivalence_refused";
  if (hitsCut(cutOut(text, lex.WORTH_DOING), lex.VALUE)) return "stock_value_not_supported";
  return hits(text, lex.FORECAST) ? "forecast_not_supported" : null;
}

/** The template the text asks for, by M-6. */
function templateOfText(text: string, isProductChosen: boolean): MstTemplateId | null {
  const asks = (family: Compiled): boolean => hits(text, family);
  if (isProductChosen) {
    if (asks(lex.FRESH)) return "ST-05";
    return [lex.ONE_PRODUCT, lex.REMAINING, lex.TRUST, lex.LOW, lex.SHORTAGE, lex.ORDERING, lex.CAUSAL].some(asks) ? "ST-01" : null;
  }
  if (asks(lex.ONE_PRODUCT)) return "ST-01";
  if (asks(lex.TRUST)) return "ST-04";
  if (asks(lex.FRESH)) return "ST-05";
  if (asks(lex.LOW)) return "ST-03";
  if (asks(lex.SHORTAGE) || (asks(lex.ORDERING) && !asks(lex.OTHER_ORDERING))) return "ST-02";
  return asks(lex.REMAINING) ? "ST-01" : null;
}

/** The deterministic, model-free outcome of a request: a template, or a product refusal. */
export function matchStockRequest(input: MstMatchInput): MstMatchOutcome {
  const question = input.question ?? "";
  const text = normalizeText(question);
  const refused = refusalOf(question, text);
  if (refused !== null) return { kind: "refusal", code: refused };

  const isProductChosen = input.productId !== undefined && input.storeIds.length === 1;
  const templateId = input.templateId ?? templateOfText(text, isProductChosen);
  const isNextPeriod = hits(text, lex.NEXT_PERIOD);
  if (templateId === null) return { kind: "refusal", code: isNextPeriod ? "forecast_not_supported" : "unsupported_question" };
  if (templateId === "ST-01" && !isProductChosen) return { kind: "refusal", code: "product_and_store_required" };

  const declined: MstDecline[] = [];
  if (templateId !== "ST-01" && hits(text, lex.CAUSAL)) declined.push("causal_not_supported");
  if (hits(text, lex.CONCLUSIVE)) declined.push("partial_data_not_conclusive");
  return { kind: "template", templateId, parametersFromControlsOnly: isNextPeriod || hits(text, lex.PERIOD), declined };
}
