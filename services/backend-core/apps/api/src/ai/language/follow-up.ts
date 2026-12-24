/**
 * RTV-114: reads a bare follow-up: a text that names one period and nothing else, such as "and
 * yesterday?", "وامبارح؟" or "tab wel esbo3 elly fat?".
 *
 * It is used only on a question the matcher already refused as `unsupported_question`, and it never
 * selects a template or a parameter: the refusal says which period was named (a closed value), and the
 * caller may ask its earlier question again with its own controls moved to that period. The rule
 * "every parameter comes from the controls" (M-2) is unchanged.
 *
 * The WHOLE text must be a period and joining words. "What did the cashier do yesterday?" is not a
 * follow-up: repeating the earlier question for yesterday would answer something that was not asked.
 * Two periods, or any other word, give null. Pure; the text is only tested, never echoed or logged.
 *
 * Known gap: "وعن الاسبوع اللي فات" and "previous week" are the matcher's own words for a comparison
 * (`T-06`), so Manager Sales answers them as one and never reaches this reader.
 */
import { arabiziForm, normalizeText } from "./lexicon";
import { NAMED_PERIODS, PERIOD_WORDS, type NamedPeriod } from "./period-words";

export interface FollowUp {
  readonly period: NamedPeriod;
}

/** Spellings that the shared list covers with a stem ("~مبارح"), which an exact match needs in full. */
const FULL_FORMS: Readonly<Partial<Record<NamedPeriod, readonly string[]>>> = {
  today: ["النهاردا", "انهاردا", "النهارده", "انهارده"],
  yesterday: ["امبارح", "انبارح", "مبارح", "البارحه", "البارح"],
};

/** Joining words around the period, normalized. They carry no question of their own. */
const JOINING: ReadonlySet<string> = new Set(
  [
    "and", "what", "about", "how", "for", "on", "in", "same", "then", "ok", "okay", "so", "the", "please",
    "و", "طب", "طيب", "وطب", "عن", "وعن", "ماذا", "وماذا", "وايه", "ايه", "اخبار", "بالنسبه", "وبالنسبه", "في", "وفي", "نفس", "ونفس", "الكلام", "السؤال", "كمان", "وكمان", "يوم", "ويوم",
    "tab", "tayeb", "tayyeb", "w", "we", "wa", "3an", "fi", "nafs", "kaman", "youm", "yom",
  ].map(normalizeText),
);

/** Letters Arabic writes attached to the next word: and, for, in, so. */
const ATTACHED = ["و", "ل", "ب", "ف"];
/** The same in Arabizi, on the folded form: "wembare7", "wel esbo3". */
const ATTACHED_ARABIZI = ["wa", "w"];

const plainOf = (entry: string): string => normalizeText(entry.replace(/^@?~?/, ""));

/** Every exact spelling of each period: as written, and folded when it is Arabizi. */
const PHRASES: ReadonlyMap<string, NamedPeriod> = new Map(
  NAMED_PERIODS.flatMap((period) =>
    [...PERIOD_WORDS[period], ...(FULL_FORMS[period] ?? [])].flatMap((entry): [string, NamedPeriod][] => {
      const plain = plainOf(entry);
      const folded = arabiziForm(plain);
      return folded === null ? [[plain, period]] : [[plain, period], [folded, period]];
    }),
  ),
);

function periodOf(phrase: string, attached: readonly string[]): NamedPeriod | undefined {
  const whole = PHRASES.get(phrase);
  if (whole !== undefined) return whole;
  for (const letter of attached) {
    const rest = phrase.startsWith(letter) ? PHRASES.get(phrase.slice(letter.length)) : undefined;
    if (rest !== undefined) return rest;
  }
  return undefined;
}

/** The one period a bare follow-up names, or null when the text asks anything else. */
export function readFollowUp(question: string | undefined): FollowUp | null {
  if (question === undefined) return null;
  const text = normalizeText(question);
  if (text.length === 0) return null;
  const words = text.split(" ");
  // The Arabizi form folds word by word, so both forms keep the same positions.
  const folded = arabiziForm(text)?.split(" ");
  let from = 0;
  let to = words.length;
  const read = (): NamedPeriod | undefined =>
    periodOf(words.slice(from, to).join(" "), ATTACHED) ?? (folded && periodOf(folded.slice(from, to).join(" "), ATTACHED_ARABIZI));
  // Joining words are dropped one at a time, so a period that starts with one ("the day before") is seen whole.
  for (;;) {
    const period = read();
    if (period !== undefined) return { period };
    if (from < to && JOINING.has(words[from]!)) from += 1;
    else if (from < to && JOINING.has(words[to - 1]!)) to -= 1;
    else return null;
  }
}
