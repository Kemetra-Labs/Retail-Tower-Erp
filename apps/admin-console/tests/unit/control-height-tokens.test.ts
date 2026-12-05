import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-959 (AC 5): control heights come from the tokens. `--control-h` (36px, the
 * desktop control) and `--target-touch` (44px, the compact touch target) are
 * declared once in tokens.css; a sizing declaration anywhere else that spells
 * 36px or 44px fails here.
 */

const root = process.cwd();
const SRC = join(root, "src");

/**
 * RT-969 (Shell v3, PR #131) owns these files and was in flight when this
 * landed; their touch targets move onto the tokens in its follow-up, not here.
 */
const RT969_SHELL = new Set([
  "src/shell/app-shell.css",
  "src/shell/scope-header.css",
  "src/shell/navigator.css",
]);

/**
 * RT-1717: the VNext frame (Concept D v2) is a separate, isolated design system under
 * `[data-ui=vnext]` with its own `--d-*` tokens and sizes; the RT-959 legacy tokens do not govern it.
 */
const isVNext = (file: string): boolean => file.startsWith("src/next/");

/** Every declaration that is not a custom property and spells 36px or 44px (any property). */
function vnextRawSizes(css: string): string[] {
  return css
    .split(/[;{}]/)
    .map((d) => d.trim())
    .filter((d) => d.includes(":") && !d.startsWith("--") && /\b(36|44)px\b/.test(d));
}

// CRLF-safe: a core.autocrlf checkout has CRLF files.
const stripComments = (css: string): string =>
  css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

const SIZING =
  /\b((?:min-|max-)?(?:height|width|block-size|inline-size)|top|inset-block-start)\s*:\s*[^;]*\b(36|44)px\b[^;]*;/g;

function rawControlHeights(): string[] {
  return cssFiles(SRC).flatMap((path) => {
    const file = relative(root, path).replace(/\\/g, "/");
    if (file === "src/styles/tokens.css" || RT969_SHELL.has(file)) return [];
    const css = stripComments(readFileSync(path, "utf8"));
    // RT-1717: VNext has its own tokens (--d-size-min 36px, --d-size-touch 44px), so the rule is
    // stricter there: no declaration other than a custom property may spell 36px or 44px at all.
    if (isVNext(file)) return vnextRawSizes(css).map((d) => `${file}: ${d}`);
    return [...css.matchAll(SIZING)].map((m) => `${file}: ${m[0].trim()}`);
  });
}

describe("control height tokens (RT-959)", () => {
  const tokens = stripComments(readFileSync(join(SRC, "styles/tokens.css"), "utf8"));

  test("tokens.css declares --control-h (36px) and --target-touch (44px)", () => {
    expect(tokens).toMatch(/--control-h:\s*36px;/);
    expect(tokens).toMatch(/--target-touch:\s*44px;/);
  });

  test("no stylesheet spells a 36px or 44px size outside the tokens", () => {
    expect(rawControlHeights()).toEqual([]);
  });

  test("VNext sizes come from --d-size-min / --d-size-touch (RT-1717)", () => {
    const vnext = stripComments(readFileSync(join(SRC, "next/vnext.css"), "utf8"));
    expect(vnext).toMatch(/--d-size-min:\s*36px;/);
    expect(vnext).toMatch(/--d-size-touch:\s*44px;/);
    expect(vnextRawSizes(vnext)).toEqual([]);
    // self-check: the stricter rule catches a raw size in any property, in a media block too
    expect(
      vnextRawSizes("@media (max-width:760px){.x{padding:44px 0;block-size:36px}}"),
    ).toHaveLength(2);
  });

  test("the guard catches a raw size (self-check)", () => {
    const sample = ".x { min-height: 36px; inline-size: max(100%, 44px); }";
    expect([...sample.matchAll(SIZING)]).toHaveLength(2);
  });
});
