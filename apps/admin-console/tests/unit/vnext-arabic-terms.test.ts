import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { arForm, arMinutes } from "@/next/arabicCount";
import { describe, expect, it } from "vitest";

// RT-1777: past 100 the last two digits pick the Arabic count form.
describe("arForm", () => {
  it.each([
    [0, 4],
    [1, 0],
    [2, 1],
    [3, 2],
    [10, 2],
    [11, 3],
    [99, 3],
    [100, 4],
    [101, 4],
    [102, 4],
    [103, 2],
    [110, 2],
    [111, 3],
    [200, 4],
  ] as const)("%i takes form %i", (n, form) => {
    expect(arForm(n)).toBe(form);
  });

  it("writes minutes with the matching noun", () => {
    expect(arMinutes(1)).toBe("دقيقة واحدة");
    expect(arMinutes(2)).toBe("دقيقتين");
    expect(arMinutes(103)).toBe("103 دقائق");
    expect(arMinutes(111)).toBe("111 دقيقة");
    expect(arMinutes(100)).toBe("100 دقيقة");
  });
});

// RT-1777, UX-12: VNext says «المتجر» for Store and «الفلاتر» for filters, as the shared catalog
// does (i18n-catalog test). Store names a merchant typed, such as «فرع المعادي», live in data.
describe("VNext Arabic glossary", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : /\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  /** The source without comments, so a note about an old word is not a hit. */
  const code = (f: string): string =>
    readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const sources = files(join(process.cwd(), "src/next")).map((f) => [f, code(f)] as const);
  // An optional و/ف/ب/ل/ك and ال/لل before the word: بالفرع, للفرع, والفروع, لفرع.
  const BRANCH = /(?<!\p{L})[وفبلك]?(?:ال|لل)?(?:فرع|فروع)/u;
  const FILTER_WORDS = /عوامل التصفية|عامل تصفية/u;

  it("never writes «الفرع» or «الفروع», with or without a prefix", () => {
    expect(sources.filter(([, s]) => BRANCH.test(s)).map(([f]) => f)).toEqual([]);
  });
  it("never writes «عوامل التصفية»", () => {
    expect(sources.filter(([, s]) => FILTER_WORDS.test(s)).map(([f]) => f)).toEqual([]);
  });
  it("the guard catches the prefixed forms", () => {
    for (const s of ["بالفرع", "للفرع", "والفروع", "لفرع", "الفرع", "فروعي", "كفرع"]) {
      expect(BRANCH.test(`"${s}"`), s).toBe(true);
    }
    for (const s of ["المتجر", "تفرع"]) expect(BRANCH.test(`"${s}"`), s).toBe(false);
  });
});
