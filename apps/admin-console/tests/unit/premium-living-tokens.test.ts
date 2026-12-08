import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1707 checkpoint A (DESIGN.md §14.3): the scoped Premium Living roles. The
 * sixteen roles per theme are pinned here, with the two P-2 corrections, the
 * contrast pairs that occur on the real surfaces (flat pairs are not enough:
 * G2 and G3 check the surfaces), and the containment rules: the shipped :root
 * and dark blocks are untouched (tokens-identity.test.ts pins them), the scope
 * class is carried by the catalog list and detail only, and this slice adds no
 * font, no remote call and no hex outside tokens.css.
 */
const root = process.cwd();
// CRLF-safe: a core.autocrlf checkout has CRLF files.
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const tokens = strip(read("src/styles/tokens.css"));
const layer = strip(read("src/styles/premium-living.css"));

const SCOPE = ":is(.pl-scope, .content:has(.pl-scope))";

/** The custom properties of the rule whose selector is exactly `selector`. */
function rule(css: string, selector: string, from = 0): Record<string, string> {
  const start = css.indexOf(`${selector} {`, from);
  if (start < 0) throw new Error(`rule ${selector} not found`);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
}

const light = rule(tokens, SCOPE);
const dark = rule(tokens, `[data-theme="dark"] ${SCOPE}`);

/** DESIGN.md §14.3, in the table's order. */
const ROLES = [
  ["canvas", "#f8f5ee", "#101d16"],
  ["surface", "#fffcf7", "#1b2a21"],
  ["ink", "#22352b", "#f4f0e6"],
  ["muted", "#506356", "#bac9ba"],
  ["primary", "#275d43", "#a7d3b0"],
  ["on-primary", "#ffffff", "#112f21"],
  ["sidebar", "#123b29", "#123b29"],
  ["on-sidebar", "#f8f5ee", "#f8f5ee"],
  ["selected", "#dde8d7", "#304d3a"],
  ["bronze", "#92532d", "#e7b780"],
  ["control-border", "#778478", "#92a697"],
  ["success", "#21663d", "#a5d9ab"],
  ["warning", "#855000", "#ffd08c"],
  ["danger", "#a12b31", "#ffb1ab"],
  ["info", "#285d87", "#a8d5f9"],
  ["unknown", "#506356", "#bac9ba"],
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

const themes = [
  ["light", light],
  ["dark", dark],
] as const;

/** Text (4.5:1) and component or focus (3:1) pairs as they occur in the Products UI. */
const TEXT_PAIRS: [string, string][] = [
  ["ink", "canvas"],
  ["ink", "surface"],
  ["ink", "selected"],
  ["ink", "surface-sunken"],
  ["muted", "canvas"],
  ["muted", "surface"],
  ["muted", "selected"],
  ["muted", "surface-sunken"],
  ["on-primary", "primary"],
  ["on-primary", "primary-hover"],
  ["primary", "canvas"],
  ["primary", "surface"],
  ["primary", "selected"],
  ["bronze", "canvas"],
  ["bronze", "surface"],
  ["success", "success-soft"],
  ["warning", "warning-soft"],
  ["danger", "danger-soft"],
  ["info", "info-soft"],
  ["success", "surface"],
  ["warning", "surface"],
  ["danger", "surface"],
  ["info", "surface"],
];
const COMPONENT_PAIRS: [string, string][] = [
  ["control-border", "canvas"],
  ["control-border", "surface"],
  ["control-border", "selected"],
  ["control-border", "surface-sunken"],
  ["primary", "canvas"],
  ["primary", "surface"],
  ["primary", "selected"],
  ["sidebar-focus", "sidebar"],
];

describe("RT-1707 Premium Living roles (DESIGN.md §14.3)", () => {
  test.each(themes)("%s: the sixteen roles have the §14.3 values", (name, palette) => {
    const i = name === "light" ? 1 : 2;
    const got = Object.fromEntries(ROLES.map((r) => [r[0], palette[`--pl-${r[0]}`]]));
    const want = Object.fromEntries(ROLES.map((r) => [r[0], r[i]]));
    expect(got).toEqual(want);
  });

  test("P-2: the dark control border is #92a697 and the sidebar focus ring is #a7d3b0 in both themes", () => {
    expect(dark["--pl-control-border"]).toBe("#92a697");
    expect(light["--pl-sidebar-focus"]).toBe("#a7d3b0");
    expect(dark["--pl-sidebar-focus"]).toBe("#a7d3b0");
  });

  test("the dark block restates every role the light block sets", () => {
    for (const key of Object.keys(light).filter((k) => k.startsWith("--pl-"))) {
      expect(dark, key).toHaveProperty(key);
    }
  });

  test.each(themes)("%s: the existing role names point at the Premium Living roles", (_, p) => {
    // The light block holds the mapping; the dark block only swaps the values.
    expect(light["--color-surface"]).toBe("var(--pl-surface)");
    expect(light["--color-background"]).toBe("var(--pl-canvas)");
    expect(light["--color-text"]).toBe("var(--pl-ink)");
    expect(light["--color-text-muted"]).toBe("var(--pl-muted)");
    expect(light["--color-primary"]).toBe("var(--pl-primary)");
    expect(light["--color-selection"]).toBe("var(--pl-selected)");
    expect(light["--color-control-border"]).toBe("var(--pl-control-border)");
    expect(light["--color-focus-ring"]).toBe("var(--pl-primary)");
    expect(light["--color-action-fill"]).toBe("var(--pl-primary)");
    expect(light["--color-on-action-fill"]).toBe("var(--pl-on-primary)");
    expect(p["--pl-surface"]).toMatch(/^#[0-9a-f]{6}$/);
  });

  test.each(themes)("%s: text pairs on the real surfaces reach 4.5:1", (_, p) => {
    const bad = TEXT_PAIRS.filter(([fg, bg]) => ratio(p[`--pl-${fg}`], p[`--pl-${bg}`]) < 4.5);
    expect(bad).toEqual([]);
  });

  test.each(themes)("%s: control, focus and component pairs reach 3:1", (_, p) => {
    const bad = COMPONENT_PAIRS.filter(([fg, bg]) => ratio(p[`--pl-${fg}`], p[`--pl-${bg}`]) < 3);
    expect(bad).toEqual([]);
  });

  test("the P-2 corrections are the reason for the dark values: the old border failed on Selected", () => {
    expect(ratio("#839587", dark["--pl-selected"])).toBeLessThan(3);
    expect(ratio(dark["--pl-control-border"], dark["--pl-selected"])).toBeGreaterThanOrEqual(3.6);
  });

  test("the hairline is decorative (never a control edge): the control border is the edge", () => {
    for (const [, p] of themes) {
      expect(ratio(p["--pl-hairline"], p["--pl-surface"])).toBeLessThan(3);
      expect(ratio(p["--pl-control-border"], p["--pl-surface"])).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("RT-1707 containment: legacy routes are unchanged", () => {
  test("the scope does not remap Ink, Mint, the data-visualisation roles or the font", () => {
    const keys = [...Object.keys(light), ...Object.keys(dark)];
    expect(keys.filter((k) => /^--color-(ink|mint|on-ink|viz-|band|side|topbar)/.test(k))).toEqual(
      [],
    );
    expect(keys.filter((k) => /^--font-/.test(k))).toEqual([]);
  });

  test("the unknown style stays the UX-02 dashed outline: its roles are neutral, never danger", () => {
    expect(light["--color-unknown-border"]).toBe("var(--pl-unknown)");
    expect(light["--color-unknown-text"]).toBe("var(--pl-ink)");
    expect(ratio(light["--pl-unknown"], light["--pl-surface"])).toBeGreaterThanOrEqual(4.5);
    expect(light["--pl-unknown"]).not.toBe(light["--pl-danger"]);
  });

  test("the scope is declared after :root and the dark block, and never on :root", () => {
    const scope = tokens.indexOf(`${SCOPE} {`);
    expect(scope).toBeGreaterThan(tokens.indexOf('[data-theme="dark"] {'));
    expect(tokens.slice(scope)).not.toMatch(/(^|\n):root[^{]*\{[^}]*--pl-/);
    // The forced-colours restatement comes after both theme blocks of the scope.
    const forced = tokens.indexOf("@media (forced-colors: active)", scope);
    expect(forced).toBeGreaterThan(tokens.indexOf(`[data-theme="dark"] ${SCOPE} {`));
    const body = tokens.slice(forced, tokens.indexOf("}", forced));
    expect(body).toContain("--color-selection: Canvas;");
    expect(body).toContain("--color-unknown-border: CanvasText;");
  });

  test("the Arabic floor: the meta role is 13px inside the scope, and nothing sets a smaller size", () => {
    expect(light["--text-meta"]).toBe("0.8125rem");
    const sizes = [...layer.matchAll(/font(?:-size)?:[^;]*?(\d*\.?\d+)(px|rem)/g)];
    expect(sizes.filter(([, n, u]) => Number(n) * (u === "rem" ? 16 : 1) < 13)).toEqual([]);
  });

  test("the control height is not changed on desktop (36px), and compact uses the touch target", () => {
    expect(light["--control-h"]).toBeUndefined();
    expect(layer).toMatch(
      /max-width: 768px\) \{\s*:is\(\.pl-scope, \.content:has\(\.pl-scope\)\) \{\s*--control-h: var\(--target-touch\);/,
    );
  });

  test("the component layer has no hex, no rgb(), no font file and no remote call", () => {
    expect(layer).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(layer).not.toMatch(/@font-face|woff2?|url\(|@import|https?:/i);
    expect(tokens).not.toMatch(/@font-face|woff2?|url\(|@import/i);
  });

  test("every rule of the layer is scoped by .pl-scope or its content area", () => {
    const outer = layer
      .replace(/@media[^{]+\{/g, "")
      .split("}")
      .map((chunk) => chunk.split("{")[0]?.trim() ?? "")
      .filter((sel) => sel !== "" && !/^(from|to|\d+%)$/.test(sel));
    const unscoped = outer.filter((sel) => !/\.pl-scope|\.content:has\(\.pl-scope\)/.test(sel));
    expect(unscoped).toEqual([]);
  });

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
  const CATALOG_PAGES = ["catalog/CatalogProductDetail.tsx", "catalog/CatalogProductList.tsx"];
  // RT-1708 phase 2: Home and the Sales area screens opt in as well (premium-living-ops.test.ts pins
  // the exact set and the `pl-ops` class that only they carry).
  const OPS_PAGES = [
    "overview/OverviewPanels.tsx",
    "sales-by-store/SalesByStore.tsx",
    "sales-daily/SalesDaily.tsx",
    "sales/SaleDetail.tsx",
    "sales/SaleList.tsx",
    "shift-closes/ShiftCloseDetail.tsx",
    "shift-closes/ShiftCloseList.tsx",
    "shift-closes/ShiftScopePrompt.tsx",
  ];

  // RT-1708 phase 3: the Inventory area screens opt in too (premium-living-inventory.test.ts).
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

  // RT-1708 phase 4: the Reports and Accounting screens opt in too (premium-living-accounting.test.ts).
  const ACCOUNTING_PAGES = [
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

  // RT-1708 phase 5: the Settings area and the remaining tenant screens get the pair from one layout
  // route (premium-living-settings.test.tsx pins the route inventory), not from their own surfaces.
  const LAYOUT_ROUTE = ["shell/PlOpsPage.tsx"];

  test("only the Products pages, the RT-1708 screens of phases 2 to 4 and the phase 5 layout route carry the scope class", () => {
    expect(sourcesMatching(/className="[^"]*\bpl-scope\b/)).toEqual(
      [
        ...CATALOG_PAGES,
        ...OPS_PAGES,
        ...INVENTORY_PAGES,
        ...ACCOUNTING_PAGES,
        ...LAYOUT_ROUTE,
      ].sort(),
    );
  });

  // RT-1713: a feature folder may not import src/styles (it holds no source files, so the boundary
  // check files it under the root). The app entry loads the layer once, next to the other global
  // sheets; every rule in it needs .pl-scope, so loading it there changes no unscoped route.
  test("only the app entry imports the component layer", () => {
    expect(sourcesMatching(/^import "[^"]*premium-living\.css";/m)).toEqual(["App.tsx"]);
  });
});
