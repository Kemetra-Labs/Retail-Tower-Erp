/**
 * RT-1816 (W8 L-1) — the shared language core of the Tier-0 skills: the text normalizer and the
 * lexicon primitives, moved verbatim from the Manager Sales text handling (RT-1539 `msx.text.ts`) and
 * `msx-match/1` (`fold`, `normalizeText`, `compile`, `hits`), which Ops, Catalog and Shift already
 * reused. No behaviour change: every `*-match/1` matches exactly as before. A change here changes
 * every skill's match and needs a new match version. RT-1847 added the Arabizi form and `@` entries
 * below; entries without `@` match exactly as before, so a skill with no `@` entry keeps its version
 * (`mcx-match/1`), and Sales, Shift and Ops moved to `*-match/2`.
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

// ---------------------------------------------------------------------------
// RT-1847 — Arabizi (Franco-Arabic: Arabic typed in Latin letters and digits, "be3na kam enaharda")
// ---------------------------------------------------------------------------

/**
 * Words that mark a text as Arabizi although they carry no digit: distinctive Egyptian spellings,
 * none an English word. Matched as written (never folded: "all" must not pass for "el"). A one-word
 * `@` entry without a digit must be one of these.
 */
const ARABIZI_MARKERS: ReadonlySet<string> = new Set([
  "el",
  "elly",
  "elli",
  "illi",
  "ely",
  "meen",
  "mein",
  "kam",
  "kaam",
  "leh",
  "leih",
  "eh",
  "eih",
  "naharda",
  "enaharda",
  "ennaharda",
  "elnaharda",
  "bokra",
  "bukra",
  "sakkar",
  "sakar",
  "emsah",
  "mabe3at",
  "wardeya",
  "wardeyat",
  "wardeyet",
  "dorg",
  "nehaey",
  "emta",
  "ersel",
  "ersello",
]);

const LATIN_TOKEN = /^[a-z0-9]+$/;
const HAS_LETTER = /[a-z]/;
/** 2 ء/ق, 3 ع, 5 خ, 6 ط, 7 ح, 8 غ, 9 ص. */
const HAS_ARABIZI_DIGIT = /[2356789]/;
/**
 * Digit-bearing tokens that are English or codes, never Arabizi: ordinals and times (2nd, 3pm),
 * short codes (q3, a3, b7, mp3, 5g), letter-digit-letter (b2b, h2o), a word with a number (covid19).
 * Known leak: a brand token such as "iphone7" or "top5" opens the gate; only `@` entries can then hit,
 * and they are checked at load to be Arabizi-specific, so the risk is a rare extra match, never a lost refusal.
 */
const ENGLISH_DIGIT_TOKENS: readonly RegExp[] = [
  /^\d+(?:st|nd|rd|th|am|pm)$/,
  /^[a-z]{1,2}\d+$/,
  /^\d+[a-z]{1,2}$/,
  /^[a-z]\d[a-z]$/,
  /^[a-z]+\d{2,}$/,
];

/**
 * The folded form of one Latin token. Order matters: digraphs first (so "s7" stays s+h, never sh),
 * then single letters and digits, then vowel runs to `a`, then doubled letters to one.
 */
function foldArabiziToken(token: string): string {
  return token
    .replace(/kh/g, "5")
    .replace(/gh/g, "8")
    .replace(/sh|ch/g, "x")
    .replace(/q/g, "2")
    .replace(/7/g, "h")
    .replace(/9/g, "s")
    .replace(/6/g, "t")
    .replace(/j/g, "g")
    .replace(/[aeiouy]+/g, "a")
    .replace(/(.)\1+/g, "$1");
}

/** A digit-bearing token that reads as Arabizi: letters around an Arabizi digit, not "b2b" or "q3". */
function isArabiziDigitToken(token: string): boolean {
  if (!LATIN_TOKEN.test(token) || !HAS_LETTER.test(token) || !HAS_ARABIZI_DIGIT.test(token)) return false;
  // "be3na", "2fel", "esbo3", "7agat": at least two letters, and not an English or code shape.
  if (token.replace(/[0-9]/g, "").length < 2) return false;
  return !ENGLISH_DIGIT_TOKENS.some((shape) => shape.test(token));
}

/**
 * The Arabizi form of a normalized text, or `null` when the text does not read as Arabizi. The gate
 * opens on a token with an Arabizi digit ("be3na") or on a marker word ("enaharda"); English text
 * keeps its exact `*-match/1` behaviour because no `@` entry can hit while the gate is closed.
 */
export function arabiziForm(text: string): string | null {
  if (text.length === 0) return null;
  const tokens = text.split(" ");
  const folded = tokens.map((token) => (LATIN_TOKEN.test(token) && HAS_LETTER.test(token) ? foldArabiziToken(token) : token));
  const open = tokens.some((token) => isArabiziDigitToken(token) || ARABIZI_MARKERS.has(token));
  return open ? folded.join(" ") : null;
}

/** Reject at load an `@` entry that could hit plain English after folding (review finding 3). */
function checkArabiziEntry(entry: string, folded: string, stem: boolean): void {
  const words = folded.split(" ");
  const raw = normalizeText(entry.replace(/^@~?/, ""));
  // The digit is checked on the entry as written: 7, 9 and 6 fold to letters.
  const hasDigit = HAS_ARABIZI_DIGIT.test(entry);
  const ok = stem ? hasDigit && folded.length >= 4 : words.length > 1 || hasDigit || ARABIZI_MARKERS.has(raw);
  if (!ok) throw new Error(`Arabizi lexicon entry is too weak: ${entry}`);
}

// ---------------------------------------------------------------------------
// Compile and match
// ---------------------------------------------------------------------------

interface WordsAndStems {
  readonly words: readonly string[];
  readonly stems: readonly string[];
}

/**
 * A compiled lexicon: whole-word phrases (space-padded) and `~` stems, both normalized; plus, since
 * RT-1847, the `@` Arabizi entries folded with the Arabizi form (`@phrase` whole words, `@~stem`).
 */
export interface Compiled extends WordsAndStems {
  readonly arabizi: WordsAndStems;
}

/**
 * Shared by the Tier-0 matchers: an entry is a whole-word phrase, or a `~` substring stem. An entry
 * starting with `@` is Arabizi and matches the Arabizi form only. Entries without `@` compile and
 * match exactly as in `*-match/1`.
 */
export function compile(entries: readonly string[]): Compiled {
  const words: string[] = [];
  const stems: string[] = [];
  const aWords: string[] = [];
  const aStems: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith("@")) {
      const stem = entry.startsWith("@~");
      const folded = normalizeText(entry.slice(stem ? 2 : 1))
        .split(" ")
        .map(foldArabiziToken)
        .join(" ");
      checkArabiziEntry(entry, folded, stem);
      if (stem) aStems.push(folded);
      else aWords.push(` ${folded} `);
    } else if (entry.startsWith("~")) stems.push(normalizeText(entry.slice(1)));
    else words.push(` ${normalizeText(entry)} `);
  }
  return { words, stems, arabizi: { words: aWords, stems: aStems } };
}

function hitsForm(text: string, lexicon: WordsAndStems): boolean {
  const padded = ` ${text} `;
  return lexicon.words.some((w) => padded.includes(w)) || lexicon.stems.some((s) => text.includes(s));
}

export function hits(text: string, lexicon: Compiled): boolean {
  if (hitsForm(text, lexicon)) return true;
  if (lexicon.arabizi.words.length === 0 && lexicon.arabizi.stems.length === 0) return false;
  const form = arabiziForm(text);
  return form !== null && hitsForm(form, lexicon.arabizi);
}

/**
 * RT-1847 — the text with every entry of `lexicon` cut out, on both forms, for the R7 rule (a
 * relative "who closed" excuses its own words only). Returns the plain text without the plain
 * entries and the Arabizi form (computed once, before cutting) without the Arabizi entries.
 */
export function cutOut(text: string, lexicon: Compiled): { readonly plain: string; readonly arabizi: string | null } {
  const cut = (form: string, entries: WordsAndStems): string => {
    let rest = ` ${form} `;
    for (const word of entries.words) rest = rest.split(word).join(" ");
    for (const stem of entries.stems) rest = rest.split(stem).join(" ");
    return rest.trim();
  };
  const form = arabiziForm(text);
  return { plain: cut(text, lexicon), arabizi: form === null ? null : cut(form, lexicon.arabizi) };
}

/** Whether `lexicon` hits a text already cut by `cutOut` (the gate was decided before the cut). */
export function hitsCut(cut: { readonly plain: string; readonly arabizi: string | null }, lexicon: Compiled): boolean {
  return hitsForm(cut.plain, lexicon) || (cut.arabizi !== null && hitsForm(cut.arabizi, lexicon.arabizi));
}
