/**
 * RTV-114: what a short follow-up under an Ask answer moves, "and yesterday?" or "and Maadi?".
 *
 * It runs only after the server refused the words as a question. The server names the period (a
 * closed value); a store is matched here, because the screen already holds the store names. Either
 * way the panel moves its OWN controls, where the person sees it, and asks its earlier question
 * again: the rule "every parameter comes from the controls" (M-2) is unchanged. Pure; nothing here
 * keeps or logs the words.
 */
import type { AiManagerSalesExplainSchema } from "@/generated/schema";
import { latestToday } from "@/lib/shiftCloseDates";

export type NamedPeriod = AiManagerSalesExplainSchema.components["schemas"]["FollowUp"]["period"];

const PERIODS: ReadonlySet<string> = new Set<NamedPeriod>([
  "today",
  "yesterday",
  "day_before_yesterday",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
]);

/** The period a refusal names, or undefined for any body without a known one. */
export function namedPeriodOf(followUp: unknown): NamedPeriod | undefined {
  const period =
    typeof followUp === "object" && followUp !== null && "period" in followUp
      ? followUp.period
      : undefined;
  return typeof period === "string" && PERIODS.has(period) ? (period as NamedPeriod) : undefined;
}

/** Today for the picked stores, or for all of them when none is picked. */
export function todayOf(
  stores: readonly { id: string; timezone?: string | null }[],
  picked: readonly string[],
  now?: Date,
): string {
  const chosen = stores.filter((store) => picked.includes(store.id));
  const asked = chosen.length > 0 ? chosen : stores;
  return latestToday(
    asked.map((store) => store.timezone ?? "UTC"),
    now,
  );
}

interface DayRange {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
/** The week starts on Saturday, as on an Egyptian calendar. The dates are always shown. */
const WEEK_START = 6;

/** The business dates a named period covers, given the store's own today (`YYYY-MM-DD`). */
export function periodRange(period: NamedPeriod, today: string): DayRange {
  const now = new Date(`${today}T00:00:00Z`);
  const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  const back = (days: number): string => iso(now.getTime() - days * DAY_MS);
  const monthStart = (offset: number): number =>
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1);
  const intoWeek = (now.getUTCDay() - WEEK_START + 7) % 7;
  switch (period) {
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: back(1), to: back(1) };
    case "day_before_yesterday":
      return { from: back(2), to: back(2) };
    case "this_week":
      return { from: back(intoWeek), to: today };
    case "last_week":
      return { from: back(intoWeek + 7), to: back(intoWeek + 1) };
    case "this_month":
      return { from: iso(monthStart(0)), to: today };
    case "last_month":
      return { from: iso(monthStart(-1)), to: iso(monthStart(0) - DAY_MS) };
  }
}

/** Marks written above or inside a word, and the tatweel: they never change which store is meant. */
const MARKS = /\p{M}|\u0640/gu;

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(MARKS, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

const set = (words: string): ReadonlySet<string> => new Set(wordsOf(words));
/** Words that join a follow-up to the question before it, and what people call a store. */
const JOINING = set(
  "and what about how for in at ok okay so then the و طب طيب وطب عن وعن في وفي ايه وايه اخبار بالنسبة وبالنسبة لفرع وفرع بفرع كمان وكمان tab w we fi 3an",
);
const PLACE = set("store branch shop فرع محل متجر");
const ALL = new Set(
  [
    "all stores",
    "all branches",
    "all",
    "كل الفروع",
    "كل المحلات",
    "كل المتاجر",
    "جميع الفروع",
    "الكل",
  ].map((words) => wordsOf(words).join(" ")),
);
/** Letters Arabic writes attached to the next word: and, for, in, so. "للمعادي" is "ل" + "المعادي". */
const ATTACHED = /^[ولبف]/;

/** The words as said, and without one or two attached letters ("وبالمعادي"). */
function spoken(form: string): string[] {
  const forms = [form];
  for (let last = form; forms.length < 3 && ATTACHED.test(last); forms.push(last)) {
    last = last.startsWith("لل") ? `ا${last.slice(1)}` : last.slice(1);
  }
  return forms;
}

/** How many words of one end may go, before the first that says something. */
function loose(words: readonly string[], drop: (word: string) => boolean): number {
  const end = words.findIndex((word) => !drop(word));
  return end < 0 ? words.length : end;
}

/**
 * The words with ever more of the joining and "branch" words around them gone, fewest first, so a
 * store called "The Mall" is found before one called "Mall". The words inside stay.
 */
function readings(words: readonly string[]): string[][] {
  const drop = (word: string): boolean => JOINING.has(word) || PLACE.has(word);
  const before = loose(words, drop);
  const after = loose([...words].reverse(), drop);
  const levels: string[][] = [];
  for (let gone = 0; gone <= before + after; gone += 1) {
    const level: string[] = [];
    for (let from = Math.max(0, gone - after); from <= Math.min(gone, before); from += 1)
      level.push(words.slice(from, words.length - (gone - from)).join(" "));
    levels.push(level.filter(Boolean));
  }
  return levels;
}

/** A store's name without "branch" around it. */
function placeName(name: string): string {
  const words = wordsOf(name);
  const place = (word: string): boolean => PLACE.has(word);
  const from = loose(words, place);
  return words.slice(from, words.length - loose([...words].reverse(), place)).join(" ");
}

interface NamedStore {
  id: string;
  name?: string;
}

/**
 * The one store the WHOLE follow-up names, "all", or undefined: another word, two stores with that
 * name, or a part of a name select nothing.
 */
export function storeNamed(text: string, stores: readonly NamedStore[]): string | undefined {
  for (const level of readings(wordsOf(text))) {
    const forms = level.flatMap(spoken);
    if (forms.some((form) => ALL.has(form))) return "all";
    const named = stores.filter((store) => forms.includes(placeName(store.name ?? "")));
    if (named.length > 0) return named.length === 1 ? named[0].id : undefined;
  }
  return undefined;
}
