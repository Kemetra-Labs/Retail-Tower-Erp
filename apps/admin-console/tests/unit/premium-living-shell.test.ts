import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1708 phase 1 (DESIGN.md §14.3, §14.5): the scoped Premium Living shell chrome. The roles live
 * in the `.pl-shell` blocks of tokens.css and are read by src/styles/premium-living-shell.css for
 * the sidebar, the top bar, the scope controls, the navigator and the compact drawer only. Pinned
 * here: the roles repeat the §14.3 values of the page scope, the pairs that occur on the real chrome
 * surfaces reach their contrast (flat pairs only; G3 checks rendered surfaces), and the containment
 * rules (the shell layer is scoped, adds no hex, font, remote call or image, does not point the
 * existing role names at the target roles for the page area, and only the tenant AppShell opts in).
 */
const root = process.cwd();
// CRLF-safe: a core.autocrlf checkout has CRLF files.
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const tokens = strip(read("src/styles/tokens.css"));
const layer = strip(read("src/styles/premium-living-shell.css"));

/** The custom properties of the rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`rule ${selector} not found`);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
}

const SCOPE = ":is(.pl-scope, .content:has(.pl-scope))";
const scopeLight = rule(tokens, SCOPE);
const scopeDark = rule(tokens, `[data-theme="dark"] ${SCOPE}`);
const shellLight = rule(tokens, ".pl-shell");
const shellDark = rule(tokens, '[data-theme="dark"] .pl-shell');

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The dark block only overrides what differs; the sidebar roles are the same in both themes and
// are inherited from the light block, so a dark palette is the light one with the dark overrides.
const themes = [
  ["light", shellLight],
  ["dark", { ...shellLight, ...shellDark }],
] as const;

describe("RT-1708 shell roles", () => {
  test.each([
    ["light", shellLight, scopeLight],
    ["dark", shellDark, scopeDark],
  ] as const)(
    "%s: every §14.3 role the shell repeats equals the page scope's value",
    (_n, shell, scope) => {
      const shared = Object.keys(shell).filter((k) => k in scope);
      expect(shared.length).toBeGreaterThanOrEqual(15);
      for (const key of shared) expect(shell[key], key).toBe(scope[key]);
    },
  );

  test("the sidebar is forest in both themes, with the P-2 focus ring", () => {
    expect(shellLight["--pl-sidebar"]).toBe("#123b29");
    expect(shellDark["--pl-sidebar"]).toBe("#123b29");
    expect(shellLight["--pl-sidebar-focus"]).toBe("#a7d3b0");
    expect(shellDark["--pl-sidebar-focus"]).toBe("#a7d3b0");
  });

  test.each(themes)("%s: text on the forest sidebar reaches 4.5:1", (_n, p) => {
    const sidebar = p["--pl-sidebar"];
    for (const role of ["--pl-on-sidebar", "--pl-sidebar-muted", "--pl-sidebar-accent"]) {
      expect(ratio(p[role], sidebar), role).toBeGreaterThanOrEqual(4.5);
    }
    // The selected entry: forest text on the sage fill, and the sage fill against the forest.
    expect(ratio(p["--pl-on-sidebar-selected"], p["--pl-sidebar-selected"])).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(ratio(p["--pl-sidebar-selected"], sidebar)).toBeGreaterThanOrEqual(3);
  });

  test.each(themes)("%s: focus rings and control edges on the sidebar reach 3:1", (_n, p) => {
    expect(ratio(p["--pl-sidebar-focus"], p["--pl-sidebar"])).toBeGreaterThanOrEqual(3);
    expect(ratio(p["--pl-sidebar-control"], p["--pl-sidebar"])).toBeGreaterThanOrEqual(3);
    // The ring on the sage fill would be ~1.3:1, which is why the active entry's ring is forest.
    expect(ratio(p["--pl-sidebar-focus"], p["--pl-sidebar-selected"])).toBeLessThan(3);
    expect(ratio(p["--pl-on-sidebar-selected"], p["--pl-sidebar-selected"])).toBeGreaterThanOrEqual(
      3,
    );
  });

  test.each(themes)("%s: the ivory top bar's text and field edge reach their contrast", (_n, p) => {
    for (const [fg, bg] of [
      ["--pl-ink", "--pl-canvas"],
      ["--pl-muted", "--pl-canvas"],
      ["--pl-muted", "--pl-surface"],
      ["--pl-ink", "--pl-surface"],
      ["--pl-muted", "--pl-surface-sunken"],
      ["--pl-on-primary", "--pl-primary"],
      ["--pl-ink", "--pl-selected"],
    ]) {
      expect(ratio(p[fg], p[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const bg of ["--pl-canvas", "--pl-surface", "--pl-surface-sunken"]) {
      expect(
        ratio(p["--pl-control-border"], p[bg]),
        `control edge on ${bg}`,
      ).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-primary"], p[bg]), `focus ring on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  test("the shell block does not point the existing role names at the target roles, and sets no font", () => {
    for (const block of [shellLight, shellDark]) {
      expect(Object.keys(block).filter((k) => !k.startsWith("--pl-"))).toEqual([]);
    }
  });

  test("the shell blocks come after the page scope and never sit on :root", () => {
    const at = tokens.indexOf(".pl-shell {");
    expect(at).toBeGreaterThan(tokens.indexOf(`[data-theme="dark"] ${SCOPE} {`));
    expect(tokens.slice(at)).not.toMatch(/(^|\n):root/);
  });
});

describe("RT-1708 shell layer containment", () => {
  test("every rule of the shell layer is scoped by .pl-shell", () => {
    const outer = layer
      .replace(/@media[^{]+\{/g, "")
      .split("}")
      .map((chunk) => chunk.split("{")[0]?.trim() ?? "")
      .filter((sel) => sel !== "");
    expect(outer.filter((sel) => !/\.pl-shell/.test(sel))).toEqual([]);
  });

  test("no hex, no rgb(), no font file, no remote call, no image", () => {
    expect(layer).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(layer).not.toMatch(/@font-face|woff2?|url\(|@import|https?:|image-set|svg/i);
  });

  test("the Arabic floor: nothing in the layer sets a text size under 13px", () => {
    const sizes = [...layer.matchAll(/(?:font(?:-size)?|--text-meta):[^;]*?(\d*\.?\d+)(px|rem)/g)];
    expect(sizes.filter(([, n, u]) => Number(n) * (u === "rem" ? 16 : 1) < 13)).toEqual([]);
  });

  test("the 3px selection bar is retired; the selected entry keeps a forced-colours outline and a forest ring", () => {
    expect(layer).toMatch(/\.nav-entry--active::before \{\s*display: none;/);
    expect(layer).toMatch(
      /\.nav-entry--active:focus-visible \{\s*outline-color: var\(--pl-on-sidebar-selected\)/,
    );
    const forced = layer.slice(layer.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/outline: 2px solid Highlight/);
  });

  test("reduced motion removes the entry transitions", () => {
    const reduced = layer.slice(layer.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/transition: none/);
  });

  test("the approved brand mark is not restyled", () => {
    expect(layer).not.toMatch(/brand-mark|TowerMark|tower-mark/);
  });

  function sourcesMatching(pattern: RegExp): string[] {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry) && pattern.test(readFileSync(full, "utf8"))) {
          hits.push(full.replaceAll("\\", "/").split("/src/")[1] ?? full);
        }
      }
    };
    walk(join(root, "src"));
    return hits.sort();
  }

  test("only the tenant AppShell carries the pl-shell class", () => {
    expect(sourcesMatching(/className=\{[^}]*\bpl-shell\b|className="[^"]*\bpl-shell\b/)).toEqual([
      "shell/AppShell.tsx",
    ]);
  });

  // RT-1713: a feature folder may not import src/styles; the app entry loads the layer once.
  test("only the app entry imports the shell layer", () => {
    expect(sourcesMatching(/^import "[^"]*premium-living-shell\.css";/m)).toEqual(["App.tsx"]);
  });
});
