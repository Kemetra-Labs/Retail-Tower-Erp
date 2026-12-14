/**
 * RT-1820 (T-1, fixes F-1 of RT-1640 design v2 C4) — does the question name a period or a store set
 * the controls do not hold?
 *
 * The matcher (`msx-match/1`, M-6) compares only the LENGTH of a period word with the controls, before
 * any read: "yesterday" on today's 1-day controls, "this week" on an older 7-day range, or "all
 * stores" on one selected store were answered with no notice. This check runs after the reads, where
 * the verified anchor exists: the store-local current business date each read returns
 * (`currentBusinessDate`), never the server clock.
 *
 *   - a position word (today, yesterday, this/last week, this/last month) is verified against that
 *     anchor; several covered stores on different business dates, or none, cannot verify one, so the
 *     word is not verified (conservative);
 *   - a year word can never be verified (the range is at most 31 days);
 *   - "last week"/"last month" on a comparison also counts as verified when the baseline is that window;
 *   - "all stores" on a strict subset, "this store" on anything but one store, and the name of an
 *     in-scope store that the answer does not cover are not verified.
 *
 * The result only ADDS the existing `parameters_from_controls_only` notice (the Console copy says
 * "Period and stores come from the controls above"); it never removes one, and never changes the
 * template, a figure or a ref. Parameters still come from the controls only (M-2). The text is
 * untrusted: it is only tested here, never echoed or logged.
 */
import { compile, hits, normalizeText } from "../language/lexicon";

type Window = { readonly from: string; readonly to: string };

export interface QuestionCheckInput {
  readonly question: string | undefined;
  /** The controls' range. */
  readonly range: Window;
  /** The comparison baseline the answer states, if any. */
  readonly baseline: Window | undefined;
  /** The store-local current business dates of the covered stores, from the reads. */
  readonly currentDates: readonly string[];
  /** How many stores the controls selected (0 = the caller's whole scope). */
  readonly selectedCount: number;
  /** The stores the answer covers. */
  readonly coveredRefs: readonly string[];
  /** The caller's whole scope when a read listed it (the by-store read), else undefined. */
  readonly scope: { readonly storeCount: number; readonly stores: readonly { readonly ref: string; readonly name: string }[] } | undefined;
}

const TODAY = compile(["today", "todays", "اليوم", "هاليوم", "~النهارده", "~النهارده ده", "~هذا اليوم"]);
const YESTERDAY = compile(["yesterday", "yesterdays", "امس", "بالامس", "~امبارح", "~البارحه"]);
const THIS_WEEK = compile([
  "this week", "this weeks", "current week", "week to date",
  "هالاسبوع", "~هذا الاسبوع", "~الاسبوع ده", "~الاسبوع دا", "~الاسبوع هذا", "~الاسبوع الحالي",
]);
const LAST_WEEK = compile([
  "last week", "last weeks", "past week", "previous week",
  "~الاسبوع الماضي", "~الاسبوع اللي فات", "~الاسبوع الي فات", "~الاسبوع السابق", "~الاسبوع اللي راح",
]);
const THIS_MONTH = compile([
  "this month", "this months", "current month", "month to date",
  "هالشهر", "~هذا الشهر", "~الشهر ده", "~الشهر دا", "~الشهر هذا", "~الشهر الحالي",
]);
const LAST_MONTH = compile([
  "last month", "last months", "past month", "previous month",
  "~الشهر الماضي", "~الشهر اللي فات", "~الشهر الي فات", "~الشهر السابق",
]);
const YEAR = compile([
  "this year", "last year", "past year", "year to date",
  "هالسنه", "~هذه السنه", "~السنه دي", "~السنه اللي فاتت", "~السنه الماضيه", "~هذا العام", "~العام الماضي", "~العام اللي فات",
]);
const ALL_STORES = compile([
  "all stores", "all my stores", "all the stores", "every store", "each store", "all branches", "every branch", "across stores",
  "~كل الفروع", "~كل المتاجر", "~كل فروع", "~كل متاجر", "~جميع الفروع", "~جميع المتاجر", "~كل المحلات",
]);
const ONE_STORE = compile([
  "this store", "this branch", "that store", "that branch",
  "~هذا الفرع", "~الفرع ده", "~الفرع دا", "~هالفرع", "~هذا المتجر", "~المتجر ده", "~المتجر دا", "~هالمتجر", "~هذا المحل", "~المحل ده",
]);

const DAY_MS = 86_400_000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function dayCount(w: Window): number {
  return Math.round((Date.parse(`${w.to}T00:00:00Z`) - Date.parse(`${w.from}T00:00:00Z`)) / DAY_MS) + 1;
}

const firstOfMonth = (date: string): string => `${date.slice(0, 7)}-01`;

/** The previous calendar month of `date`, as an inclusive window. */
function previousMonth(date: string): Window {
  const lastDay = addDays(firstOfMonth(date), -1);
  return { from: firstOfMonth(lastDay), to: lastDay };
}

const same = (a: Window, b: Window): boolean => a.from === b.from && a.to === b.to;

type Check = (w: Window, anchor: string) => boolean;

/** What each position word accepts, given the verified current business date `anchor`. */
const PERIOD_FAMILIES: readonly (readonly [ReturnType<typeof compile>, Check, "range" | "range_or_baseline"])[] = [
  [TODAY, (w, a) => w.from === a && w.to === a, "range"],
  [YESTERDAY, (w, a) => w.from === addDays(a, -1) && w.to === addDays(a, -1), "range"],
  // Week to date for any week start, or the 7 days ending today.
  [THIS_WEEK, (w, a) => w.to === a && dayCount(w) <= 7, "range"],
  // A 7-day week that ended in the last 7 days (any week start, or rolling).
  [LAST_WEEK, (w, a) => dayCount(w) === 7 && w.to < a && w.to >= addDays(a, -7), "range_or_baseline"],
  [THIS_MONTH, (w, a) => w.from === firstOfMonth(a) && w.to === a, "range"],
  // The previous calendar month, or a rolling month ending yesterday or today.
  [LAST_MONTH, (w, a) => same(w, previousMonth(a)) || (dayCount(w) >= 28 && dayCount(w) <= 31 && w.to >= addDays(a, -1) && w.to <= a), "range_or_baseline"],
];

function periodUnverified(text: string, input: QuestionCheckInput): boolean {
  if (hits(text, YEAR)) return true;
  const named = PERIOD_FAMILIES.filter(([lexicon]) => hits(text, lexicon));
  if (named.length === 0) return false;
  const anchors = new Set(input.currentDates);
  if (anchors.size !== 1) return true;
  const anchor = [...anchors][0]!;
  return named.some(([, check, where]) => {
    if (check(input.range, anchor)) return false;
    return !(where === "range_or_baseline" && input.baseline !== undefined && check(input.baseline, anchor));
  });
}

function storesUnverified(text: string, input: QuestionCheckInput): boolean {
  if (hits(text, ALL_STORES) && input.selectedCount > 0) {
    if (input.scope === undefined || input.coveredRefs.length < input.scope.storeCount) return true;
  }
  if (hits(text, ONE_STORE) && input.coveredRefs.length !== 1) return true;
  if (input.scope === undefined) return false;
  const covered = new Set(input.coveredRefs);
  return input.scope.stores.some((store) => {
    if (covered.has(store.ref)) return false;
    const name = normalizeText(store.name);
    return name.length >= 3 && hits(text, compile([name]));
  });
}

/** True when the question names a period or a store set the answer's controls do not verifiably hold. */
export function questionDiffersFromControls(input: QuestionCheckInput): boolean {
  if (input.question === undefined) return false;
  const text = normalizeText(input.question);
  if (text.length === 0) return false;
  return periodUnverified(text, input) || storesUnverified(text, input);
}
