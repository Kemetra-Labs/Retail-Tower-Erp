/**
 * RTV-123 (RTV-31 slice 6a, part 2): a product's tax category is one of a fixed
 * list, and this is the one converter every write path uses to get there.
 *
 * Only text that clearly names a category is converted to it. Anything else,
 * "0%" included (zero-rated or exempt: nobody has said), is UNCLEAR: a form
 * stores it as `unclassified`, and an import leaves an existing product as it
 * is. Text stored before the list is not rewritten; every reader treats a value
 * outside the list as undecided.
 */
export const TAX_CATEGORIES = ["standard", "zero_rated", "exempt", "other", "unclassified"] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

/** The categories somebody has decided on; every other stored text is undecided. */
export const DECIDED_TAX_CATEGORIES = ["standard", "zero_rated", "exempt", "other"] as const;

const ARABIC_MARKS = /[\u{064B}-\u{065F}\u{0670}\u{0640}\u{200E}\u{200F}\u{061C}]/gu;
const ARABIC_DIGITS = /[\u{0660}-\u{0669}\u{06F0}-\u{06F9}]/gu;
/** A spreadsheet stores a cell shown as 14% as the fraction, with its binary rounding (0.14000000000000001). */
const FRACTION = /^0?\.\d+$/;
const PERCENTAGE = /^(\d{1,3}(?:\.\d{1,4})?) ?%$/;

/** Case, spacing, Arabic spelling variants and digit scripts never change the meaning. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(ARABIC_MARKS, "")
    .replace(/[\u{0623}\u{0625}\u{0622}\u{0671}]/gu, "\u{0627}")
    .replace(/\u{0649}/gu, "\u{064A}")
    .replace(/\u{0629}/gu, "\u{0647}")
    .replace(ARABIC_DIGITS, (digit) => String(digit.codePointAt(0)! & 0xf))
    .replace(/\u{066A}/gu, "%")
    .replace(/\u{066B}/gu, ".")
    .replace(/(?<=\p{L})[_-]+(?=\p{L})/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** The words that name each category, in English and Arabic. */
const WORDS: Readonly<Record<TaxCategory, readonly string[]>> = {
  standard: [
    "standard",
    "standard rate",
    "standard rated",
    "14",
    "vat 14",
    "vat 14%",
    "14% vat",
    "ضريبة 14%",
    "خاضع 14%",
    "خاضعة 14%",
  ],
  zero_rated: ["zero rated", "zero rate", "صفرية", "صفري", "سعر صفر", "خاضع بسعر صفر", "خاضعة بسعر صفر"],
  exempt: ["exempt", "vat exempt", "معفى", "معفاة", "معفي من الضريبة", "معفاة من الضريبة"],
  other: [
    "other",
    "other rate",
    "another rate",
    "schedule tax",
    "table tax",
    "another rate or schedule tax",
    "ضريبة جدول",
    "ضريبة الجدول",
    "نسبة أخرى",
    "نسبة أخرى أو ضريبة جدول",
  ],
  unclassified: ["unclassified", "not decided", "not decided yet", "غير محدد", "غير محددة", "لم تحدد بعد"],
};

const BY_WORD = new Map<string, TaxCategory>(
  TAX_CATEGORIES.flatMap((category) => WORDS[category].map((word) => [normalize(word), category] as const)),
);

/** A percentage names a rate: 14 is the standard one, 0 is unclear, any other is another rate. */
function ofPercentage(text: string): TaxCategory | null {
  const match = PERCENTAGE.exec(text);
  if (match === null) return null;
  const rate = Number(match[1]);
  if (rate === 14) return "standard";
  return rate > 0 && rate <= 100 ? "other" : null;
}

/** The category `text` clearly names, or null when it is unclear. */
export function clearTaxCategoryOf(text: string): TaxCategory | null {
  const key = normalize(text);
  if (FRACTION.test(key) && Math.abs(Number(key) - 0.14) < 1e-9) return "standard";
  return BY_WORD.get(key) ?? ofPercentage(key);
}

/**
 * The category an import gives a product that already exists, or null to leave
 * the product's own: a cell that says "not decided" is no reason to undo a decision.
 */
export function importedTaxCategoryOf(text: string): TaxCategory | null {
  const category = clearTaxCategoryOf(text);
  return category === "unclassified" ? null : category;
}

/** What a write stores for `text`: unclear text is `unclassified`. */
export function storedTaxCategoryOf(text: string): TaxCategory {
  return clearTaxCategoryOf(text) ?? "unclassified";
}
