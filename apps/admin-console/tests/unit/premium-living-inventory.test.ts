import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1708 phase 3 (DESIGN.md §14.3, §14.5 to §14.7; §13.5 area المخزون): the Inventory layer
 * (src/styles/premium-living-inventory.css), on top of the shared layers of premium-living.css and
 * premium-living-ops.css. Pinned here: the containment rules (every selector branch of every rule
 * needs `.pl-scope.pl-ops`, no hex, font, remote call or image, no text size under 13px, the app
 * entry is the only importer), the pairs that occur on the quiet surfaces and the sage tiles (flat
 * pairs only; G3 checks rendered surfaces), that the layer sets no colour role of its own, and that
 * every state of the Inventory screens, including the no-access and scope-prompt views they show
 * instead of a page, is rendered inside the scoped pair (a state that dropped it would flash the
 * legacy canvas, because the ivory canvas follows `.content:has(.pl-scope)`).
 */
const root = process.cwd();
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const tokens = strip(read("src/styles/tokens.css"));
const layer = strip(read("src/styles/premium-living-inventory.css"));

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

const INVENTORY_PAGES = [
  "auth/NoAccess.tsx",
  "redistribution/RedistributionScopePrompt.tsx",
  "count-sessions/CountParts.tsx",
  "count-sessions/CountSessionPage.tsx",
  "count-sessions/CountSessions.tsx",
  "inventory/InventoryProduct.tsx",
  "inventory/InventoryStore.tsx",
  "inventory/InventoryStores.tsx",
  "inventory/parts.tsx",
  "inventory/transfers/InventoryTransfers.tsx",
  "purchasing/PurchasingLayout.tsx",
  "redistribution/RedistributionList.tsx",
  "redistribution/RedistributionPage.tsx",
  "stock-discrepancies/StockDiscrepancyStore.tsx",
  "stock-discrepancies/StockDiscrepancyStores.tsx",
  "stock-discrepancies/shared.tsx",
  "tracked-selling/TrackingPagesGate.tsx",
  "tracking/TrackingHolds.tsx",
  "tracking/TrackingIdentityDetail.tsx",
];

describe("RT-1708 phase 3 containment: legacy, Products, Home and Sales are unchanged", () => {
  test("every selector branch of every rule of the layer needs .pl-scope.pl-ops", () => {
    const outer = layer
      .replace(/@media[^{]+\{/g, "")
      .split("}")
      .map((chunk) => chunk.split("{")[0]?.trim() ?? "")
      .filter((sel) => sel !== "");
    const branches = outer.flatMap(topLevelBranches);
    expect(branches.length).toBeGreaterThanOrEqual(6);
    expect(branches.filter((sel) => !/\.pl-scope\.pl-ops/.test(sel))).toEqual([]);
  });

  test("every top-level selector inside :is() branches also stays under the scope (per selector, not per file)", () => {
    // A rule such as `.pl-scope.pl-ops :is(.a, .b)` scopes both; a list `.pl-scope.pl-ops .a, .b` does not.
    const bad = topLevelBranches(".pl-scope.pl-ops .a, .b");
    expect(bad.filter((sel) => !/\.pl-scope\.pl-ops/.test(sel))).toEqual([".b"]);
    expect(topLevelBranches(".pl-scope.pl-ops :is(.a, .b)")).toHaveLength(1);
  });

  test("no hex, no rgb(), no font file, no remote call, no image", () => {
    expect(layer).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(layer).not.toMatch(/@font-face|woff2?|url\(|@import|https?:|image-set|svg/i);
  });

  test("the Arabic floor: nothing in the layer sets a text size under 13px", () => {
    const sizes = [...layer.matchAll(/(?:font(?:-size)?|--text-meta):[^;]*?(\d*\.?\d+)(px|rem)/g)];
    expect(sizes.filter(([, n, u]) => Number(n) * (u === "rem" ? 16 : 1) < 13)).toEqual([]);
  });

  test("the layer sets no role value of its own: only the four legacy names re-pointed inside the tiles", () => {
    const declared = [...layer.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]);
    expect(new Set(declared)).toEqual(
      new Set(["--color-ink", "--color-on-ink", "--color-ink-muted", "--color-mint"]),
    );
    expect(layer).not.toMatch(/--pl-[a-z-]+:/);
  });

  test("the 3px accent strip of the insight note is retired; the danger edge of the consistency note is not touched", () => {
    expect(layer).toMatch(/\.inventory-insight \{[^}]*border-inline-start: 1px solid/);
    expect(layer).not.toMatch(/tracking__consistency|\.badge/);
  });

  test("the unknown value takes the UX-02 dashed style, never the danger role (DESIGN.md 13.7 rule 4)", () => {
    const body = layer.match(/\.pl-scope\.pl-ops \.inventory__unknown \{([^}]*)\}/)?.[1] ?? "";
    expect(body).toMatch(/border: 1px dashed var\(--color-unknown-border\)/);
    expect(body).toMatch(/color: var\(--color-unknown-text\)/);
    expect(body).not.toMatch(/danger/);
  });

  test("the store links of the stores list take the sage role in the scoped pair only", () => {
    expect(layer).toMatch(
      /\.pl-scope\.pl-ops \.inventory--v4 \.data-table--strips tbody a \{[^}]*color: var\(--pl-primary\)/,
    );
    expect(layer).toMatch(/tbody a:hover \{[^}]*color: var\(--pl-primary-hover\)/);
  });

  test("the Ink tiles of the store initials and the Desk steps read from the sage role", () => {
    expect(layer).toMatch(
      /\.stock-store__tile, \.desk-guidance li\) \{[^}]*--color-ink: var\(--pl-selected\)/,
    );
    expect(layer).toMatch(/--color-mint: var\(--pl-primary\)/);
  });

  test("compact: the note links, stock-difference links and purchasing tabs reach the 44px touch target", () => {
    const compact = layer.slice(layer.indexOf("@media (max-width: 768px)"));
    expect(compact).toMatch(/min-block-size: var\(--target-touch\)/);
    for (const name of [
      ".inventory__strip a",
      ".stock-table a",
      ".stock-store a",
      ".purchasing__tabs a",
    ]) {
      expect(compact).toContain(name);
    }
  });

  test("forced colours keep a system edge on the quiet surfaces", () => {
    const forced = layer.slice(layer.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/border: 1px solid CanvasText/);
    for (const name of [
      ".inventory__strip",
      ".inventory-insight",
      ".snapshot-panel",
      ".desk-guidance",
    ]) {
      expect(forced).toContain(name);
    }
  });

  test("only the app entry imports the layer", () => {
    expect(sourcesMatching(/^import "[^"]*premium-living-inventory\.css";/m)).toEqual(["App.tsx"]);
  });
});

describe("RT-1708 phase 3: every state of an Inventory screen is on the scoped pair", () => {
  test("every `surface` element of an Inventory page carries pl-scope pl-ops", () => {
    for (const file of INVENTORY_PAGES) {
      const surfaces = [...read(`src/${file}`).matchAll(/className="(surface(?: [^"]*)?)"/g)];
      for (const m of surfaces) expect(m[1], `${file}: ${m[1]}`).toMatch(/\bpl-scope pl-ops\b/);
    }
  });

  test("the no-access, system no-access and scope-prompt views are rendered inside the pair", () => {
    for (const file of INVENTORY_PAGES) {
      const source = read(`src/${file}`);
      for (const m of source.matchAll(/<(NoAccess|SystemDetailNoAccess|ScopePrompt)\b/g)) {
        const before = source.slice(0, m.index);
        expect(before.trimEnd(), `${file}: <${m[1]}>`).toMatch(
          /<div className="pl-scope pl-ops">$/,
        );
      }
    }
  });
});

describe("RT-1708 phase 3: pairs on the quiet surfaces and the sage tiles", () => {
  test.each(themes)("%s: text on Surface, Surface sunken and Selected reaches 4.5:1", (_n, p) => {
    for (const [fg, bg] of [
      ["--pl-ink", "--pl-surface-sunken"], // the note strip and the insight note
      ["--pl-muted", "--pl-surface-sunken"], // the strip notes
      ["--pl-ink", "--pl-surface"], // the Desk steps panel
      ["--pl-muted", "--pl-surface"], // the refresh hint on the ivory band
      ["--pl-primary", "--pl-selected"], // the initials and the step numbers on the sage tile
      ["--pl-ink", "--pl-selected"],
    ]) {
      expect(ratio(p[fg], p[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test.each(themes)(
    "%s: the hairline and the tile edge pairs reach 3:1 where they carry meaning",
    (_n, p) => {
      // The control border over the canvas (the forced edge and the tile boundary on a sage fill).
      expect(ratio(p["--pl-control-border"], p["--pl-canvas"])).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-primary"], p["--pl-surface"])).toBeGreaterThanOrEqual(3);
    },
  );
});
