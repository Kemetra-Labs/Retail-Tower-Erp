import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { arForm, arMinutes } from "@/next/arabicCount";
import { describe, expect, it } from "vitest";

// RT-1777: past 100 the last two digits pick the Arabic count form.
describe("arForm", () => {
  it.each([
    [1, 0],
    [2, 1],
    [3, 2],
    [10, 2],
    [11, 3],
    [100, 3],
    [101, 3],
    [103, 2],
    [110, 2],
    [111, 3],
  ] as const)("%i takes form %i", (n, form) => {
    expect(arForm(n)).toBe(form);
  });

  it("writes minutes with the matching noun", () => {
    expect(arMinutes(1)).toBe("دقيقة واحدة");
    expect(arMinutes(2)).toBe("دقيقتين");
    expect(arMinutes(103)).toBe("103 دقائق");
    expect(arMinutes(111)).toBe("111 دقيقة");
  });
});

// RT-1777, UX-12: VNext says «المتجر» for Store, as the shared catalog does (i18n-catalog test).
// Store names a merchant typed, such as «فرع المعادي», live in data, not in this copy.
describe("VNext Arabic store term", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : /\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );
  it("never writes «الفرع» or «الفروع»", () => {
    const hits = files(join(process.cwd(), "src/next")).filter((f) =>
      /(^|[^\p{L}])(ال)?(فرع|فروع)/u.test(readFileSync(f, "utf8")),
    );
    expect(hits).toEqual([]);
  });
});
