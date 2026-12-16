/**
 * RT-1820 (T-1, fixes F-1 of RT-1640 design v2 C4) — does the question name a period or a store set
 * the controls do not hold?
 *
 * The matcher (`msx-match/2`, M-6) compares only the LENGTH of a period word with the controls, before
 * any read: "yesterday" on today's 1-day controls, "this week" on an older 7-day range, or "all
 * stores" on one selected store were answered with no notice. This check runs after the reads, where
 * the verified anchor exists: the store-local current business date each read returns
 * (`currentBusinessDate`), never the server clock.
 *
 *   - a position word (today, yesterday, this/last week, this/last month) is verified against that
 *     anchor; several covered stores on different business dates, or none, cannot verify one, so the
 *     word is not verified (conservative);
 *   - a year word can never be verified (the range is at most 31 days);
 *   - on a comparison, a position word also counts as verified when the baseline is that window
 *     ("today vs yesterday" on today's controls);
 *   - "the day before yesterday" is its own word (anchor minus 2), never also "yesterday";
 *   - "all stores" on a strict subset, "this store" on anything but one store, and the name of an
 *     in-scope store that the answer does not cover are not verified.
 *
 * Known gaps, each conservative or a missed notice, never a different answer:
 *   - a store name is checked only when a read listed the caller's scope (the by-store read). On a
 *     summary template over 0 or 1 selected stores no read carries the other stores' names, so a
 *     named, uncovered store is not detected there; only the full name is matched;
 *   - weekday and calendar names ("last Friday", "on 3 November") are not checked;
 *   - several covered stores on different business dates (stores in several time zones) leave no
 *     single anchor, so every position word gets the notice for those hours.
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

const TODAY = compile(["today", "todays", "اليوم", "هاليوم", "لليوم", "واليوم", "~النهارده", "~انهارده", "~هذا اليوم", "@enaharda", "@ennaharda", "@el naharda", "@elnaharda", "@naharda", "@el youm da"]);
const YESTERDAY = compile(["yesterday", "yesterdays", "امس", "بالامس", "والامس", "~مبارح", "~البارحه", "@embare7", "@mbare7", "@emberra7"]);
/** Matched first and removed from the text, so that it never also counts as "yesterday". */
const DAY_BEFORE_YESTERDAY_PHRASES = [
  "the day before yesterday", "day before yesterday", "اول امبارح", "اول مبارح", "اول امس", "اول البارحه", "قبل امس", "قبل امبارح",
  // RT-1847: Arabizi, cut from the plain text before the Arabizi form is built (the gate then sees the rest).
  "awel embare7", "awel mbare7", "awel emberra7", "awel embar7",
].map(normalizeText);
const DAY_BEFORE_YESTERDAY = compile(DAY_BEFORE_YESTERDAY_PHRASES.map((p) => `~${p}`));
const THIS_WEEK = compile([
  "this week", "this weeks", "current week", "week to date",
  "هالاسبوع", "~هذا الاسبوع", "~الاسبوع ده", "~الاسبوع دا", "~الاسبوع هذا", "~الاسبوع الحالي",
  "@el esbo3 da", "@el esbo3 dah", "@el osbo3 da", "@elesbo3 da",
]);
const LAST_WEEK = compile([
  "last week", "last weeks", "past week", "previous week",
  "~الاسبوع الماضي", "~الاسبوع اللي فات", "~الاسبوع الي فات", "~الاسبوع السابق", "~الاسبوع اللي راح", "~الاسبوع الفائت", "~الاسبوع المنصرم",
  "@el esbo3 elly fat", "@el esbo3 elli fat", "@el esbo3 el fat", "@el osbo3 elly fat",
]);
const THIS_MONTH = compile([
  "this month", "this months", "current month", "month to date",
  "هالشهر", "~هذا الشهر", "~الشهر ده", "~الشهر دا", "~الشهر هذا", "~الشهر الحالي",
  "@el shahr da", "@el shahr dah",
]);
const LAST_MONTH = compile([
  "last month", "last months", "past month", "previous month",
  "~الشهر الماضي", "~الشهر اللي فات", "~الشهر الي فات", "~الشهر السابق", "~الشهر اللي راح", "~الشهر الفائت", "~الشهر المنصرم",
  "@el shahr elly fat", "@el shahr elli fat", "@el shahr el fat",
]);
const YEAR = compile([
  "this year", "this years", "last year", "last years", "past year", "year to date",
  "هالسنه", "~هذه السنه", "~السنه دي", "~السنه اللي فاتت", "~السنه الماضيه", "~هذا العام", "~العام الماضي", "~العام اللي فات",
]);
const ALL_STORES = compile([
  "all stores", "all my stores", "all of my stores", "all the stores", "every store", "each store", "both stores",
  "all branches", "every branch", "both branches", "all locations", "across stores",
  "~كل الفروع", "~الفرعين", "~كل فرع", "~كل المتاجر", "~كل فروع", "~كل متاجر", "~جميع الفروع", "~جميع المتاجر", "~كل المحلات",
  "@kol el fero3", "@kol el feroo3", "@kol fer3", "@el far3en", "@el fer3en", "@el far3ein", "@kol el ma7alat",
]);
const ONE_STORE = compile([
  "this store", "this branch", "that store", "that branch",
  "~هذا الفرع", "~الفرع ده", "~الفرع دا", "~هالفرع", "~هذا المتجر", "~المتجر ده", "~المتجر دا", "~هالمتجر", "~هذا المحل", "~المحل ده",
  "@el fer3 da", "@el far3 da", "@el fer3 dah", "@el ma7al da",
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

const oneDay = (offset: number): Check => (w, a) => w.from === addDays(a, offset) && w.to === addDays(a, offset);

/** What each position word accepts, given the verified current business date `anchor`. */
const PERIOD_FAMILIES: readonly (readonly [ReturnType<typeof compile>, Check, "range" | "range_or_baseline"])[] = [
  [TODAY, oneDay(0), "range_or_baseline"],
  [YESTERDAY, oneDay(-1), "range_or_baseline"],
  [DAY_BEFORE_YESTERDAY, oneDay(-2), "range_or_baseline"],
  // Week to date for any week start, or the 7 days ending today.
  [THIS_WEEK, (w, a) => w.to === a && dayCount(w) <= 7, "range"],
  // A 7-day week that ended in the last 7 days (any week start, or rolling).
  [LAST_WEEK, (w, a) => dayCount(w) === 7 && w.to < a && w.to >= addDays(a, -7), "range_or_baseline"],
  [THIS_MONTH, (w, a) => w.from === firstOfMonth(a) && w.to === a, "range"],
  // The previous calendar month, or a rolling month ending yesterday or today.
  [LAST_MONTH, (w, a) => same(w, previousMonth(a)) || (dayCount(w) >= 28 && dayCount(w) <= 31 && w.to >= addDays(a, -1) && w.to <= a), "range_or_baseline"],
];

/** The text with "the day before yesterday" removed, so that the "yesterday" family does not see it. */
function withoutDayBefore(text: string): string {
  return DAY_BEFORE_YESTERDAY_PHRASES.reduce((t, phrase) => t.split(phrase).join(" "), text);
}

function periodUnverified(text: string, input: QuestionCheckInput): boolean {
  if (hits(text, YEAR)) return true;
  const rest = withoutDayBefore(text);
  const named = PERIOD_FAMILIES.filter(([lexicon]) => hits(lexicon === DAY_BEFORE_YESTERDAY ? text : rest, lexicon));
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
