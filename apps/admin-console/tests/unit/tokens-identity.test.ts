import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  CONTRAST_PAIRS,
  V4_COLOUR_ROLES,
  V4_DARK_PAIRS,
  V4_FORBIDDEN_PAIRS,
  V4_LIGHT_PAIRS,
  V5_COLOUR_ROLES,
  V5_PAIRS,
  V5_RETUNED,
  VIZ_CATEGORICAL,
  VIZ_DIVERGING,
  VIZ_SEQUENTIAL,
} from "../../.design-sync/contrast-pairs.mjs";

/**
 * RT-396 light-first token migration and RT-397 Dubai type. The shipped colour
 * and type tokens must trace to the RT-392 approved light block
 * (design/claude-design-system/colors_and_type.css), every text and boundary
 * pairing must pass WCAG AA, no retired value (the dark default, navy action,
 * Tower Gold, Inter) may remain in src/, and declared CSS sizes keep the 12px
 * floor.
 */

const root = process.cwd();
// CRLF-safe: a core.autocrlf checkout has CRLF files.
const stripComments = (css: string): string =>
  css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

/** The custom properties of the first `${selector} {` block, raw (aliases kept). */
function block(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`block ${selector} not found`);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
}

const shippedCss = stripComments(readFileSync(join(root, "src/styles/tokens.css"), "utf8"));
const approvedCss = stripComments(
  readFileSync(join(root, "design/claude-design-system/colors_and_type.css"), "utf8"),
);
const shipped = block(shippedCss, ":root");
const approved = block(approvedCss, ':root,\n[data-theme="light"]');
const DARK = '[data-theme="dark"]';
const shippedDark = block(shippedCss, DARK);
const approvedDark = block(approvedCss, DARK);

const shippedColours = Object.keys(shipped).filter((k) => k.startsWith("--color-"));
const V4_ROLE_NAMES = V4_COLOUR_ROLES.map((r) => `--color-${r}`);
// RT-1610: roles whose value v5.0 (DESIGN.md §13.2) sets, pinned below, not traced to RT-392.
const V5_ROLE_NAMES = [...V5_RETUNED, ...V5_COLOUR_ROLES].map((r) => `--color-${r}`);
const NOT_RT392 = new Set([...V4_ROLE_NAMES, ...V5_ROLE_NAMES]);
const VIZ_ROLES = [...VIZ_CATEGORICAL, ...VIZ_SEQUENTIAL, ...VIZ_DIVERGING];

/** A role's hex in a palette; an alias resolves within the same palette. */
function resolve(name: string, palette: Record<string, string> = shipped): string {
  const v = palette[`--color-${name}`];
  if (v === undefined) throw new Error(`--color-${name} is not defined`);
  const alias = /^var\(--color-([a-z0-9-]+)\)$/.exec(v);
  return alias ? resolve(alias[1], palette) : v;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(fg: string, bg: string, palette: Record<string, string> = shipped): number {
  const [hi, lo] = [luminance(resolve(fg, palette)), luminance(resolve(bg, palette))].sort(
    (a, b) => b - a,
  );
  return (hi + 0.05) / (lo + 0.05);
}

// Retired identity values from the pre-RT-396 tokens.css (dark default, navy, gold).
const RETIRED = [
  "#0d1520",
  "#131e2e",
  "#1a2840",
  "#0a1018",
  "#1e2d42",
  "#2a3d55",
  "#3a5270",
  "#e8eef5",
  "#8a9db5",
  "#4a5e78",
  "#c8a24a",
  "#2a2010",
  "#8a6a2a",
  "#1f4e7a",
  "#163d61",
  "#0e1e30",
  "#2e7da3",
  "#9a2730",
  "200, 162, 74",
  "31, 78, 122",
];

// CSS: any hex or rgb(). TS/TSX: only a quoted hex (an inline style), so an
// href="#id" or a "#123" label is not a false hit.
const rawColour = (file: string): RegExp =>
  file.endsWith(".css") ? /#[0-9a-fA-F]{3,8}\b|rgba?\(/ : /["'`]#[0-9a-fA-F]{3,8}["'`]|rgba?\(/;

function cssFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== "generated") cssFiles(full, acc);
    } else if (/\.(css|tsx?)$/.test(entry)) {
      acc.push(full);
    }
  }
  return acc;
}

describe("RT-396 light-first tokens", () => {
  test("every shipped colour token equals its RT-392 approved light value", () => {
    expect(shippedColours.length).toBeGreaterThan(0);
    // The v4.0 roles (RT-989) come from DESIGN.md §12.1, not the RT-392 block;
    // their values are pinned in the RT-989 tests below.
    for (const name of shippedColours.filter((n) => !NOT_RT392.has(n))) {
      expect({ name, value: shipped[name] }).toEqual({ name, value: approved[name] });
    }
    expect(shipped["--shadow-overlay"]).toBe(approved["--shadow-overlay"]);
  });

  test("the 13 roles and the derived roles are all shipped", () => {
    const roles = [
      "background",
      "surface",
      "surface-sunken",
      "text",
      "text-muted",
      "border",
      "primary",
      "primary-emphasis",
      "primary-soft",
      "success",
      "warning",
      "danger",
      "info",
      "on-primary",
      "control-border",
      "focus-ring",
      "scrim",
      ...V4_COLOUR_ROLES,
      ...V5_COLOUR_ROLES,
      ...VIZ_ROLES,
    ];
    expect(shippedColours.sort()).toEqual(roles.map((r) => `--color-${r}`).sort());
  });

  test("radius follows 8 / 12 / 16 (UX-04)", () => {
    expect(shipped["--radius-control"]).toBe("8px");
    expect(shipped["--radius-object"]).toBe("12px");
    expect(shipped["--radius-overlay"]).toBe("16px");
  });

  test.each(CONTRAST_PAIRS)("%s on %s passes WCAG AA (>= %s:1)", (fg, bg, min) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(min);
  });

  test("no retired value and no raw colour outside tokens.css remains in src/", () => {
    const tokensFile = join(root, "src", "styles", "tokens.css");
    // RT-944: one assertion over every hit. An expect per file and value (about
    // 9,600 as src/ grew) was two thirds of this test's time, and under
    // full-suite load the test ran past its 5 s budget.
    const files = cssFiles(join(root, "src"));
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, "utf8"));
      for (const value of RETIRED) if (code.includes(value)) hits.push(`${file}: ${value}`);
      if (file !== tokensFile && rawColour(file).test(code)) hits.push(`${file}: raw colour`);
    }
    expect(hits).toEqual([]);
  });
});

/**
 * RT-989 v4.0 "Ink & Receipt" roles (DESIGN.md §12.1 and §12.5; Confluence 62816260
 * D-V1..D-V3, D-V6), with the RT-1037 dark values (§12.8.4, D-V10). Components
 * must not spell their values.
 */
describe("RT-989 / RT-1037 v4.0 roles", () => {
  const V4_HEX = ["#0a2125", "#5fe0cf", "#a9c2c5", "#f3f4f2"];
  // RT-991 adds on-ink (white on Ink, the same in every theme): a role, so a
  // component never spells #ffffff; its value is pinned here, not in V4_HEX.

  test("the colour roles have the §12.1 light values", () => {
    expect(Object.fromEntries(V4_COLOUR_ROLES.map((r) => [r, resolve(r)]))).toEqual({
      ink: "#0a2125",
      mint: "#5fe0cf",
      "ink-muted": "#a9c2c5",
      "on-ink": "#ffffff",
      canvas: "#f3f4f2", // v5.0 (RT-1610)
      "action-fill": "#0a2125",
      "on-action-fill": "#ffffff",
    });
  });

  test("the elevation role is one hairline plus a 32px, -24px spread shadow at 25% Ink", () => {
    expect(shipped["--shadow-resting"]).toBe(
      "0 1px 2px rgb(10 33 37 / 0.04), 0 12px 32px -24px rgb(10 33 37 / 0.25)",
    );
    // The shadow's rgb is --color-ink: 0a2125 = 10 33 37.
    expect(resolve("ink")).toBe("#0a2125");
  });

  test("the radius roles are 20 (panels), 10-12 (controls) and 14 (search)", () => {
    expect({
      panel: shipped["--radius-panel"],
      field: shipped["--radius-field"],
      fieldLg: shipped["--radius-field-lg"],
      search: shipped["--radius-search"],
    }).toEqual({ panel: "20px", field: "10px", fieldLg: "12px", search: "14px" });
  });

  test("RT-1037: the dark block restates every v4.0 role with the D-V10 values", () => {
    expect(Object.fromEntries(V4_COLOUR_ROLES.map((r) => [r, resolve(r, shippedDark)]))).toEqual({
      ink: "#0a2125",
      mint: "#5fe0cf",
      "ink-muted": "#a9c2c5",
      "on-ink": "#ffffff",
      canvas: "#0e1415", // v5.0 (RT-1610)
      "action-fill": "#5fe0cf",
      "on-action-fill": "#0a2125",
    });
    // Restated, not inherited: the test resolves dark pairs inside the dark block.
    for (const role of V4_COLOUR_ROLES) expect(shippedDark).toHaveProperty(`--color-${role}`);
    // Canvas is the approved dark background, and the shadow is an alpha of it.
    expect(resolve("canvas", shippedDark)).toBe(resolve("background", shippedDark));
    expect(shippedDark["--shadow-resting"]).toBe(
      "0 1px 2px rgb(14 20 21 / 0.6), 0 12px 32px -24px rgb(14 20 21 / 0.9)",
    );
  });

  test.each(V4_DARK_PAIRS)("dark: %s on %s passes (>= %s:1)", (fg, bg, min) => {
    expect(ratio(fg, bg, shippedDark)).toBeGreaterThanOrEqual(min);
  });

  test.each(V4_LIGHT_PAIRS)("%s on %s passes (>= %s:1)", (fg, bg, min) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(min);
  });

  test.each(V4_FORBIDDEN_PAIRS)(
    "%s on %s is a forbidden pair (stays under %s:1)",
    (fg, bg, max) => {
      expect(ratio(fg, bg)).toBeLessThan(max);
    },
  );

  test("Mint on white is recorded at 1.6:1", () => {
    expect(ratio("mint", "surface")).toBeCloseTo(1.6, 1);
  });

  test("no component file spells a v4.0 value: only tokens.css does", () => {
    const tokensFile = join(root, "src", "styles", "tokens.css");
    const hits: string[] = [];
    for (const file of cssFiles(join(root, "src"))) {
      if (file === tokensFile) continue;
      const code = stripComments(readFileSync(file, "utf8")).toLowerCase();
      for (const hex of V4_HEX) if (code.includes(hex)) hits.push(`${file}: ${hex}`);
      if (/rgba?\(\s*10[ ,]+33[ ,]+37\b/.test(code)) hits.push(`${file}: rgb(10 33 37)`);
    }
    expect(hits).toEqual([]);
  });
});

describe("RT-397 Dubai type", () => {
  const typeTokens = Object.keys(approved).filter((k) => /^--(font|text|leading|weight)-/.test(k));

  test("every type token equals its approved value, and no other type token is shipped", () => {
    expect(typeTokens.length).toBeGreaterThan(0);
    for (const name of typeTokens) {
      expect({ name, value: shipped[name] }).toEqual({ name, value: approved[name] });
    }
    const shippedType = Object.keys(shipped).filter((k) =>
      /^--(font|text|leading|weight)-/.test(k),
    );
    expect(shippedType.sort()).toEqual([...typeTokens].sort());
  });

  test("Dubai leads the UI stack and Inter is gone from src/", () => {
    expect(shipped["--font-sans"].startsWith('"Dubai"')).toBe(true);
    for (const file of cssFiles(join(root, "src"))) {
      const code = stripComments(readFileSync(file, "utf8"));
      expect({ file, inter: /\bInter\b/.test(code) }).toEqual({ file, inter: false });
    }
  });

  test("CSS keeps the 12px floor, the three Dubai weights, and no tracking", () => {
    const tokensFile = join(root, "src", "styles", "tokens.css");
    for (const file of cssFiles(join(root, "src")).filter((f) => f.endsWith(".css"))) {
      const code = stripComments(readFileSync(file, "utf8"));
      // Any font size written in px below 12, or in rem below 0.75.
      const sizes = [...code.matchAll(/font(?:-size)?:[^;]*?(\d*\.?\d+)(px|rem)/g)];
      const small = sizes.filter(([, n, unit]) => Number(n) * (unit === "rem" ? 16 : 1) < 12);
      expect({ file, small: small.map((m) => m[0]) }).toEqual({ file, small: [] });
      // Relative keywords shrink below the floor without a number to check.
      const keyword = /font(?:-size)?:[^;]*\b(smaller|x-small|xx-small)\b/.test(code);
      expect({ file, keyword }).toEqual({ file, keyword: false });
      // RT-1717: VNext carries its own type system (--d-*): numeric weights are allowed there but
      // pinned to the three it bundles (400, 600, 700) by vnext-guardrails.test.ts, and tracking
      // may only be reset to zero (the Arabic reset), never set. Every legacy file keeps the
      // original, absolute rules: any letter-spacing and any numeric weight outside tokens.css fails.
      const vnext = file.includes(`${join("src", "next")}`);
      const nonZeroTracking =
        /letter-spacing\s*:(?!\s*0(?:px|em|rem)?\s*(?:!important)?\s*[;}])/.test(code);
      const tracking = vnext ? nonZeroTracking : /letter-spacing/.test(code);
      expect({ file, tracking }).toEqual({ file, tracking: false });
      if (file !== tokensFile && !vnext) {
        const numericWeight = /font-weight:\s*\d|font:\s*\d{3}\s/.test(code);
        expect({ file, numericWeight }).toEqual({ file, numericWeight: false });
      }
    }
  });
});

describe("RT-398 dark theme", () => {
  test("the dark block equals the approved dark block, every value", () => {
    expect(Object.keys(approvedDark).length).toBeGreaterThan(0);
    // The v4.0 roles (RT-1037) come from DESIGN.md §12.8.4, not the RT-392 block;
    // their dark values are pinned in the RT-989 tests above.
    const rt392Dark = Object.fromEntries(
      Object.entries(shippedDark).filter(
        ([name]) => !NOT_RT392.has(name) && name !== "--shadow-resting",
      ),
    );
    const rt392Approved = Object.fromEntries(
      Object.entries(approvedDark).filter(([name]) => !NOT_RT392.has(name)),
    );
    expect(rt392Dark).toEqual(rt392Approved);
  });

  test("the dark block comes after :root, so it wins at equal specificity", () => {
    expect(shippedCss.indexOf(`${DARK} {`)).toBeGreaterThan(shippedCss.indexOf(":root {"));
  });

  test("on-primary is the dark background in dark (text on a teal fill is dark)", () => {
    expect(resolve("on-primary", shippedDark)).toBe(resolve("background", shippedDark));
  });

  test.each(CONTRAST_PAIRS)("dark: %s on %s passes WCAG AA (>= %s:1)", (fg, bg, min) => {
    expect(ratio(fg, bg, shippedDark)).toBeGreaterThanOrEqual(min);
  });
});

describe("RT-822 data-viz tokens", () => {
  // Status and intent roles a data colour must never reuse (UX-13).
  const RESERVED = [
    "primary",
    "primary-emphasis",
    "primary-soft",
    "success",
    "warning",
    "danger",
    "info",
  ];
  const themes = [
    ["light", shipped],
    ["dark", shippedDark],
  ] as const;

  test.each(themes)("%s: no data-viz role equals or aliases a status or intent role", (_, p) => {
    const reservedValues = new Set(RESERVED.map((r) => resolve(r, p)));
    for (const role of VIZ_ROLES) {
      const raw = p[`--color-${role}`];
      expect({ role, aliases: RESERVED.some((r) => raw === `var(--color-${r})`) }).toEqual({
        role,
        aliases: false,
      });
      expect({ role, reused: reservedValues.has(resolve(role, p)) }).toEqual({
        role,
        reused: false,
      });
    }
  });

  test.each(themes)("%s: the eight categorical slots are distinct", (_, p) => {
    expect(new Set(VIZ_CATEGORICAL.map((r) => resolve(r, p))).size).toBe(VIZ_CATEGORICAL.length);
  });

  test("sequential runs from the surface outward: lighter to darker in light, darker to lighter in dark", () => {
    const lum = (p: Record<string, string>) => VIZ_SEQUENTIAL.map((r) => luminance(resolve(r, p)));
    const light = lum(shipped);
    const dark = lum(shippedDark);
    expect(light).toEqual([...light].sort((a, b) => b - a));
    expect(dark).toEqual([...dark].sort((a, b) => a - b));
  });

  test("forced colours map every data-viz role to a system colour", () => {
    const start = shippedCss.indexOf("@media (forced-colors: active)");
    expect(start).toBeGreaterThan(shippedCss.indexOf(`${DARK} {`));
    const body = shippedCss.slice(start, shippedCss.indexOf("}", start));
    const mapped = Object.fromEntries(
      [...body.matchAll(/(--color-viz-[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
    );
    for (const role of VIZ_ROLES) {
      expect({ role, value: mapped[`--color-${role}`] }).toEqual({
        role,
        value: expect.stringMatching(/^(CanvasText|GrayText|Canvas)$/),
      });
    }
  });
});

/**
 * RT-1610 v5.0 «Console system v3» roles (DESIGN.md §13.2, contrast §13.8; owner
 * decision D9 of RT-1608, UX-02 amendment of 2026-11-26 on Confluence 62816260).
 */
describe("RT-1610 v5.0 roles", () => {
  const themes = [
    ["light", shipped],
    ["dark", shippedDark],
  ] as const;

  test("the retuned and new roles have the §13.2 values, light and dark", () => {
    const pick = (p: Record<string, string>) =>
      Object.fromEntries([...V5_RETUNED, ...V5_COLOUR_ROLES].map((r) => [r, resolve(r, p)]));
    expect(pick(shipped)).toEqual({
      background: "#f3f4f2",
      surface: "#ffffff",
      "surface-sunken": "#f7f8f6",
      text: "#14201f",
      "text-muted": "#56605e",
      border: "#dfe3e0",
      primary: "#007560",
      "primary-soft": "#e2f2ee",
      success: "#1f6f43",
      warning: "#8f5300",
      danger: "#b3261e",
      selection: "#eef6f4",
      "success-soft": "#e4f3ea",
      "warning-soft": "#fff2dc",
      "danger-soft": "#fcebe9",
      "unknown-border": "#56605e",
      "unknown-text": "#14201f",
      side: "#e9ece9",
      "side-text": "#24302f",
      "side-muted": "#55625f",
      "topbar-field": "#14353a",
      "topbar-line": "#2d4d52",
      "topbar-muted": "#b9cccf",
      attention: "#ff6b5e",
      band: "#0a2125",
      "on-band": "#ffffff",
      "band-action-fill": "#5fe0cf",
      "on-band-action-fill": "#0a2125",
      perforation: "#dfe3e0",
    });
    expect(pick(shippedDark)).toEqual({
      background: "#0e1415",
      surface: "#172021",
      "surface-sunken": "#121a1b",
      text: "#e9efee",
      "text-muted": "#a5b3b1",
      border: "#2a3738",
      primary: "#4cc7ac",
      "primary-soft": "#12302b",
      success: "#6fd39a",
      warning: "#f0b45c",
      danger: "#ff8a80",
      selection: "#1b2c2a",
      "success-soft": "#16301f",
      "warning-soft": "#3a2a12",
      "danger-soft": "#3a1d1b",
      "unknown-border": "#a5b3b1",
      "unknown-text": "#e9efee",
      side: "#121a1b",
      "side-text": "#dfe7e6",
      "side-muted": "#9fb0ae",
      "topbar-field": "#14292c",
      "topbar-line": "#2a4246",
      "topbar-muted": "#a5b3b1",
      attention: "#ff6b5e",
      band: "#0a2125",
      "on-band": "#ffffff",
      "band-action-fill": "#5fe0cf",
      "on-band-action-fill": "#0a2125",
      perforation: "#2a3738",
    });
  });

  test("the page background is the canvas role in both themes", () => {
    expect(shipped["--color-background"]).toBe("var(--color-canvas)");
    expect(shippedDark["--color-background"]).toBe("var(--color-canvas)");
  });

  test("UNKNOWN is no longer the danger colour: its outline and word are neutral roles", () => {
    for (const [, p] of themes) {
      expect(p["--color-unknown-border"]).toBe("var(--color-text-muted)");
      expect(p["--color-unknown-text"]).toBe("var(--color-text)");
    }
  });

  test.each(themes.flatMap(([t]) => V5_PAIRS.map((pair) => [t, ...pair] as const)))(
    "%s: %s on %s passes (>= %s:1)",
    (theme, fg, bg, min) => {
      expect(ratio(fg, bg, theme === "light" ? shipped : shippedDark)).toBeGreaterThanOrEqual(min);
    },
  );

  test("every v5.0 role is restated in the dark block", () => {
    for (const role of [...V5_RETUNED, ...V5_COLOUR_ROLES]) {
      expect(shippedDark).toHaveProperty(`--color-${role}`);
    }
  });

  test("forced colours map every new v5.0 role to a system colour", () => {
    const start = shippedCss.indexOf("@media (forced-colors: active)");
    const body = shippedCss.slice(start, shippedCss.indexOf("}", start));
    const mapped = Object.fromEntries(
      [...body.matchAll(/(--color-[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
    );
    // Exact: surfaces Canvas, text CanvasText, secondary GrayText, the band
    // action a button pair. No Highlight fill: the agent keeps text CanvasText.
    const expected: Record<string, string> = {
      selection: "Canvas",
      "success-soft": "Canvas",
      "warning-soft": "Canvas",
      "danger-soft": "Canvas",
      "unknown-border": "CanvasText",
      "unknown-text": "CanvasText",
      side: "Canvas",
      "side-text": "CanvasText",
      "side-muted": "GrayText",
      "topbar-field": "Canvas",
      "topbar-line": "GrayText",
      "topbar-muted": "CanvasText",
      attention: "Canvas",
      band: "Canvas",
      "on-band": "CanvasText",
      "band-action-fill": "ButtonFace",
      "on-band-action-fill": "ButtonText",
      perforation: "GrayText",
    };
    expect(Object.keys(expected).sort()).toEqual([...V5_COLOUR_ROLES].sort());
    expect(Object.fromEntries(V5_COLOUR_ROLES.map((r) => [r, mapped[`--color-${r}`]]))).toEqual(
      expected,
    );
  });
});
