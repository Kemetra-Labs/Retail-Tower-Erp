import { TIER1, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1717: bidirectional CSS isolation, measured in a real browser. The build ships one global
 * stylesheet (cssCodeSplit is off), so the VNext rules load on every legacy page.
 *
 *  1. VNext → legacy: on every Tier 1 legacy route, the computed style of every element is the same
 *     with the VNext rules present and with them removed from the live stylesheet. A VNext rule that
 *     reached a legacy element would change a computed value here. (The unit test
 *     vnext-css-isolation.test.ts proves the other half: no VNext rule is written without its
 *     `[data-ui=vnext]` / `d-` scope.)
 *  2. legacy → VNext: the global legacy rules (checkbox size, caret/accent colour, the focus ring,
 *     `small`) do not decide how a VNext control looks.
 */

/** Computed style of every element under <body>, one line per element. */
const snapshot = (page: Page): Promise<string> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("body *"))
      .map((el) => {
        const cs = getComputedStyle(el);
        return Array.from(cs, (p) => `${p}:${cs.getPropertyValue(p)}`).join(";");
      })
      .join("\n"),
  );

/** Removes every rule whose selector names the VNext root or a d- class (recursing into @media). */
const stripVNextRules = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const scoped = /\[data-ui=["']?vnext|\.d-[a-z]/;
    type Owner = CSSStyleSheet | CSSGroupingRule;
    type Rule = CSSRule & { cssRules?: CSSRuleList; selectorText?: string };
    const isScoped = (rule: Rule): boolean =>
      rule.selectorText !== undefined && scoped.test(rule.selectorText);
    const strip = (owner: Owner): number => {
      let removed = 0;
      for (let i = owner.cssRules.length - 1; i >= 0; i--) {
        const rule = owner.cssRules[i] as Rule;
        if (isScoped(rule)) {
          owner.deleteRule(i);
          removed++;
        } else if (rule.cssRules && rule.selectorText === undefined) {
          removed += strip(rule as unknown as CSSGroupingRule);
        }
      }
      return removed;
    };
    let total = 0;
    for (const sheet of Array.from(document.styleSheets)) total += strip(sheet);
    return total;
  });

test.describe("VNext CSS cannot reach a legacy page", () => {
  test("every Tier 1 route computes identically with and without the VNext rules", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await mockRealisticApi(page);
    await page.addStyleTag({ content: "" }).catch(() => undefined);
    for (const route of TIER1) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      await page.locator("main, #main").first().waitFor();
      const before = await snapshot(page);
      const removed = await stripVNextRules(page);
      // The VNext rules must be in the shipped sheet at all, or this proves nothing.
      expect(removed, `VNext rules found in the live stylesheet on ${route}`).toBeGreaterThan(300);
      const after = await snapshot(page);
      expect(after === before, `computed style changed on ${route}`).toBe(true);
    }
  });
});

test.describe("legacy CSS cannot reach a VNext control", () => {
  test("checkbox, switch, <small>, caret/accent, font and focus ring are VNext's own", async ({
    page,
  }) => {
    await mockRealisticApi(page, {
      user: { id: "u1", email: "o@x.eg", display_name: "O", is_platform_admin: false },
      active_tenant: { id: "t1", name: "T" },
      active_store: null,
      active_role_code: "owner",
      memberships: [{ tenant_id: "t1", tenant_name: "T", role_code: "owner" }],
    });
    await page.goto("/next/components");
    await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
    const m = await page.evaluate(() => {
      const root = document.querySelector("[data-ui=vnext]") as HTMLElement;
      const probe = (css: string): string => {
        const el = document.createElement("i");
        el.style.cssText = css;
        root.append(el);
        const v = getComputedStyle(el).color;
        el.remove();
        return v;
      };
      const box = (sel: string) => {
        const r = (document.querySelector(sel) as HTMLElement).getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      };
      const small = document.createElement("small");
      small.textContent = "x";
      root.append(small);
      const smallSize = getComputedStyle(small).fontSize;
      small.remove();
      const cs = getComputedStyle(root);
      return {
        check: box(".d-check input"),
        sw: box(".d-switch input"),
        smallSize,
        accent: cs.accentColor,
        nile: probe("color:var(--d-nile)"),
        caret: cs.caretColor,
        ink: probe("color:var(--d-ink)"),
        font: cs.fontFamily,
      };
    });
    expect(m.check).toEqual([24, 24]);
    expect(m.sw).toEqual([46, 26]);
    expect(m.smallSize).toBe("13px");
    expect(m.accent).toBe(m.nile);
    expect(m.caret).toBe(m.ink);
    expect(m.font.replaceAll(/["']/g, "").startsWith("VNext Plex")).toBe(true);

    // Keyboard focus draws VNext's ring, not the legacy 2px teal outline.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const root = document.querySelector("[data-ui=vnext]") as HTMLElement;
      const probe = document.createElement("i");
      probe.style.color = "var(--d-focus)";
      const top = el.closest(".d-top");
      (top ?? root).append(probe);
      const focus = getComputedStyle(probe).color;
      const barFocus = (() => {
        probe.style.color = "var(--d-focus-bar)";
        return getComputedStyle(probe).color;
      })();
      probe.remove();
      const cs = getComputedStyle(el);
      return {
        outline: cs.outlineColor,
        focus,
        barFocus,
        inTop: Boolean(top),
        width: cs.outlineWidth,
      };
    });
    expect([ring.focus, ring.barFocus]).toContain(ring.outline);
    expect(ring.width).toBe("2px");
  });
});

/* ---------- RT-1717 acceptance: inherited properties, fonts, overlays, legacy overlays ---------- */

const OWNER = {
  user: { id: "u1", email: "o@x.eg", display_name: "O", is_platform_admin: false },
  active_tenant: { id: "t1", name: "T" },
  active_store: null,
  active_role_code: "owner",
  memberships: [{ tenant_id: "t1", tenant_name: "T", role_code: "owner" }],
};

/** Computed style of every element inside the VNext root (the root included), one line each. */
const vnextSnapshot = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("[data-ui=vnext], [data-ui=vnext] *")).map((el, i) => {
      const cs = getComputedStyle(el);
      const props = Array.from(cs).map((p) => `${p}:${cs.getPropertyValue(p)}`);
      return `${i} <${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 40)}> ${props.join(";")}`;
    }),
  );

/** First element and property that differ between two snapshots, for a readable failure. */
function firstDiff(a: string[], b: string[]): string {
  if (a.length !== b.length) return `element count ${a.length} -> ${b.length}`;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const pa = (a[i] ?? "").split(";");
    const pb = (b[i] ?? "").split(";");
    const d = pa.find((p, k) => p !== pb[k]);
    return `${(a[i] ?? "").slice(0, 60)} :: ${d} -> ${pb[pa.indexOf(d ?? "")]}`;
  }
  return "none";
}

test.describe("legacy globals and inherited properties cannot change VNext", () => {
  test("setting every inheritable legacy global on <html> and <body> leaves the VNext subtree unchanged, overlay open", async ({
    page,
  }) => {
    // The skeleton shimmer animates by design; freeze it so a snapshot compares styles, not time.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockRealisticApi(page, OWNER);
    await page.goto("/next/components");
    await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
    // An overlay in the tree too: the posting filter's popover is portaled inside the VNext root.
    await page
      .getByRole("button", { name: /Posting|الترحيل/ })
      .first()
      .click();
    await expect(page.locator("[data-ui=vnext] .d-pop")).toBeVisible();
    const before = await vnextSnapshot(page);
    await page.evaluate(() => {
      const hostile = [
        "font-family: Georgia, serif",
        "font-size: 31px",
        "font-weight: 800",
        "font-style: italic",
        "line-height: 3",
        "letter-spacing: 4px",
        "word-spacing: 9px",
        "text-transform: uppercase",
        "text-indent: 20px",
        "text-shadow: 3px 3px red",
        "text-align: center",
        "font-variant: small-caps",
        "font-feature-settings: 'smcp'",
        "font-kerning: none",
        "cursor: wait",
        "color: rgb(255, 0, 0)",
        "accent-color: red",
        "caret-color: red",
        "list-style: square",
        "quotes: '<<' '>>'",
        "tab-size: 20",
        "hyphens: auto",
        "overflow-wrap: anywhere",
        "-webkit-text-fill-color: red",
        "-webkit-font-smoothing: none",
      ].join(";");
      for (const el of [document.documentElement, document.body]) el.style.cssText += `;${hostile}`;
    });
    const after = await vnextSnapshot(page);
    expect(after.length).toBe(before.length);
    expect(
      firstDiff(before, after),
      "first VNext element/property changed by a legacy global",
    ).toBe("none");
  });
});

test.describe("fonts do not cross", () => {
  test("legacy pages never load or use a VNext face; VNext never uses a legacy face", async ({
    page,
  }) => {
    await mockRealisticApi(page);
    await page.goto("/sales");
    await page.waitForLoadState("networkidle");
    const legacy = await page.evaluate(async () => {
      await document.fonts.ready;
      const faces = [...document.fonts];
      const vnextFaces = faces.filter((f) => f.family.replaceAll(/["']/g, "").startsWith("VNext"));
      const used = new Set<string>();
      for (const el of document.querySelectorAll("body *")) {
        used.add(getComputedStyle(el).fontFamily);
      }
      return {
        declared: vnextFaces.length,
        loaded: vnextFaces.filter((f) => f.status === "loaded").map((f) => f.family),
        usedVNext: [...used].filter((f) => f.includes("VNext")),
      };
    });
    expect(legacy.declared).toBeGreaterThan(0);
    expect(legacy.loaded, "a VNext face was downloaded on a legacy page").toEqual([]);
    expect(legacy.usedVNext).toEqual([]);

    await page.unroute("**/api/v1/**");
    await mockRealisticApi(page, OWNER);
    await page.goto("/next/components");
    await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
    const vnext = await page.evaluate(async () => {
      await document.fonts.ready;
      const families = new Set<string>();
      for (const el of document.querySelectorAll("[data-ui=vnext], [data-ui=vnext] *")) {
        families.add(getComputedStyle(el).fontFamily.replaceAll(/["']/g, ""));
      }
      return {
        families: [...families],
        plex600: document.fonts.check('600 16px "VNext Plex"'),
        plex400: document.fonts.check('400 16px "VNext Plex"'),
        readex: document.fonts.check('600 16px "VNext Readex"'),
      };
    });
    for (const f of vnext.families)
      expect(f, `VNext element uses ${f}`).toMatch(
        /^VNext (Plex|Readex)|monospace|ui-monospace|Menlo|SFMono|Consolas/,
      );
    expect(vnext.plex600 && vnext.plex400 && vnext.readex).toBe(true);
  });
});

test.describe("overlays", () => {
  test("every VNext overlay is portaled inside the VNext root and styled by it", async ({
    page,
  }) => {
    await mockRealisticApi(page, OWNER);
    await page.goto("/next/components");
    await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
    const overlays: Array<[string, () => Promise<void>]> = [
      ["scope", () => page.locator("#d-scope").click()],
      ["account", () => page.locator("#d-avatar").click()],
      ["search", () => page.keyboard.press("Control+KeyK")],
      [
        "filter",
        () =>
          page
            .getByRole("button", { name: /Payment|الدفع/ })
            .first()
            .click(),
      ],
      [
        "dialog",
        () =>
          page
            .locator("button.d-btn")
            .filter({ hasText: /confirm dialog|نافذة تأكيد/ })
            .click(),
      ],
    ];
    for (const [name, open] of overlays) {
      await open();
      const info = await page.evaluate(() => {
        const el = document.querySelector(
          "[data-ui=vnext] [role=dialog], [data-ui=vnext] [aria-modal=true]",
        ) as HTMLElement | null;
        if (!el) return null;
        const all = document.querySelectorAll(
          "[role=dialog], [role=alertdialog], [aria-modal=true]",
        );
        const cs = getComputedStyle(el);
        return {
          insideRoot: el.closest("[data-ui=vnext]") !== null,
          outsideRoot: [...all].filter((d) => d.closest("[data-ui=vnext]") === null).length,
          font: cs.fontFamily.replaceAll(/["']/g, ""),
          bg: cs.backgroundColor,
        };
      });
      expect(info, `${name} overlay found inside the VNext root`).not.toBeNull();
      expect(info?.outsideRoot, `${name}: a dialog outside the root`).toBe(0);
      expect(info?.font, name).toMatch(/^VNext/);
      expect(info?.bg, `${name} has its own surface`).not.toBe("rgba(0, 0, 0, 0)");
      await page.keyboard.press("Escape");
      await expect(
        page.locator("[data-ui=vnext] [role=dialog], [data-ui=vnext] [role=alertdialog]"),
      ).toHaveCount(0);
    }
  });

  test("a legacy overlay (the Ctrl K navigator) computes identically with the VNext rules removed", async ({
    page,
  }) => {
    await mockRealisticApi(page);
    await page.goto("/");
    await page.locator("main, #main").first().waitFor();
    await page.keyboard.press("Control+KeyK");
    const dialog = page.getByRole("dialog").first();
    await expect(dialog).toBeVisible();
    await page.waitForLoadState("networkidle");
    const inside = await dialog.evaluate((el) => ({
      vnextAncestor: el.closest("[data-ui]") !== null,
      font: getComputedStyle(el).fontFamily,
    }));
    expect(inside.vnextAncestor).toBe(false);
    expect(inside.font).not.toContain("VNext");
    const before = await snapshot(page);
    const removed = await stripVNextRules(page);
    expect(removed).toBeGreaterThan(300);
    const after = await snapshot(page);
    expect(after === before, "legacy overlay changed when VNext rules were removed").toBe(true);
  });
});
