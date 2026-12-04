import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, createRoutesFromElements } from "react-router";
import type { RouteObject } from "react-router";
import { afterEach, describe, expect, test } from "vitest";

import { PlOpsPage } from "@/shell/PlOpsPage";
import { accountRoutes } from "@/shell/accountRoutes";
import { alertsRoutes } from "@/shell/alertsRoutes";
import { catalogRoutes } from "@/shell/catalogRoutes";
import { countRoutes } from "@/shell/countRoutes";
import { deviceRoutes } from "@/shell/deviceRoutes";
import { erpStatusRoutes } from "@/shell/erpStatusRoutes";
import { forceActionRoutes } from "@/shell/forceActionRoutes";
import { inventoryRoutes } from "@/shell/inventoryRoutes";
import { offerRoutes } from "@/shell/offerRoutes";
import { payerRoutes } from "@/shell/payerRoutes";
import { postingHealthRoutes } from "@/shell/postingHealthRoutes";
import { productReconciliationRoutes } from "@/shell/productReconciliationRoutes";
import { purchasingRoutes } from "@/shell/purchasingRoutes";
import { redistributionRoutes } from "@/shell/redistributionRoutes";
import { rf2Routes } from "@/shell/rf2Routes";
import { rf4aRoutes } from "@/shell/rf4aRoutes";
import { rf5Routes } from "@/shell/rf5Routes";
import { rf6Routes } from "@/shell/rf6Routes";
import { saleRoutes } from "@/shell/saleRoutes";
import { saleSyncRoutes } from "@/shell/saleSyncRoutes";
import { searchRoutes } from "@/shell/searchRoutes";
import { settingsRoutes } from "@/shell/settingsRoutes";
import { shiftCloseRoutes } from "@/shell/shiftCloseRoutes";
import { stockDiscrepancyRoutes } from "@/shell/stockDiscrepancyRoutes";
import { trackingRoutes } from "@/shell/trackingRoutes";
import { voucherRoutes } from "@/shell/voucherRoutes";

/**
 * RT-1708 phase 5 (DESIGN.md §14.3, §14.5 to §14.7; §13.5 area الإعدادات and the remaining tenant
 * screens): the Settings and remaining-screens layer (src/styles/premium-living-settings.css) and the
 * layout route that puts these screens on the scoped pair (src/shell/PlOpsPage.tsx). Pinned here:
 * the containment rules (every selector branch of every rule needs `.pl-scope.pl-ops` and the
 * `.pl-page` marker, no hex, font, remote call or image, no text size under 13px, only the four
 * Ink and Mint names re-pointed, the app entry is the only importer); the route inventory (the exact
 * list of paths under the layout route, the earlier phases and Products outside it, no path added or
 * removed); the pairs that occur on the sage links, the unknown values and the sage emphasis
 * surfaces (flat pairs only; G3 checks rendered surfaces); and the markup hooks.
 */
const root = process.cwd();
const strip = (css: string): string => css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string): string => readFileSync(join(root, file), "utf8");
const tokens = strip(read("src/styles/tokens.css"));
const layer = strip(read("src/styles/premium-living-settings.css"));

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

describe("RT-1708 phase 5 containment: legacy, Products, Home, Sales, Inventory, Reports and Accounting are unchanged", () => {
  const outer = layer
    .replace(/@media[^{]+\{/g, "")
    .split("}")
    .map((chunk) => chunk.split("{")[0]?.trim() ?? "")
    .filter((sel) => sel !== "");
  const branches = outer.flatMap(topLevelBranches);

  test("every selector branch of every rule of the layer needs .pl-scope.pl-ops and the .pl-page marker", () => {
    expect(branches.length).toBeGreaterThanOrEqual(15);
    expect(branches.filter((sel) => !/\.pl-scope\.pl-ops\.pl-page\b/.test(sel))).toEqual([]);
  });

  test("the branch splitter keeps commas inside :is() and catches an unscoped branch", () => {
    expect(topLevelBranches(".pl-scope.pl-ops.pl-page :is(.a, .b)")).toHaveLength(1);
    const bad = topLevelBranches(".pl-scope.pl-ops.pl-page .a, .pl-scope.pl-ops .b");
    expect(bad.filter((sel) => !/\.pl-scope\.pl-ops\.pl-page\b/.test(sel))).toEqual([
      ".pl-scope.pl-ops .b",
    ]);
  });

  test("no hex, no rgb(), no font file, no remote call, no image", () => {
    expect(layer).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(layer).not.toMatch(/@font-face|woff2?|url\(|@import|https?:|image-set|svg/i);
  });

  test("the Arabic floor: nothing in the layer sets a text size under 13px", () => {
    const sizes = [...layer.matchAll(/(?:font(?:-size)?|--text-meta):[^;]*?(\d*\.?\d+)(px|rem)/g)];
    expect(sizes.filter(([, n, u]) => Number(n) * (u === "rem" ? 16 : 1) < 13)).toEqual([]);
  });

  test("the only custom properties the layer sets are the four Ink and Mint names and the button vars", () => {
    const names = new Set([...layer.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]));
    const roleNames = [...names].filter((n) => !n.startsWith("--btn-"));
    expect(roleNames.sort()).toEqual([
      "--color-ink",
      "--color-ink-muted",
      "--color-mint",
      "--color-on-ink",
    ]);
  });

  test("the panels these screens draw lose their resting shadow; the edge is the hairline role already", () => {
    const shadow = layer.match(/:is\(([\s\S]*?)\) \{\s*box-shadow: none;\s*\}/)?.[1] ?? "";
    for (const name of [
      ".settings-surface .section-panel",
      ".device-surface .section-panel",
      ".stores-v4 :is(.section-panel, .form-panel--panel, .surface__status)",
      ".members-panel",
      ".audit-results",
      ".unknown-results",
      ".device-insight",
    ]) {
      expect(shadow, name).toContain(name);
    }
  });

  test("the 3px device insight strip and the pressed import tile bar are retired", () => {
    expect(layer).toMatch(
      /\.device-insight \{[^}]*border-inline-start: 1px solid var\(--pl-hairline\)/,
    );
    expect(layer).toMatch(/\.import-band__item\[aria-pressed="true"\] \{\s*box-shadow: none;/);
    // The status edges stay: the revoked member, the refused event and the suspend section.
    expect(layer).not.toMatch(
      /member-row--revoked|audit-table__row--refused|store-section--status/,
    );
  });

  test("the Ink and Mint blocks read from the sage Selected role with ink text", () => {
    const body = layer.match(/\.audit-band-note\s*\) \{([^}]*)\}/)?.[1] ?? "";
    expect(body).toMatch(/--color-ink: var\(--pl-selected\)/);
    expect(body).toMatch(/--color-on-ink: var\(--pl-ink\)/);
    expect(body).toMatch(/--color-ink-muted: var\(--pl-muted\)/);
    expect(body).toMatch(/--color-mint: var\(--pl-primary\)/);
    for (const name of [
      ".store-hero",
      ".store-initials",
      ".member-table .member-cell .avatar",
      ".member-pile",
      ".audit-band-note",
    ]) {
      expect(layer).toContain(name);
    }
    expect(layer).toMatch(/\.store-hero__art \{\s*display: none;/);
    expect(layer).toMatch(/\.store-hero \{[^}]*background-image: none;/);
  });

  test("links without a class take the sage role, hover the emphasis one; a classed link is not matched", () => {
    expect(layer).toMatch(/a:not\(\[class\]\) \{\s*color: var\(--pl-primary\);/);
    expect(layer).toMatch(/a:not\(\[class\]\):hover \{\s*color: var\(--pl-primary-hover\);/);
  });

  test("unknown values take the UX-02 dashed style, never the danger role (DESIGN.md 13.7 rule 4)", () => {
    const body =
      layer.match(
        /:is\(\.unknown-value, \.device-flag--unknown, \.device-trust--unknown\) \{([^}]*)\}/,
      )?.[1] ?? "";
    expect(body).toMatch(/border: 1px dashed var\(--color-unknown-border\)/);
    expect(body).toMatch(/color: var\(--color-unknown-text\)/);
    expect(body).toMatch(/background-color: transparent/);
    expect(body).not.toMatch(/danger/);
  });

  test("compact: the plain links and the audit row action reach the 44px touch target", () => {
    const compact = layer.slice(layer.indexOf("@media (max-width: 768px)"));
    expect(compact).toMatch(/min-block-size: var\(--target-touch\)/);
    for (const name of ["a:not([class])", ".audit-table__action"]) expect(compact).toContain(name);
  });

  test("forced colours keep a system edge on the quiet insight", () => {
    const forced = layer.slice(layer.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/border: 1px solid CanvasText/);
    expect(forced).toContain(".device-insight");
  });

  test("only the app entry imports the layer", () => {
    expect(sourcesMatching(/^import "[^"]*premium-living-settings\.css";/m)).toEqual(["App.tsx"]);
  });
});

/** The leaves of a route tree with the layouts above them: [path, wrapped in the phase 5 layout]. */
function leaves(
  routes: RouteObject[],
  wrapped = false,
  prefix = "",
): { path: string; wrapped: boolean }[] {
  return routes.flatMap((r) => {
    const isLayout = (r.element as { type?: unknown } | undefined)?.type === PlOpsPage;
    const here = r.path ? `${prefix}${r.path}` : prefix;
    const inside = wrapped || isLayout;
    return r.children && r.children.length > 0
      ? leaves(r.children, inside, r.path ? `${here}/` : prefix)
      : [{ path: here, wrapped: inside }];
  });
}
const tree = (el: React.ReactElement): { path: string; wrapped: boolean }[] =>
  leaves(createRoutesFromElements(el));

/** The paths on the scoped pair after phase 5: the Settings area and the remaining tenant screens. */
const WRAPPED = {
  rf2Routes: [
    "tenants",
    "tenants/new",
    "tenants/:tenantId",
    "tenants/:tenantId/edit",
    "tenants/:tenantId/branding",
    "stores",
    "stores/new",
    "stores/:storeId",
    "stores/:storeId/edit",
  ],
  rf4aRoutes: ["unknown-items"],
  rf5Routes: ["operators"],
  rf6Routes: ["audit"],
  payerRoutes: ["payer-accounts"],
  voucherRoutes: ["vouchers"],
  offerRoutes: ["offers", "offers/new", "offers/:offerId", "catalog/brands"],
  deviceRoutes: ["devices", "devices/pairing-codes", "devices/download-pos", "devices/:deviceId"],
  forceActionRoutes: ["stores/:storeId/open-shifts", "shifts/force-closed"],
  settingsRoutes: ["settings"],
  alertsRoutes: ["alerts"],
  searchRoutes: ["search"],
  accountRoutes: ["account"],
} as const;

const CATALOG_WRAPPED = [
  "catalog/import",
  "catalog/import/:batchId/:step?",
  "catalog/products/:productId/edit",
];
const CATALOG_OWN_SCOPE = ["catalog/products", "catalog/products/:productId"];

const ROUTES: Record<keyof typeof WRAPPED, React.ReactElement> = {
  rf2Routes,
  rf4aRoutes,
  rf5Routes,
  rf6Routes,
  payerRoutes,
  voucherRoutes,
  offerRoutes,
  deviceRoutes,
  forceActionRoutes,
  settingsRoutes,
  alertsRoutes,
  searchRoutes,
  accountRoutes,
};

/** Phases 1 to 4 and Products carry the pair on their own surface: no layout wrapper above them. */
const OWN_SCOPE: Record<string, React.ReactElement> = {
  countRoutes,
  inventoryRoutes,
  redistributionRoutes,
  purchasingRoutes,
  trackingRoutes,
  stockDiscrepancyRoutes,
  saleRoutes,
  saleSyncRoutes,
  shiftCloseRoutes,
  erpStatusRoutes,
  productReconciliationRoutes,
  postingHealthRoutes,
};

describe("RT-1708 phase 5: the route inventory is exactly what main had, now on the scoped pair", () => {
  test.each(Object.entries(WRAPPED))(
    "%s: the same paths, every one under the layout route",
    (name, paths) => {
      const found = tree(ROUTES[name as keyof typeof WRAPPED]);
      expect(found.map((l) => l.path)).toEqual(paths);
      expect(found.filter((l) => !l.wrapped)).toEqual([]);
    },
  );

  test("the catalog: Products list and detail keep their own scope, import and edit join the pair", () => {
    const found = tree(catalogRoutes);
    expect(found.filter((l) => l.wrapped).map((l) => l.path)).toEqual(CATALOG_WRAPPED);
    expect(found.filter((l) => !l.wrapped).map((l) => l.path)).toEqual(CATALOG_OWN_SCOPE);
  });

  test("phases 1 to 4 are not wrapped a second time (the ops layer would reach Products otherwise)", () => {
    for (const [name, el] of Object.entries(OWN_SCOPE)) {
      const found = tree(el);
      expect(found.length, name).toBeGreaterThan(0);
      expect(
        found.filter((l) => l.wrapped).map((l) => l.path),
        name,
      ).toEqual([]);
    }
  });

  test("the layout route is used by the route files of the remaining screens and by no other", () => {
    const carriers = sourcesMatching(/<PlOpsPage\s*\/>/);
    expect(carriers).toEqual(
      [
        "shell/accountRoutes.tsx",
        "shell/alertsRoutes.tsx",
        "shell/catalogRoutes.tsx",
        "shell/deviceRoutes.tsx",
        "shell/forceActionRoutes.tsx",
        "shell/offerRoutes.tsx",
        "shell/payerRoutes.tsx",
        "shell/rf2Routes.tsx",
        "shell/rf4aRoutes.tsx",
        "shell/rf5Routes.tsx",
        "shell/rf6Routes.tsx",
        "shell/searchRoutes.tsx",
        "shell/settingsRoutes.tsx",
        "shell/voucherRoutes.tsx",
      ].sort(),
    );
  });
});

describe("RT-1708 phase 5: the layout route carries the scoped pair around whatever the page shows", () => {
  afterEach(cleanup);

  test("renders the pair and the marker around the child of every route state", () => {
    render(
      <MemoryRouter initialEntries={["/a"]}>
        <Routes>
          <Route element={<PlOpsPage />}>
            <Route path="a" element={<p>loading state</p>} />
            <Route path="b" element={<p>error state</p>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const host = screen.getByText("loading state").closest(".pl-scope.pl-ops.pl-page");
    expect(host).not.toBeNull();
    expect(host?.className).toBe("pl-scope pl-ops pl-page");
    expect(host?.children).toHaveLength(1);
  });

  test("a page with no route element (an index with no element) still renders inside the pair", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/a"]}>
        <Routes>
          <Route element={<PlOpsPage />}>
            <Route path="a" element={null} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(container.querySelector(".pl-scope.pl-ops.pl-page")).not.toBeNull();
  });

  test("the layout reads no data and decides no gate", () => {
    const source = read("src/shell/PlOpsPage.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(source).not.toMatch(/useActiveContext|useQuery|fetch|roleCodeOf|canRead|canUse/);
    expect(source).toMatch(/className="pl-scope pl-ops pl-page"/);
  });
});

describe("RT-1708 phase 5: the markup hooks of the unknown values", () => {
  test("the device unknown flags keep the danger class for the legacy look and add the unknown hook", () => {
    for (const file of ["devices/SaleQueueParts.tsx", "devices/ImpactPanel.tsx"]) {
      expect(read(`src/${file}`), file).toMatch(
        /device-flag device-flag--danger device-flag--unknown/,
      );
    }
    expect(read("src/devices/DeviceParts.tsx")).toMatch(
      /device-flag device-flag--danger device-flag--unknown/,
    );
    // Only the unknown spots carry the hook: a refused or held count keeps its danger flag.
    const carriers = sourcesMatching(/device-flag--unknown/);
    expect(carriers).toEqual([
      "devices/DeviceParts.tsx",
      "devices/ImpactPanel.tsx",
      "devices/SaleQueueParts.tsx",
    ]);
    expect(read("src/devices/SaleQueueParts.tsx")).toMatch(
      /const flagIf = \(count: number\): string \| undefined =>\s*count > 0 \? "device-flag device-flag--danger" : undefined;/,
    );
  });

  test("the unrecognised trust state is the only badge with the unknown hook", () => {
    const source = read("src/devices/DeviceParts.tsx");
    expect(source.match(/device-trust--unknown/g)).toHaveLength(1);
    expect(source).toMatch(/view\.key === "devices\.trust\.unknown"/);
  });

  test("the unknown-value hook is on the words «unknown» of the force-close and store-deletion facts only", () => {
    expect(sourcesMatching(/className="unknown-value"/)).toEqual([
      "force-actions/ForceCloseDialog.tsx",
      "force-actions/ForceClosedPage.tsx",
      "store-deletion/StoreDeletionImpact.tsx",
    ]);
    expect(read("src/force-actions/ForceClosedPage.tsx").match(/unknown-value/g)).toHaveLength(3);
    expect(read("src/force-actions/ForceCloseDialog.tsx").match(/unknown-value/g)).toHaveLength(3);
    expect(read("src/store-deletion/StoreDeletionImpact.tsx").match(/unknown-value/g)).toHaveLength(
      1,
    );
  });
});

describe("RT-1708 phase 5: pairs on the sage links, the unknown values and the sage emphasis surfaces", () => {
  test.each(themes)(
    "%s: text on Surface, the sunken note, the soft status fills and Selected reaches 4.5:1",
    (_n, p) => {
      for (const [fg, bg] of [
        ["--pl-primary", "--pl-surface"], // a plain link, the avatar mark on Surface
        ["--pl-primary", "--pl-surface-sunken"], // a plain link inside a quiet note
        ["--pl-primary-hover", "--pl-surface"], // link hover
        ["--pl-primary", "--pl-danger-soft"], // a plain link inside an error banner
        ["--pl-primary", "--pl-warning-soft"], // a plain link inside a warning banner
        ["--pl-primary", "--pl-info-soft"], // a plain link inside an info banner
        ["--pl-primary", "--pl-success-soft"], // a plain link inside a success banner
        ["--pl-ink", "--pl-surface"], // the unknown text on its pill
        ["--pl-ink", "--pl-surface-sunken"], // the unknown text in a table row well
        ["--pl-ink", "--pl-selected"], // the store hero text, the audit band note
        ["--pl-muted", "--pl-selected"], // the store hero subtitle
        ["--pl-primary", "--pl-selected"], // the initials and avatar marks, the pile chip ring
        ["--pl-on-primary", "--pl-primary"], // the hero primary, the overflow chip
      ]) {
        expect(ratio(p[fg], p[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  test.each(themes)(
    "%s: the dashed unknown outline and the hero edge reach 3:1 where they carry meaning",
    (_n, p) => {
      expect(ratio(p["--pl-unknown"], p["--pl-surface"])).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-unknown"], p["--pl-surface-sunken"])).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-control-border"], p["--pl-canvas"])).toBeGreaterThanOrEqual(3);
      expect(ratio(p["--pl-control-border"], p["--pl-selected"])).toBeGreaterThanOrEqual(3);
    },
  );
});
