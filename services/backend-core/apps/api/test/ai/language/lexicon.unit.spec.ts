/**
 * RT-1816 (W8 L-1) — the shared language core (`src/ai/language/lexicon.ts`) is the Manager Sales
 * normalizer and lexicon primitives moved verbatim. Proven here against a frozen copy of the
 * functions as they were on main before the move (`legacy`, below), over the matcher fixtures (every
 * gold question of msx, mox, mcx, msh and mst and the Sales descriptor examples) and their spelling
 * variants: bidi controls, zero-width marks, tashkeel, tatweel, hamza alefs, alef maqsura, ta marbuta,
 * Arabic-Indic and Persian digits, case and punctuation. Synthetic text only.
 */
import { compile, fold, hits, normalizeText, stripBidi } from "../../../src/ai/language/lexicon";
import { MSX_DESCRIPTOR } from "../../../src/ai/manager-sales/msx.descriptor";
import { MCX_CASES } from "../eval/manager-catalog/mcx.cases";
import { MOX_CASES } from "../eval/manager-ops/mox.cases";
import { MSX_CASES } from "../eval/manager-sales/msx.cases";
import { MSH_CASES } from "../eval/manager-shift/msh.cases";
import { MST_CASES } from "../eval/manager-stock/mst.cases";

// ---------------------------------------------------------------------------
// Frozen copy of main before RT-1816 (manager-sales/msx.text.ts and msx.matcher.ts). Do not edit:
// it is the oracle the moved code must equal.
// ---------------------------------------------------------------------------
const legacy = (() => {
  const hex = (code: number): string => `\\u{${code.toString(16)}}`;
  const range = (from: number, to: number = from): string => (from === to ? hex(from) : `${hex(from)}-${hex(to)}`);
  const classOf = (...parts: string[]): RegExp => new RegExp(`[${parts.join("")}]`, "gu");
  const BIDI_CONTROLS = classOf(range(0x061c), range(0x200e, 0x200f), range(0x202a, 0x202e), range(0x2066, 0x2069));
  const MATCH_IGNORABLES = classOf(range(0x061c), range(0x200b, 0x200f), range(0x202a, 0x202e), range(0x2066, 0x2069), range(0x0640), range(0x064b, 0x065f), range(0x0670));
  const ARABIC_INDIC_DIGITS = classOf(range(0x0660, 0x0669));
  const PERSIAN_DIGITS = classOf(range(0x06f0, 0x06f9));
  const APOSTROPHES = classOf(range(0x27), range(0x2018, 0x2019), range(0x60), range(0x2bc));
  const ALEF_VARIANTS = classOf(range(0x0622, 0x0623), range(0x0625), range(0x0671));
  const ALEF = String.fromCodePoint(0x0627);
  const YA = String.fromCodePoint(0x064a);
  const ALEF_MAQSURA = new RegExp(hex(0x0649), "gu");
  const TA_MARBUTA = new RegExp(hex(0x0629), "gu");
  const HA = String.fromCodePoint(0x0647);
  const stripBidiOld = (text: string): string => text.replace(BIDI_CONTROLS, "");
  const foldOld = (text: string): string =>
    text
      .normalize("NFKC")
      .replace(MATCH_IGNORABLES, "")
      .replace(ARABIC_INDIC_DIGITS, (d) => String(d.codePointAt(0)! - 0x0660))
      .replace(PERSIAN_DIGITS, (d) => String(d.codePointAt(0)! - 0x06f0))
      .toLowerCase();
  const normalizeOld = (text: string): string =>
    foldOld(text)
      .replace(APOSTROPHES, "")
      .replace(ALEF_VARIANTS, ALEF)
      .replace(ALEF_MAQSURA, YA)
      .replace(TA_MARBUTA, HA)
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const compileOld = (entries: readonly string[]) => {
    const words: string[] = [];
    const stems: string[] = [];
    for (const entry of entries) {
      if (entry.startsWith("~")) stems.push(normalizeOld(entry.slice(1)));
      else words.push(` ${normalizeOld(entry)} `);
    }
    return { words, stems };
  };
  const hitsOld = (text: string, lexicon: { words: readonly string[]; stems: readonly string[] }): boolean => {
    const padded = ` ${text} `;
    return lexicon.words.some((w) => padded.includes(w)) || lexicon.stems.some((s) => text.includes(s));
  };
  return { stripBidi: stripBidiOld, fold: foldOld, normalizeText: normalizeOld, compile: compileOld, hits: hitsOld };
})();

// ---------------------------------------------------------------------------
// The corpus
// ---------------------------------------------------------------------------
const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const MARKS = {
  alm: cp(0x061c),
  lrm: cp(0x200e),
  rlm: cp(0x200f),
  zwsp: cp(0x200b),
  zwnj: cp(0x200c),
  zwj: cp(0x200d),
  rlo: cp(0x202e),
  pdf: cp(0x202c),
  rli: cp(0x2067),
  pdi: cp(0x2069),
};
const FATHA = cp(0x064e);
const SHADDA = cp(0x0651);
const SUKUN = cp(0x0652);
const TATWEEL = cp(0x0640);
const SUPERSCRIPT_ALEF = cp(0x0670);
const ARABIC = /[ء-ي]/g;
const indic = (s: string, zero: number): string => s.replace(/\d/g, (d) => cp(zero + Number(d)));

const questionOf = (body: Readonly<Record<string, unknown>>): string[] => (typeof body["question"] === "string" ? [body["question"]] : []);
const FIXTURES = [
  ...MSX_CASES.flatMap((c) => questionOf(c.request)),
  ...MOX_CASES.flatMap((c) => questionOf(c.body)),
  ...MCX_CASES.flatMap((c) => questionOf(c.body)),
  ...MSH_CASES.flatMap((c) => questionOf(c.body)),
  ...MST_CASES.flatMap((c) => questionOf(c.body)),
  ...MSX_DESCRIPTOR.examples.map((e) => e.text),
];

function variantsOf(text: string): string[] {
  return [
    text,
    text.toUpperCase(),
    `«${text}»؟!`,
    `${MARKS.rlm}${text}${MARKS.lrm}`,
    `${MARKS.rlo}${text}${MARKS.pdf}`,
    `${MARKS.rli}${text}${MARKS.pdi}${MARKS.alm}`,
    text.split(" ").join(` ${MARKS.zwsp}`),
    text.replace(ARABIC, (ch) => `${ch}${MARKS.zwnj}`),
    text.replace(ARABIC, (ch) => `${ch}${MARKS.zwj}`),
    text.replace(ARABIC, (ch) => `${ch}${FATHA}`),
    text.replace(ARABIC, (ch) => `${ch}${SHADDA}${SUKUN}`),
    text.replace(ARABIC, (ch) => `${ch}${TATWEEL}`),
    text.replace(ARABIC, (ch) => `${ch}${SUPERSCRIPT_ALEF}`),
    text.replaceAll(cp(0x0627), cp(0x0623)),
    text.replaceAll(cp(0x0627), cp(0x0625)),
    text.replaceAll(cp(0x0627), cp(0x0622)),
    text.replaceAll(cp(0x0627), cp(0x0671)),
    text.replace(/ه(?=\s|$|[؟?!])/gu, cp(0x0629)),
    text.replace(/ي(?=\s|$|[؟?!])/gu, cp(0x0649)),
    `${text} 2026-11-03, 14 يوم، 2 weeks`,
    indic(`${text} 2026-11-03 14 يوم`, 0x0660),
    indic(`${text} 2 اسبوع 31 days`, 0x06f0),
    text.replaceAll(" ", " - "),
  ];
}

const EDGE = ["", " ", "...", "٠١٢٣٤٥٦٧٨٩", "۰۱۲۳۴۵۶۷۸۹", "ﻻ", "ﷲ", "Ｒａｎｋ ＳＴＯＲＥＳ", "don't", "don’t", "it`s", "ʼok", "maś"];
const CORPUS = [...new Set([...FIXTURES.flatMap(variantsOf), ...EDGE])];

describe("RT-1816 language core: lexicon.ts equals the pre-move Manager Sales code", () => {
  it("has a real corpus: every gold set contributes, plus every descriptor example", () => {
    expect(MSX_CASES.flatMap((c) => questionOf(c.request)).length).toBeGreaterThan(20);
    expect(MOX_CASES.flatMap((c) => questionOf(c.body)).length).toBeGreaterThan(20);
    expect(MCX_CASES.flatMap((c) => questionOf(c.body)).length).toBeGreaterThan(20);
    expect(MSH_CASES.flatMap((c) => questionOf(c.body)).length).toBeGreaterThan(15);
    expect(CORPUS.length).toBeGreaterThan(2000);
  });

  it("normalizeText, fold and stripBidi are identical to the frozen copy on every corpus string", () => {
    const differs = CORPUS.filter((s) => normalizeText(s) !== legacy.normalizeText(s) || fold(s) !== legacy.fold(s) || stripBidi(s) !== legacy.stripBidi(s));
    expect(differs).toEqual([]);
  });

  it("compile and hits are identical to the frozen copy, as words and as `~` stems", () => {
    const entries = FIXTURES.flatMap((q) => normalizeText(q).split(" ").slice(0, 3)).filter((w) => w !== "");
    const lexicon = [...entries.slice(0, 200), ...entries.slice(0, 200).map((w) => `~${w}`)];
    // RT-1847: entries without `@` compile exactly as before; the Arabizi part stays empty.
    const { arabizi, ...plain } = compile(lexicon);
    expect(plain).toEqual(legacy.compile(lexicon));
    expect(arabizi).toEqual({ words: [], stems: [] });
    const compiled = compile(lexicon.slice(0, 40));
    const old = legacy.compile(lexicon.slice(0, 40));
    const texts = CORPUS.map((s) => normalizeText(s));
    expect(texts.filter((t) => hits(t, compiled) !== legacy.hits(t, old))).toEqual([]);
    // Not vacuous: the corpus has texts that hit and texts that do not.
    expect(new Set(texts.map((t) => hits(t, compiled)))).toEqual(new Set([true, false]));
  });

  describe("the normalization, stated", () => {
    it("removes bidi controls and zero-width marks", () => {
      const text = `${MARKS.rlo}rank${MARKS.pdf}${MARKS.zwsp} ${MARKS.rli}stores${MARKS.pdi}${MARKS.alm}${MARKS.lrm}${MARKS.rlm}`;
      expect(normalizeText(text)).toBe("rank stores");
      expect(stripBidi(`${MARKS.rlo}A${MARKS.pdf}${MARKS.rli}B${MARKS.pdi}`)).toBe("AB");
      // stripBidi keeps zero-width (non-bidi) marks: it is the display cleaner, not the matcher.
      expect(stripBidi(`A${MARKS.zwsp}B`)).toBe(`A${MARKS.zwsp}B`);
    });

    it("removes tashkeel, shadda, sukun, the superscript alef and tatweel", () => {
      const plain = "مبيعات";
      const marked = [...plain].map((ch) => `${ch}${FATHA}${SHADDA}${SUKUN}${SUPERSCRIPT_ALEF}${TATWEEL}`).join("");
      expect(normalizeText(marked)).toBe(plain);
    });

    it("folds Arabic-Indic and Persian digits to ASCII", () => {
      expect(normalizeText("٢٠٢٦-١١-٠٣")).toBe("2026 11 03");
      expect(fold("۱۴ يوم")).toBe("14 يوم");
    });

    it("unifies hamza alefs and alef wasla to alef, alef maqsura to ya, ta marbuta to ha", () => {
      expect(normalizeText(`${cp(0x0623)}${cp(0x0625)}${cp(0x0622)}${cp(0x0671)}`)).toBe(cp(0x0627).repeat(4));
      expect(normalizeText(`علي${cp(0x0649)} الفاتور${cp(0x0629)}`)).toBe(`علي${cp(0x064a)} الفاتور${cp(0x0647)}`);
    });

    it("lower-cases, applies NFKC, drops apostrophes and turns punctuation runs into one space", () => {
      expect(normalizeText("  Ｒａｎｋ — My   STORES?!  ")).toBe("rank my stores");
      expect(normalizeText("didn't don’t")).toBe("didnt dont");
    });

    it("matches a word whole, a stem as a substring", () => {
      const lexicon = compile(["rank", "~مرتجع"]);
      expect(hits(normalizeText("Rank my stores"), lexicon)).toBe(true);
      expect(hits(normalizeText("ranking"), lexicon)).toBe(false);
      expect(hits(normalizeText("كم المرتجعات"), lexicon)).toBe(true);
    });
  });
});
