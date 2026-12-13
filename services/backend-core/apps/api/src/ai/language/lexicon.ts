/**
 * RT-1816 (W8 L-1) — the shared language core of the Tier-0 skills: the text normalizer and the
 * lexicon primitives, moved verbatim from the Manager Sales text handling (RT-1539 `msx.text.ts`) and
 * `msx-match/1` (`fold`, `normalizeText`, `compile`, `hits`), which Ops, Catalog and Shift already
 * reused. No behaviour change: every `*-match/1` matches exactly as before. A change here changes
 * every skill's match and needs a new match version.
 *
 * The invisible and joining characters are built from code points so that no control character sits
 * in the source (the E1 hostile-input pattern). A lexicon entry is a whole-word phrase, or, when it
 * starts with `~`, a substring (Arabic stems carry clitics); entries are normalized with the same
 * function as the text.
 */
const hex = (code: number): string => `\\u{${code.toString(16)}}`;
const range = (from: number, to: number = from): string => (from === to ? hex(from) : `${hex(from)}-${hex(to)}`);
const classOf = (...parts: string[]): RegExp => new RegExp(`[${parts.join("")}]`, "gu");

/** Bidirectional controls: Arabic letter mark, LRM/RLM, embeddings and overrides, isolates (X-5). */
const BIDI_CONTROLS = classOf(range(0x061c), range(0x200e, 0x200f), range(0x202a, 0x202e), range(0x2066, 0x2069));

/** What the matcher ignores: zero-width and bidi characters, tatweel, tashkeel and the superscript alef. */
const MATCH_IGNORABLES = classOf(
  range(0x061c),
  range(0x200b, 0x200f),
  range(0x202a, 0x202e),
  range(0x2066, 0x2069),
  range(0x0640),
  range(0x064b, 0x065f),
  range(0x0670),
);

const ARABIC_INDIC_DIGITS = classOf(range(0x0660, 0x0669));
const PERSIAN_DIGITS = classOf(range(0x06f0, 0x06f9));
const APOSTROPHES = classOf(range(0x27), range(0x2018, 0x2019), range(0x60), range(0x2bc));
/** Hamza-carrying alefs and alef wasla. */
const ALEF_VARIANTS = classOf(range(0x0622, 0x0623), range(0x0625), range(0x0671));

const ALEF = String.fromCodePoint(0x0627);
const YA = String.fromCodePoint(0x064a);
const ALEF_MAQSURA = new RegExp(hex(0x0649), "gu");
const TA_MARBUTA = new RegExp(hex(0x0629), "gu");
const HA = String.fromCodePoint(0x0647);

export function stripBidi(text: string): string {
  return text.replace(BIDI_CONTROLS, "");
}

/** NFKC, bidi controls, tashkeel and tatweel removed, digits folded to ASCII, lower case. */
export function fold(text: string): string {
  return text
    .normalize("NFKC")
    .replace(MATCH_IGNORABLES, "")
    .replace(ARABIC_INDIC_DIGITS, (d) => String(d.codePointAt(0)! - 0x0660))
    .replace(PERSIAN_DIGITS, (d) => String(d.codePointAt(0)! - 0x06f0))
    .toLowerCase();
}

/** The form the lexicon matches on: folded, alef/ya/ta marbuta unified, punctuation as one space. */
export function normalizeText(text: string): string {
  return fold(text)
    .replace(APOSTROPHES, "")
    .replace(ALEF_VARIANTS, ALEF)
    .replace(ALEF_MAQSURA, YA)
    .replace(TA_MARBUTA, HA)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A compiled lexicon: whole-word phrases (space-padded) and `~` stems, both normalized. */
interface Compiled {
  readonly words: readonly string[];
  readonly stems: readonly string[];
}

/** Shared by the four `*-match/1`: an entry is a whole-word phrase, or a `~` substring stem. */
export function compile(entries: readonly string[]): Compiled {
  const words: string[] = [];
  const stems: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith("~")) stems.push(normalizeText(entry.slice(1)));
    else words.push(` ${normalizeText(entry)} `);
  }
  return { words, stems };
}

export function hits(text: string, lexicon: Compiled): boolean {
  const padded = ` ${text} `;
  return lexicon.words.some((w) => padded.includes(w)) || lexicon.stems.some((s) => text.includes(s));
}
