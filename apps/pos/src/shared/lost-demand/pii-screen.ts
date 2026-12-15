/**
 * RT-1836 — the client copy of the lost-demand description screen (Backend-Core
 * `apps/api/src/catalog/lost-demand/pii-screen.ts`, RT-1695, decision record RT-1646 §4).
 *
 * Pure and platform-neutral (no Node or DOM API), shared by the renderer (to tell the cashier before
 * anything is queued) and the main process (which re-runs it on every IPC request: the renderer is never
 * trusted). Backend-Core stays authoritative (422 `pii_suspected`); this copy only spares the cashier a
 * refusal that would come back later, when the customer has gone. `pii-screen.test.ts` runs the server
 * spec's cases against it, so a drift between the two shows as a failing test.
 *
 * The raw description is checked for control characters, then NORMALISED (NFC, trimmed, inner white space
 * collapsed) and refused when it holds:
 *   1. `digit_run`      — 7 or more digits in a row once spaces, dashes and dots are removed, Western and
 *                         Arabic-Indic (U+0660–U+0669, U+06F0–U+06F9) alike;
 *   2. `contact_marker` — `@` (or the full-width at sign), `http`, `www.`, or `+` followed by a digit;
 *   3. `honorific_name` — an honorific from a short closed list followed by another word;
 *   4. `too_long`       — more than 60 characters (code points);
 *   5. `control_char`   — a C0/C1 control character or a bidi embedding, override or isolate.
 * The client adds one rule the server applies at its body check (400): `too_short`, fewer than 2
 * characters once normalised.
 *
 * Every non-ASCII character is written as an escape, never literally. A verdict names the rule only: the
 * refused value is never logged, stored or echoed.
 */

/** The longest accepted description, in characters (code points). */
export const DESCRIPTION_MAX_CHARS = 60;
/** The shortest accepted description, in characters, once normalised (the contract's body rule). */
const DESCRIPTION_MIN_CHARS = 2;

type LostDemandPiiRule =
  | 'digit_run'
  | 'contact_marker'
  | 'honorific_name'
  | 'too_long'
  | 'control_char';

export type LostDemandDescriptionRule = LostDemandPiiRule | 'too_short';

/** An accepted verdict carries the normalised value; a refusal names the rule only, never the value. */
export type PiiVerdict =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly rule: LostDemandPiiRule };

export type DescriptionVerdict =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly rule: LostDemandDescriptionRule };

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

/** Spaces (any Unicode white space), dashes (ASCII, U+2010–U+2015, U+2212 minus) and dots (ASCII, U+06D4). */
const SEPARATORS = /[\s\-‐-―−.۔]/gu;

const SEVEN_DIGITS = /[0-9]{7}/;
const PLUS_DIGIT = /\+[0-9]/;
/** `@`, the full-width at sign U+FF20, `http` and `www.`, in any case. */
const CONTACT_MARKERS = /@|＠|http|www\./iu;

/**
 * The closed honorific list, lower case (a trailing dot is ignored): Mr, Mrs, Ms, Miss, Dr, and the Arabic
 * ustadh (with and without the hamza and the article), madam, al-sayyid and al-sayyida.
 */
const HONORIFICS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'أستاذ',
  'استاذ',
  'الأستاذ',
  'الاستاذ',
  'مدام',
  'السيد',
  'السيدة',
]);

/** C0 and C1 controls, and the bidi embeddings, overrides (U+202A–U+202E) and isolates (U+2066–U+2069). */
function isControl(cp: number): boolean {
  return (
    cp <= 0x1f ||
    (cp >= 0x7f && cp <= 0x9f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069)
  );
}

/** True when the value holds a C0/C1 control, a bidi embedding/override or a bidi isolate. */
export function hasControl(value: string): boolean {
  for (const ch of value) if (isControl(ch.codePointAt(0) ?? 0)) return true;
  return false;
}

/** NFC, trimmed, every run of white space collapsed to one space. */
function normaliseDescription(raw: string): string {
  return raw.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

/** The number of characters (code points), as Postgres `length()` counts them. */
export function charCount(value: string): number {
  return Array.from(value).length;
}

/** Arabic-Indic and Extended Arabic-Indic digits mapped to Western digits; every other character unchanged. */
function westernDigits(value: string): string {
  let out = '';
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= ARABIC_INDIC_ZERO && cp <= ARABIC_INDIC_ZERO + 9)
      out += String(cp - ARABIC_INDIC_ZERO);
    else if (cp >= EXTENDED_ARABIC_INDIC_ZERO && cp <= EXTENDED_ARABIC_INDIC_ZERO + 9)
      out += String(cp - EXTENDED_ARABIC_INDIC_ZERO);
    else out += ch;
  }
  return out;
}

function hasHonorificName(value: string): boolean {
  const words = value.split(' ');
  for (let i = 0; i < words.length - 1; i++) {
    const word = words[i] ?? '';
    if (HONORIFICS.has(word.toLowerCase().replace(/\.$/u, ''))) return true;
  }
  return false;
}

/**
 * The server's screen of a raw description, rule for rule. Control characters are checked on the raw value
 * (normalising would turn a tab or a line break into a space); every other rule on the normalised value,
 * which an accepted verdict carries.
 */
export function screenDescription(raw: string): PiiVerdict {
  if (hasControl(raw)) return { ok: false, rule: 'control_char' };
  const value = normaliseDescription(raw);
  if (charCount(value) > DESCRIPTION_MAX_CHARS) return { ok: false, rule: 'too_long' };
  const compact = westernDigits(value).replace(SEPARATORS, '');
  if (SEVEN_DIGITS.test(compact)) return { ok: false, rule: 'digit_run' };
  if (CONTACT_MARKERS.test(value) || PLUS_DIGIT.test(compact))
    return { ok: false, rule: 'contact_marker' };
  if (hasHonorificName(value)) return { ok: false, rule: 'honorific_name' };
  return { ok: true, value };
}

/** The full client check of a typed description: the screen, then the 2-character minimum. */
export function checkDescription(raw: string): DescriptionVerdict {
  const verdict = screenDescription(raw);
  if (!verdict.ok) return verdict;
  if (charCount(verdict.value) < DESCRIPTION_MIN_CHARS) return { ok: false, rule: 'too_short' };
  return verdict;
}
