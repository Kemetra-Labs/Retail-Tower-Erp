import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1781 (RT-1748 AC d, AI-13): Insights presents the server's figures as given and never sums,
 * subtracts, divides or converts one. The static half of the evidence, as for the classic by-store
 * report (sales-by-store-no-arithmetic.test.ts): every file of `next/insights/`, comments removed.
 * Bars are sized in `sales-core/chartModel`, which the classic chart shares.
 */
const DIR = join(__dirname, "..", "..", "src", "next", "insights");
const FILES = readdirSync(DIR).filter((f) => /\.(ts|tsx)$/.test(f));

function code(file: string): string {
  return readFileSync(join(DIR, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const NUMERIC_CONVERSION =
  /\bparseFloat\b|\bparseInt\b|\bNumber\s*\(|\bBigInt\b|\.toFixed\b|\.toPrecision\b|\bMath\.|Intl\.NumberFormat/;
const ACCUMULATION = /\+=|-=|\*=|\/=|\.reduce\s*\(/;

describe("Insights does no arithmetic on figures", () => {
  test("the scan covers the folder", () => {
    expect(FILES.length).toBeGreaterThanOrEqual(6);
  });
  for (const file of FILES) {
    test(`${file} converts no figure to a number`, () => {
      expect(code(file)).not.toMatch(NUMERIC_CONVERSION);
    });
    test(`${file} accumulates nothing`, () => {
      expect(code(file)).not.toMatch(ACCUMULATION);
    });
  }
});
