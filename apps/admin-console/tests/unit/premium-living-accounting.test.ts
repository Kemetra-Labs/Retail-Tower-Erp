import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1708 phase 4 (DESIGN.md §14.3, §14.5 to §14.7; §13.5 areas التقارير and المحاسبة): the Reports
 * and Accounting layer (src/styles/premium-living-accounting.css), on top of the shared layers of
 * premium-living.css and premium-living-ops.css. Pinned here: the containment rules (every selector
 * branch of every rule needs `.pl-scope.pl-ops`, no hex, font, remote call or image, no text size
 * under 13px, the app entry is the only importer), the pairs that occur on the quiet notes, the
 * sage links and the unknown values (flat pairs only; G3 checks rendered surfaces), that the layer
 * sets no colour role of its own, and that every state of the Reports and Accounting screens,
 * including the no-access and scope-prompt views they show instead of a page, is rendered inside
 * the scoped pair (a state that dropped it would flash the legacy canvas, because the ivory canvas
 * follows `.content:has(.pl-scope)`).
 */
const root = process.cwd();
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const tokens = strip(read("src/styles/tokens.css"));
const layer = strip(read("src/styles/premium-living-accounting.css"));

const SCOPE = ":is(.pl-scope, .content:has(.pl-scope))";
function rule(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`rule ${selector} not found`);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
}
const light = rule(tokens, SCOPE);
const dark = { ...light, ...rule(tokens, `[data-theme="dark"] ${SCOPE}`) };
const themes = [
  ["light", light],
  ["dark", dark],
] as const;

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

/** A selector list split at its top-level commas; commas inside (...) or [...] stay in their branch. */
function topLevelBranches(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(selector.slice(start).trim());
  return out.filter((b) => b !== "");
}

/** The .tsx or .ts files under src whose source matches `pattern`, relative to src. */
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

const PAGES = [
  "erp-mappings/ErpMappings.tsx",
  "erp-status/ErpStatus.tsx",
  "posting-health/PostingHealth.tsx",
  "product-reconciliation/ProductReconciliation.tsx",
  "product-reconciliation/RunResults.tsx",
  "reports/ReportsIndex.tsx",
  "sale-quarantine/QuarantineDetail.tsx",
  "sale-quarantine/QuarantineList.tsx",
  "sale-sync/NeedsRepairList.tsx",
  "sale-sync/SyncOpsGate.tsx",
];
const MARKERS = ".erp-surface, .sale-sync-surface, .posting-surface, .quarantine-surface";

describe("RT-1708 phase 4 containment: legacy, Products, Home, Sales and Inventory are unchanged", () => {
  test("every selector branch of every rule of the layer needs .pl-scope.pl-ops", () => {
    const outer = layer
      .replace(/@media[^{]+\{/g, "")
      .split("}")
      .map((chunk) => chunk.split("{")[0]?.trim() ?? "")
      .filter((sel) => sel !== "");
    const branches = outer.flatMap(topLevelBranches);
    expect(branches.length).toBeGreaterThanOrEqual(12);
    expect(branches.filter((sel) => !/\.pl-scope\.pl-ops/.test(sel))).toEqual([]);
  });

  test("the branch splitter keeps commas inside :is() and catches an unscoped branch", () => {
    expect(topLevelBranches(".pl-scope.pl-ops :is(.a, .b)")).toHaveLength(1);
    const bad = topLevelBranches(".pl-scope.pl-ops .a, .b");
    expect(bad.filter((sel) => !/\.pl-scope\.pl-ops/.test(sel))).toEqual([".b"]);
  });

  test("no hex, no rgb(), no font file, no remote call, no image", () => {
    expect(layer).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(layer).not.toMatch(/@font-face|woff2?|url\(|@import|https?:|image-set|svg/i);
  });

  test("the Arabic floor: nothing in the layer sets a text size under 13px", () => {
    const sizes = [...layer.matchAll(/(?:font(?:-size)?|--text-meta):[^;]*?(\d*\.?\d+)(px|rem)/g)];
    expect(sizes.filter(([, n, u]) => Number(n) * (u === "rem" ? 16 : 1) < 13)).toEqual([]);
  });

  test("the layer declares no custom property and sets no role value of its own", () => {
    expect([...layer.matchAll(/^\s*(--[a-z0-9-]+):/gm)]).toEqual([]);
  });

  test("the marker classes sit on the same element as the pair, so the rules are compound", () => {
    // `.pl-scope.pl-ops .erp-surface a` would never match: the marker is on the pair's own element.
    expect(layer).not.toMatch(/\.pl-scope\.pl-ops\s+:is\((?:\.erp-surface|\.sale-sync-surface)/);
    expect(layer).toContain(`.pl-scope.pl-ops:is(${MARKERS})`);
  });

  test("the resting shadow of the three panel kinds is dropped; the edge is the hairline role already", () => {
    expect(layer).toMatch(
      /:is\(\.erp-panel, \.sale-sync__panel, \.reports-card\) \{\s*box-shadow: none;\s*\}/,
    );
  });

  test("the 3 and 4px info strips are retired for the link-down note and the two explanatory lines", () => {
    expect(layer).toMatch(
      /:is\(\.erp-linkdown, \.sale-sync__intro\) \{[^}]*border-inline-start: 1px solid var\(--pl-hairline\)/,
    );
  });

  test("links without a class take the sage role, hover the emphasis one; a classed link is not matched", () => {
    expect(layer).toMatch(/a:not\(\[class\]\) \{\s*color: var\(--pl-primary\);/);
    expect(layer).toMatch(/a:not\(\[class\]\):hover \{\s*color: var\(--pl-primary-hover\);/);
  });

  test("the posting-health back links get a gap and the quiet back-link look", () => {
    expect(layer).toMatch(/\.pl-scope\.pl-ops \.back-links \{[^}]*display: flex;[^}]*gap:/);
    expect(layer).toMatch(/\.back-links__link \{[^}]*color: var\(--pl-muted\)/);
  });

  test("unknown values take the UX-02 dashed style, never the danger role (DESIGN.md 13.7 rule 4)", () => {
    const plain =
      layer.match(/:is\(\.posting-table__unknown, \.erp-unknown\) \{([^}]*)\}/)?.[1] ?? "";
    expect(plain).toMatch(/border: 1px dashed var\(--color-unknown-border\)/);
    expect(plain).toMatch(/color: var\(--color-unknown-text\)/);
    const pills =
      layer.match(/\.erp-pill--danger:has\(> \.erp-dot--hollow\),[^{]*\{([^}]*)\}/)?.[1] ?? "";
    expect(pills).toMatch(/border: 1px dashed var\(--color-unknown-border\)/);
    expect(pills).toMatch(/color: var\(--color-unknown-text\)/);
    for (const body of [plain, pills]) expect(body).not.toMatch(/danger/);
    // Only the hollow-dot danger pill (unknown) and the quarantine item badge are re-styled: a failed
    // run (solid dot) keeps its danger tone.
    expect(layer).toContain(".pl-scope.pl-ops.quarantine-surface .badge--danger");
  });

  test("compact: the filter switch, plain links and back links reach the 44px touch target", () => {
    const compact = layer.slice(layer.indexOf("@media (max-width: 768px)"));
    expect(compact).toMatch(/min-block-size: var\(--target-touch\)/);
    for (const name of [".reports-filter__btn", "a:not([class])", ".back-links__link"]) {
      expect(compact).toContain(name);
    }
  });

  test("forced colours keep a system edge on the quiet notes", () => {
    const forced = layer.slice(layer.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/border: 1px solid CanvasText/);
    for (const name of [".erp-linkdown", ".sale-sync__intro"]) expect(forced).toContain(name);
  });

  test("only the app entry imports the layer", () => {
    expect(sourcesMatching(/^import "[^"]*premium-living-accounting\.css";/m)).toEqual(["App.tsx"]);
  });
});

describe("RT-1708 phase 4: every state of a Reports or Accounting screen is on the scoped pair", () => {
  test("every `surface` element of these pages carries pl-scope pl-ops", () => {
    for (const file of PAGES) {
      const surfaces = [...read(`src/${file}`).matchAll(/className="(surface(?: [^"]*)?)"/g)];
      expect(surfaces.length, file).toBeGreaterThan(0);
      for (const m of surfaces) expect(m[1], `${file}: ${m[1]}`).toMatch(/\bpl-scope pl-ops\b/);
    }
  });

  test("the no-access views are the scoped one, never the bare NoAccess", () => {
    for (const file of PAGES) {
      const source = read(`src/${file}`);
      expect(source, file).not.toMatch(/<NoAccess\b/);
      expect(source, file).not.toMatch(/import \{ NoAccess \}/);
    }
  });

  test("the marker classes the layer names are carried by these pages and by no other", () => {
    for (const marker of [
      "erp-surface",
      "sale-sync-surface",
      "posting-surface",
      "quarantine-surface",
    ]) {
      const carriers = sourcesMatching(new RegExp(`className="[^"]*\\b${marker}\\b`));
      expect(carriers.length, marker).toBeGreaterThan(0);
      expect(
        carriers.filter((f) => !PAGES.includes(f)),
        marker,
      ).toEqual([]);
    }
  });

  test("the unknown hook of the connection cells is on the unknown cell only", () => {
    const source = read("src/erp-status/ConnectionPanel.tsx");
    expect(source.match(/erp-unknown/g)).toHaveLength(1);
    expect(source).toMatch(/className="muted erp-unknown">\{t\("erp\.conn\.unknown"\)\}/);
  });
});

describe("RT-1708 phase 4: pairs on the quiet notes, the sage links and the unknown values", () => {
  test.each(themes)("%s: text on Surface and Surface sunken reaches 4.5:1", (_n, p) => {
    for (const [fg, bg] of [
      ["--pl-primary", "--pl-surface"], // a plain link
      ["--pl-primary", "--pl-surface-sunken"], // a plain link inside the explanatory note
      ["--pl-primary-hover", "--pl-surface"], // link hover, the card's open label
      ["--pl-primary-hover", "--pl-surface-sunken"],
      ["--pl-ink", "--pl-surface-sunken"], // the note text, the unknown text on a pill
      ["--pl-muted", "--pl-surface"], // the back links, the card question
      ["--pl-ink", "--pl-surface"], // the unknown text and the back link on hover
      ["--pl-primary-hover", "--pl-selected"], // the section index badge
    ]) {
      expect(ratio(p[fg], p[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test.each(themes)(
    "%s: the dashed unknown outline and the note edge reach 3:1 where they carry meaning",
    (_n, p) => {
      // The unknown outline (the unknown role) on the surface and on the sunken note.
      expect(ratio(p["--pl-unknown"], p["--pl-surface"])).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-unknown"], p["--pl-surface-sunken"])).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-control-border"], p["--pl-canvas"])).toBeGreaterThanOrEqual(3);
    },
  );
});
