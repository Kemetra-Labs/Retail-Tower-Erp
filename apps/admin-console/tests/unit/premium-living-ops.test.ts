import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1708 phase 2 (DESIGN.md §14.3, §14.5 to §14.7): the Home and Sales layer
 * (src/styles/premium-living-ops.css). Pinned here: the containment rules (every rule needs
 * `.pl-scope.pl-ops`, no hex, font, remote call or image, no text size under 13px, the app entry is
 * the only importer, and only Home and the Sales area screens carry `pl-ops`), the pairs that occur
 * on the sage emphasis surfaces (flat pairs only; G3 checks rendered surfaces), and that no page
 * state of a carrier renders off the scope (a state that dropped the class would flash the legacy
 * canvas, because the ivory canvas follows `.content:has(.pl-scope)`).
 */
const root = process.cwd();
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const tokens = strip(read("src/styles/tokens.css"));
const layer = strip(read("src/styles/premium-living-ops.css"));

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

// RT-1708 phase 3: the Inventory area screens carry the same `pl-scope pl-ops` pair (the shared
// layer of this file plus premium-living-inventory.css, pinned in premium-living-inventory.test.ts).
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

describe("RT-1708 phase 2 containment: legacy and Products screens are unchanged", () => {
  test("every selector branch of every rule of the layer needs .pl-scope.pl-ops", () => {
    const outer = layer
      .replace(/@media[^{]+\{/g, "")
      .split("}")
      .map((chunk) => chunk.split("{")[0]?.trim() ?? "")
      .filter((sel) => sel !== "");
    const branches = outer.flatMap(topLevelBranches);
    expect(branches.length).toBeGreaterThan(10);
    expect(branches.filter((sel) => !/\.pl-scope\.pl-ops/.test(sel))).toEqual([]);
  });

  test("the branch splitter keeps commas inside :is() and catches an unscoped branch", () => {
    expect(topLevelBranches(".a :is(.b, .c) .d, .e")).toEqual([".a :is(.b, .c) .d", ".e"]);
    const bad = topLevelBranches(".pl-scope.pl-ops .page-header, .legacy-page");
    expect(bad.filter((sel) => !/\.pl-scope\.pl-ops/.test(sel))).toEqual([".legacy-page"]);
  });

  test("no hex, no rgb(), no font file, no remote call, no image", () => {
    expect(layer).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(layer).not.toMatch(/@font-face|woff2?|url\(|@import|https?:|image-set|svg/i);
  });

  test("the Arabic floor: nothing in the layer sets a text size under 13px", () => {
    const sizes = [...layer.matchAll(/(?:font(?:-size)?|--text-meta):[^;]*?(\d*\.?\d+)(px|rem)/g)];
    expect(sizes.filter(([, n, u]) => Number(n) * (u === "rem" ? 16 : 1) < 13)).toEqual([]);
  });

  test("the layer sets no role value of its own: it reads the §14.3 roles and the four legacy names it re-points", () => {
    const declared = [...layer.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]);
    expect(new Set(declared)).toEqual(
      new Set(["--color-ink", "--color-on-ink", "--color-ink-muted", "--color-mint"]),
    );
    expect(layer).not.toMatch(/--pl-[a-z-]+:/);
  });

  test("the 3px accent strip of the two insight notes is retired", () => {
    expect(layer).toMatch(
      /:is\(\.overview-insight, \.sales-insight\) \{[^}]*border-inline-start: 1px solid/,
    );
  });

  test("the Ink glow and Tower grid of the hero and the time bar are not drawn", () => {
    expect(layer).toMatch(
      /:is\(\.receipt-card--hero, \.shift-timebar\) \{[^}]*background-image: none/,
    );
  });

  test("compact: the links and switches of these screens reach the 44px touch target", () => {
    const compact = layer.slice(layer.indexOf("@media (max-width: 768px)"));
    expect(compact).toMatch(/min-block-size: var\(--target-touch\)/);
    expect(compact).toMatch(/\.ledger__link/);
    expect(compact).toMatch(/\.segmented__btn/);
    expect(compact).toMatch(/\.sale-related a/);
  });

  test("the related link of a sale takes the sage role, not the browser link colour", () => {
    expect(layer).toMatch(/\.pl-scope\.pl-ops \.sale-related a \{[^}]*color: var\(--pl-primary\)/);
    expect(layer).toMatch(/\.sale-related a:hover \{[^}]*color: var\(--pl-primary-hover\)/);
  });

  test("forced colours keep a system edge on the panels and emphasis surfaces", () => {
    const forced = layer.slice(layer.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/border: 1px solid CanvasText/);
  });

  test("only Home, the Sales, Inventory, Reports and Accounting area screens carry pl-ops, each with pl-scope; Products never does", () => {
    // Phase 5 adds one carrier: the layout route of the Settings area and the remaining screens.
    expect(sourcesMatching(/className="[^"]*\bpl-ops\b/)).toEqual(
      [...OPS_PAGES, ...INVENTORY_PAGES, ...ACCOUNTING_PAGES, "shell/PlOpsPage.tsx"].sort(),
    );
    for (const file of [...OPS_PAGES, ...INVENTORY_PAGES, ...ACCOUNTING_PAGES]) {
      for (const m of read(`src/${file}`).matchAll(/className="(surface(?: [^"]*)?)"/g)) {
        expect(m[1], `${file}: ${m[1]}`).toMatch(/\bpl-scope pl-ops\b/);
      }
    }
    expect(sourcesMatching(/pl-ops/).filter((f) => f.startsWith("catalog/"))).toEqual([]);
  });

  test("only the app entry imports the layer", () => {
    expect(sourcesMatching(/^import "[^"]*premium-living-ops\.css";/m)).toEqual(["App.tsx"]);
  });
});

describe("RT-1708 phase 2: pairs on the sage emphasis surfaces and the quiet panels", () => {
  test.each(themes)("%s: text on Selected, Surface and Surface sunken reaches 4.5:1", (_n, p) => {
    for (const [fg, bg] of [
      ["--pl-ink", "--pl-selected"], // hero figure, time bar, leader row
      ["--pl-muted", "--pl-selected"], // hero label and footer, time bar labels
      ["--pl-ink", "--pl-surface-sunken"], // insight note, quick actions, rail, facts figure
      ["--pl-muted", "--pl-surface-sunken"], // facts labels, rail text
      ["--pl-primary-hover", "--pl-surface-sunken"], // the link inside the insight note
      ["--pl-ink", "--pl-surface"],
    ]) {
      expect(ratio(p[fg], p[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test.each(themes)("%s: marks and edges reach 3:1", (_n, p) => {
    // The primary stroke of the sparkline, the focus ring and the store switch on the emphasis surface.
    expect(ratio(p["--pl-primary"], p["--pl-selected"])).toBeGreaterThanOrEqual(3);
    expect(ratio(p["--pl-primary"], p["--pl-surface"])).toBeGreaterThanOrEqual(3);
    expect(ratio(p["--pl-primary"], p["--pl-surface-sunken"])).toBeGreaterThanOrEqual(3);
    expect(ratio(p["--pl-on-primary"], p["--pl-primary"])).toBeGreaterThanOrEqual(4.5);
    // The tooltip edge and the hero edge are the control border over the page canvas.
    expect(ratio(p["--pl-control-border"], p["--pl-canvas"])).toBeGreaterThanOrEqual(3);
  });
});
