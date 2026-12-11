import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1717: the VNext frame (src/next) is excluded from, or held to a narrower form of, five legacy
 * guard tests (code-splitting, control-height-tokens, icon-registry, page-header, tokens-identity)
 * because it carries its own design system. This file is the equivalent enforcement for it, so the
 * exclusion never means "unchecked":
 *   - weights: only the three bundled faces (400, 600, 700), never a shorthand number;
 *   - sizes: 36px / 44px only as the two size tokens (control-height-tokens applies the same rule);
 *   - headings: an `<h1>` only in the routed pages folder (page-header keeps checking the rest);
 *   - icons: the one raw-`<svg>` file is icons.tsx (icon-registry keeps checking everything else),
 *     besides the one data chart, Insights By day (RT-1781, RT-1748 D7), which draws no icon;
 *   - focus: an outline is only removed where a focus ring replaces it;
 *   - `!important`: pinned to a short list, so isolation never leans on it;
 *   - touch targets, reduced motion and forced colours keep their rules;
 *   - no HTML injection, no third-party host, no legacy import.
 */
const root = process.cwd();
const NEXT = join(root, "src/next");
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(readFileSync(join(NEXT, "vnext.css"), "utf8"));

function sources(dir: string): Array<{ file: string; code: string }> {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "fonts" ? [] : sources(path);
    return /\.(tsx?|css)$/.test(name)
      ? [{ file: relative(root, path).replace(/\\/g, "/"), code: readFileSync(path, "utf8") }]
      : [];
  });
}
const all = sources(NEXT);
const code = all.filter((s) => /\.tsx?$/.test(s.file));

describe("VNext type", () => {
  test("every numeric font weight, longhand or shorthand, is a bundled one: 400, 600, 700", () => {
    const longhand = [...css.matchAll(/font-weight:\s*(\d+)/g)].map((m) => m[1]);
    const shorthand = [...css.matchAll(/(?<![-\w])font:\s*(\d{3})\s/g)].map((m) => m[1]);
    expect([...new Set([...longhand, ...shorthand])].sort()).toEqual(["400", "600", "700"]);
    // self-check: both forms are seen
    expect(/(?<![-\w])font:\s*(\d{3})\s/.exec("a{font: 500 13px x}")?.[1]).toBe("500");
    expect(/font-weight:\s*(\d+)/.exec("a{font-weight: 500}")?.[1]).toBe("500");
  });
});

describe("VNext bidi (RT-1801)", () => {
  const cell = /<t[dh]\b[^>]*className=(?:"[^"]*|\{[^>]*?)\bd-num\b/;
  const worded =
    /className=(?:"[^"]*|\{[^>]*?)\bd-num\b[^>]*>\s*\{\s*(dateTimeLabel|dateTimeYearLabel|shortDate|asOfLabel|weekdayName|c\.(?!currency)\w+\(|t\()/;

  test("no table cell carries .d-num (inline-block takes the cell out of the table grid)", () => {
    expect(code.filter((s) => cell.test(s.code)).map((s) => s.file)).toEqual([]);
    // self-checks
    expect(cell.test('<td className="r d-num">')).toBe(true);
    expect(cell.test("<td className={`r ${x} d-num`}>")).toBe(true);
  });

  test("a worded date or a counted phrase is never forced LTR by .d-num", () => {
    expect(code.filter((s) => worded.test(s.code)).map((s) => s.file)).toEqual([]);
    // self-checks: one line, multi-line content, an expression class
    expect(worded.test('<span className="d-num">{dateTimeLabel(at, locale)}</span>')).toBe(true);
    expect(worded.test('<bdi className="d-num">\n  {asOfLabel(at, locale)}\n</bdi>')).toBe(true);
    expect(worded.test("<span className={`d-num`}>{c.loaded(n)}</span>")).toBe(true);
    expect(worded.test('<span className="d-num">{c.currency(code)}</span>')).toBe(false);
    expect(css).toMatch(/\.d-tnum\s*\{[^}]*unicode-bidi:\s*isolate/);
    expect(/\.d-tnum\s*\{[^}]*direction/.test(css)).toBe(false);
  });
});

describe("VNext structure", () => {
  test("an <h1> is written only in the routed pages folder", () => {
    const offenders = code.filter((s) => /<h1[\s>]/.test(s.code) && !s.file.includes("/pages/"));
    expect(offenders.map((s) => s.file)).toEqual([]);
  });

  test("the one raw <svg> file is icons.tsx, besides the By day chart and the pairing barcode", () => {
    const files = code.filter((s) => /<svg\b/.test(s.code)).map((s) => s.file);
    // RT-1798: the pairing code's Code 128 barcode is drawn as SVG, as the classic one (no package).
    expect(files.sort()).toEqual([
      "src/next/icons.tsx",
      "src/next/insights/DailyChart.tsx",
      "src/next/network/Barcode.tsx",
    ]);
  });

  test("no HTML injection and no third-party host in VNext sources", () => {
    for (const s of all) {
      expect(s.code, s.file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(/);
      expect(s.code, s.file).not.toMatch(/(?:src|href|url\()\s*[=(]?\s*["']?https?:\/\//);
    }
  });

  test("VNext imports no legacy feature or composition code", () => {
    for (const s of code) {
      const specs = [...s.code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] ?? "");
      for (const spec of specs) {
        // `sales-core` (RT-1723 D2), `stock-core` (RT-1724 D7) and `catalog-core` (RT-1734 D3) are the
        // approved neutral boundary edges.
        expect(spec, `${s.file} imports ${spec}`).not.toMatch(
          /^@\/(shell|auth|catalog(?!-core)|inventory|stores|operators|platform|sales(?!-core)|overview|devices|stock-discrepancies|count-sessions)\b/,
        );
      }
    }
  });
});

describe("VNext focus, motion and touch", () => {
  test("an outline is removed only where a focus ring replaces it", () => {
    const removals = css.match(/outline:\s*(?:0|none)\b/g) ?? [];
    expect(removals.length).toBeLessThanOrEqual(4);
    expect(css).toMatch(/\.d-input:focus-within\s*\{[^}]*box-shadow/);
    expect(css).toMatch(/\.d-ctl:focus\s*\{[^}]*box-shadow/);
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--d-focus\)/);
  });

  test("!important is limited to the known isolation and accessibility cases", () => {
    const important = (css.match(/[^;{}]+!important/g) ?? []).map((d) =>
      d.replace(/\s*!important/, "").trim(),
    );
    expect(important).toEqual([
      "letter-spacing: 0",
      "display: none",
      "inset-inline: 8px",
      "inline-size: auto",
      "transition: none",
      "animation: none",
    ]);
  });

  test("the phone block keeps the 44px target for chips, switches, segments and row buttons", () => {
    const phone = css.split("@media (max-width: 760px)").slice(1).join("\n");
    expect(phone).toMatch(/\.d-chip[\s\S]*min-block-size:\s*var\(--d-size-touch\)/);
    expect(phone).toMatch(/\.d-rowbtn\s*\{[^}]*var\(--d-size-touch\)/);
  });

  test("reduced motion and forced colours have their own blocks", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/@media \(forced-colors: active\)/);
  });
});
