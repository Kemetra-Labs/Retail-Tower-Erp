/**
 * RT-1695 — the description screen of the lost-demand record (decision record RT-1646 §4). Pure; the server is
 * authoritative (422 `pii_suspected`), and the POS runs the same rule before it queues an event.
 *
 * The raw description is checked for control characters, then NORMALISED (NFC, trimmed, inner white space
 * collapsed) and refused when it holds:
 *   1. `digit_run`      — 7 or more digits in a row once spaces, dashes and dots are removed, Western and
 *                         Arabic-Indic (U+0660–U+0669, U+06F0–U+06F9) alike: a phone number or a 14-digit Egyptian
 *                         national id. A barcode belongs in `barcode`, not here.
 *   2. `contact_marker` — `@` (or the full-width at sign), `http`, `www.`, or `+` followed by a digit.
 *   3. `honorific_name` — an honorific from a short closed list followed by another word. Names cannot be detected
 *                         reliably; the 60-character cap and the cashier copy are the main control (record §4.3).
 *   4. `too_long`       — more than 60 characters (code points, as Postgres `length()` counts them).
 *   5. `control_char`   — a C0/C1 control character or a bidi embedding, override or isolate.
 *
 * Every non-ASCII character is written here as an escape or a code point, never literally (no bidi or Arabic
 * character in the source). The verdict names the rule only: the refused value is never logged, stored or echoed.
 */

/** The longest accepted description, in characters (code points). */
export const DESCRIPTION_MAX_CHARS = 60;

type PiiRule = "digit_run" | "contact_marker" | "honorific_name" | "too_long" | "control_char";

/** An accepted verdict carries the normalised value; a refusal names the rule only, never the value. */
export type PiiVerdict = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly rule: PiiRule };

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

/** Spaces (any Unicode white space), dashes (ASCII, U+2010–U+2015, U+2212 minus) and dots (ASCII, U+06D4). */
const SEPARATORS = /[\s\-\u2010-\u2015\u2212.\u06d4]/gu;

const SEVEN_DIGITS = /[0-9]{7}/;
const PLUS_DIGIT = /\+[0-9]/;
/** `@`, the full-width at sign U+FF20, `http` and `www.`, in any case. */
const CONTACT_MARKERS = /@|\uff20|http|www\./iu;

/**
 * The closed honorific list, lower case (a trailing dot is ignored): Mr, Mrs, Ms, Miss, Dr, and the Arabic
 * ustadh (with and without the hamza and the article), madam, al-sayyid and al-sayyida.
 */
const HONORIFICS: ReadonlySet<string> = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "\u0623\u0633\u062a\u0627\u0630",
  "\u0627\u0633\u062a\u0627\u0630",
  "\u0627\u0644\u0623\u0633\u062a\u0627\u0630",
  "\u0627\u0644\u0627\u0633\u062a\u0627\u0630",
  "\u0645\u062f\u0627\u0645",
  "\u0627\u0644\u0633\u064a\u062f",
  "\u0627\u0644\u0633\u064a\u062f\u0629",
]);

/** C0 and C1 controls, and the bidi embeddings, overrides (U+202A–U+202E) and isolates (U+2066–U+2069). */
function isControl(cp: number): boolean {
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
}

function hasControl(value: string): boolean {
  for (const ch of value) if (isControl(ch.codePointAt(0) ?? 0)) return true;
  return false;
}

/** NFC, trimmed, every run of white space collapsed to one space. */
function normaliseDescription(raw: string): string {
  return raw.normalize("NFC").trim().replace(/\s+/gu, " ");
}

/** The number of characters (code points), as Postgres `length()` counts them. */
export function charCount(value: string): number {
  let n = 0;
  for (const _ of value) n += 1;
  return n;
}

/** Arabic-Indic and Extended Arabic-Indic digits mapped to Western digits; every other character unchanged. */
function westernDigits(value: string): string {
  let out = "";
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= ARABIC_INDIC_ZERO && cp <= ARABIC_INDIC_ZERO + 9) out += String(cp - ARABIC_INDIC_ZERO);
    else if (cp >= EXTENDED_ARABIC_INDIC_ZERO && cp <= EXTENDED_ARABIC_INDIC_ZERO + 9) out += String(cp - EXTENDED_ARABIC_INDIC_ZERO);
    else out += ch;
  }
  return out;
}

function hasHonorificName(value: string): boolean {
  const words = value.split(" ");
  for (let i = 0; i < words.length - 1; i++) {
    if (HONORIFICS.has(words[i]!.toLowerCase().replace(/\.$/u, ""))) return true;
  }
  return false;
}

/**
 * The screen of a raw description. Control characters are checked on the raw value (normalising would turn a tab or
 * a line break into a space); every other rule on the normalised value, which an accepted verdict carries.
 */
export function screenDescription(raw: string): PiiVerdict {
  if (hasControl(raw)) return { ok: false, rule: "control_char" };
  const value = normaliseDescription(raw);
  if (charCount(value) > DESCRIPTION_MAX_CHARS) return { ok: false, rule: "too_long" };
  const compact = westernDigits(value).replace(SEPARATORS, "");
  if (SEVEN_DIGITS.test(compact)) return { ok: false, rule: "digit_run" };
  if (CONTACT_MARKERS.test(value) || PLUS_DIGIT.test(compact)) return { ok: false, rule: "contact_marker" };
  if (hasHonorificName(value)) return { ok: false, rule: "honorific_name" };
  return { ok: true, value };
}
