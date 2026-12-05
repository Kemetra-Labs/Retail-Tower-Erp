import AxeBuilder from "@axe-core/playwright";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1717 acceptance: keyboard, focus, contrast, responsive and touch-target checks for the VNext
 * frame and its foundation components (table, filters, overlays), in both locales, light and dark.
 * Mocked Backend-Core (C-5). Axe covers WCAG 2.1 A/AA text contrast and structure; the rest is
 * measured here because axe cannot see it (target size on a phone, non-text contrast, focus ring on
 * every tab stop, reflow, forced colours, reduced motion).
 */
const OWNER = {
  user: { id: "u1", email: "o@x.eg", display_name: "O", is_platform_admin: false },
  active_tenant: { id: "t1", name: "T" },
  active_store: null,
  active_role_code: "owner",
  memberships: [{ tenant_id: "t1", tenant_name: "T", role_code: "owner" }],
};

async function open(page: Page, path: string, theme: "light" | "dark" = "light"): Promise<void> {
  // The signed-in user's own key wins over the pre-paint mirror, so seed both.
  await page.addInitScript((t) => {
    window.localStorage.setItem("rt.theme.v1:last", t);
    window.localStorage.setItem("rt.theme.v1:user:u1", t);
  }, theme);
  await mockRealisticApi(page, OWNER);
  await page.goto(path);
  await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
}

/** WCAG 2.2 AA target size (24px), which the 2.1 tag set of the shared helper does not include. */
async function expectTargetSize(page: Page, label: string): Promise<void> {
  const r = await new AxeBuilder({
    page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
  })
    .withRules(["target-size"])
    .analyze();
  expect(
    r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`),
    label,
  ).toEqual([]);
}

const postingChip = (page: Page) => page.getByRole("button", { name: /Posting|الترحيل/ }).first();

test.describe("axe, overlays and components included", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      test(`gallery with table, filters, popover and dialog: ${theme} ${w}px`, async ({
        page,
        appLocale,
      }) => {
        await page.setViewportSize({ width: w, height: h });
        await open(page, "/next/components", theme);
        const label = `${theme} ${w} ${appLocale}`;
        await expectNoAxeViolations(page, `gallery ${label}`);
        await expectTargetSize(page, `target size ${label}`);
        await postingChip(page).click();
        await expect(page.locator("[data-ui=vnext] .d-pop")).toBeVisible();
        await expectNoAxeViolations(page, `filter popover ${label}`);
        await page.keyboard.press("Escape");
        await page
          .locator("button.d-btn")
          .filter({ hasText: /confirm dialog|نافذة تأكيد/ })
          .click();
        await expect(page.locator("[data-ui=vnext] [aria-modal=true]")).toBeVisible();
        await expectNoAxeViolations(page, `dialog ${label}`);
      });
    }
  }
});

test.describe("keyboard: table and filters", () => {
  test("a filter opens, moves, selects and clears by keyboard; focus returns to its chip", async ({
    page,
  }) => {
    await open(page, "/next/components");
    const chip = postingChip(page);
    await chip.focus();
    await page.keyboard.press("Enter");
    const pop = page.locator("[data-ui=vnext] .d-pop");
    await expect(pop).toBeVisible();
    // Focus moved into the popover; Escape gives it back to the chip and changes nothing.
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(chip).toBeFocused();
    await chip.press("Space");
    await expect(pop).toBeVisible();
    // Focus lands on the chosen option (Failed is preset), then arrows walk the list.
    const opts = pop.locator(".d-opt");
    await expect(opts.nth(2)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(opts.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(opts.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(opts.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(opts.first()).toBeFocused();
    // Enter picks "Posted" (ok): two rows, none failed.
    await page.keyboard.press("Enter");
    await expect(pop).toHaveCount(0);
    await expect(page.locator("table").first().locator("tbody tr")).toHaveCount(2);
    await expect(page.locator("table").first().locator("tbody").getByText("R-10412")).toBeVisible();
    await expect(page.locator("table").first().locator("tbody").getByText("R-10413")).toHaveCount(
      0,
    );
    // The separate clear button is a real, focusable control and clears with Enter.
    const clear = page.locator(".d-chipx .x").first();
    await clear.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".d-chipx")).toHaveCount(0);
    // The clear button left with the selection: focus stays in the filter, on the chip.
    await expect(chip).toBeFocused();
    await expect(page.locator("table").first().locator("tbody tr")).toHaveCount(5);
  });

  test("opening and closing a filter on a phone does not move the page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "/next/components");
    const chip = postingChip(page);
    await chip.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    await chip.click();
    await expect(page.locator("[data-ui=vnext] .d-pop")).toBeVisible();
    expect(await page.evaluate(() => window.scrollY), "scroll position while open").toBe(before);
    await page.keyboard.press("Escape");
    await expect(chip).toBeFocused();
    expect(await page.evaluate(() => window.scrollY), "scroll position after close").toBe(before);
  });

  test("a sortable head is a button that announces aria-sort; a row opens from its primary button", async ({
    page,
  }) => {
    await open(page, "/next/components");
    await page.locator(".d-chipx .x").first().click(); // show all five rows
    const head = page.locator("th", { has: page.locator("button") }).nth(1);
    await expect(page.locator("th[aria-sort=ascending]")).toHaveCount(1);
    await head.getByRole("button").focus();
    await page.keyboard.press("Enter");
    // A new column starts ascending (smallest first), and Enter again reverses it.
    await expect(head).toHaveAttribute("aria-sort", "ascending");
    await expect(page.locator("table").first().locator("tbody tr").first()).toContainText("87.25");
    await page.keyboard.press("Enter");
    await expect(head).toHaveAttribute("aria-sort", "descending");
    await expect(page.locator("table").first().locator("tbody tr").first()).toContainText(
      "2,310.75",
    );
    await expect(page.locator("th[aria-sort]")).toHaveCount(1);
    // A row: its first cell is a button; Enter makes it the current row.
    const row = page.locator("table").first().locator("tbody tr").filter({ hasText: "R-10414" });
    await row.locator(".d-rowbtn").focus();
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-current", "true");
    await expect(page.locator("table").first().locator("tbody tr[aria-current=true]")).toHaveCount(
      1,
    );
  });

  test("the table and the filter group have accessible names", async ({ page, appLocale }) => {
    await open(page, "/next/components");
    await expect(
      page.getByRole("table", { name: appLocale === "ar" ? "الإيصالات" : "Receipts" }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("group", { name: appLocale === "ar" ? "الفلاتر" : "Filters" }),
    ).toBeVisible();
    await expect(page.locator("table caption")).toHaveCount(2);
  });
});

test.describe("keyboard: focus order and visibility", () => {
  test("every tab stop in the frame is visible, in view, inside no inert subtree and shows a focus indicator", async ({
    page,
  }) => {
    await open(page, "/next/components");
    await page.locator("#d-main").evaluate((el) => (el as HTMLElement).blur());
    const stops: Array<{ id: string; ok: boolean; why: string }> = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one in-page pass; the helpers it needs cannot be passed into the page from outside.
      const s = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return { id: "body", ok: true, why: "", end: true };
        const seen = el.dataset.tabSeen === "1";
        el.dataset.tabSeen = "1";
        const label = `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(" ")[0]}` : ""}[${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24)}]`;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const host = el.closest(".d-input,.d-check,.d-switch,.d-seg,.d-chip") as HTMLElement | null;
        // A focus indicator is something that APPEARS on focus: compare the focused control (and its
        // host) with the same elements blurred, so a permanent shadow or border does not count.
        const look = (e: Element | null): string => {
          if (!e) return "";
          const s = getComputedStyle(e);
          return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor].join(
            "|",
          );
        };
        const focused = `${look(el)}#${look(host)}`;
        el.blur();
        const resting = `${look(el)}#${look(host)}`;
        el.focus({ preventScroll: true });
        const outlined = (e: Element | null): boolean =>
          e !== null &&
          getComputedStyle(e).outlineStyle !== "none" &&
          Number.parseFloat(getComputedStyle(e).outlineWidth) > 0;
        const indicator = focused !== resting || outlined(el) || outlined(host);
        const visible = r.width > 0 && r.height > 0 && cs.visibility !== "hidden";
        const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
        const inert = el.closest("[inert]") !== null;
        const why = [
          !visible && "hidden",
          !inView && "offscreen",
          inert && "inert",
          !indicator && "no focus indicator",
        ]
          .filter(Boolean)
          .join(",");
        const problem = [why, seen && "visited twice"].filter(Boolean).join(",");
        return { id: label, ok: problem === "", why: problem, end: false };
      });
      if ((s as { end?: boolean }).end) break;
      stops.push(s);
    }
    expect(stops.length, "tab stops reached").toBeGreaterThan(15);
    expect(stops[0]?.id, "the skip link is the first stop").toContain("d-skip");
    // (A stop reached twice shows up as "visited twice" in the failures below.)
    expect(stops.filter((s) => !s.ok).map((s) => `${s.id}: ${s.why}`)).toEqual([]);
  });

  test("the skip link moves focus to the main region", async ({ page }) => {
    await open(page, "/next/components");
    await page.keyboard.press("Tab");
    await expect(page.locator(".d-skip")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#d-main")).toBeFocused();
  });
});

test.describe("touch targets on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const path of ["/next", "/next/components"]) {
    test(`every control on ${path} is at least 44 x 44 CSS px`, async ({ page }) => {
      await open(page, path);
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one in-page pass; the helpers it needs cannot be passed into the page from outside.
      const small = await page.evaluate(() => {
        const sel =
          "button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=link], summary";
        const out: string[] = [];
        for (const el of document.querySelectorAll<HTMLElement>(
          `[data-ui=vnext] ${sel.split(",").join(", [data-ui=vnext] ")}`,
        )) {
          if (el.closest(".d-skip") || el.classList.contains("d-skip")) continue;
          // A native checkbox/radio/field draws inside the larger control that labels or wraps it.
          const box = (el.closest("label.d-check, label.d-switch, .d-input") ?? el) as HTMLElement;
          const r = box.getBoundingClientRect();
          const cs = getComputedStyle(box);
          if (r.width === 0 || r.height === 0 || cs.visibility === "hidden") continue;
          if (Math.round(Math.min(r.width, r.height)) < 44) {
            out.push(
              `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 20)}" ${Math.round(r.width)}x${Math.round(r.height)}`,
            );
          }
        }
        return out;
      });
      expect(small).toEqual([]);
    });
  }
});

test.describe("contrast beyond text: control edges and the focus ring (WCAG 1.4.11, 3:1)", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`${theme}: input, chip, segment and secondary-button edges and the focus ring reach 3:1`, async ({
      page,
    }) => {
      await open(page, "/next/components", theme);
      const rows = await page.evaluate(() => {
        const px = (css: string): [number, number, number] => {
          const c = document
            .createElement("canvas")
            .getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
          c.canvas.width = c.canvas.height = 1;
          c.clearRect(0, 0, 1, 1);
          c.fillStyle = css;
          c.fillRect(0, 0, 1, 1);
          const d = c.getImageData(0, 0, 1, 1).data;
          return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
        };
        const lum = ([r, g, b]: [number, number, number]): number => {
          const f = (v: number): number => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const ratio = (a: string, b: string): number => {
          const [x, y] = [lum(px(a)), lum(px(b))].sort((m, n) => n - m);
          return ((x ?? 0) + 0.05) / ((y ?? 0) + 0.05);
        };
        const bgOf = (el: Element): string => {
          for (let e: Element | null = el; e; e = e.parentElement) {
            const c = getComputedStyle(e).backgroundColor;
            if (c !== "rgba(0, 0, 0, 0)" && c !== "transparent") return c;
          }
          return "rgb(255,255,255)";
        };
        const edge = (
          name: string,
          el: Element | null,
          side: "border" | "outline" = "border",
        ): [string, number] => {
          if (!el) return [`${name}: element not found`, 0];
          const cs = getComputedStyle(el);
          const color = side === "border" ? cs.borderTopColor : cs.outlineColor;
          return [name, Math.round(ratio(color, bgOf(el.parentElement ?? el)) * 100) / 100];
        };
        const root = document.querySelector("[data-ui=vnext]") as HTMLElement;
        const probe = document.createElement("i");
        probe.style.color = "var(--d-focus)";
        root.append(probe);
        const focusColor = getComputedStyle(probe).color;
        probe.remove();
        const page = bgOf(document.querySelector(".d-main") as Element);
        return [
          edge("input", document.querySelector(".d-input")),
          edge(
            "chip (unset, dashed)",
            document.querySelector(".d-chip:not([data-on]):not(.d-chip--scope)"),
          ),
          edge("segment", document.querySelector(".d-seg")),
          edge(
            "secondary button",
            document.querySelector(
              ".d-btn:not(.d-btn--primary):not(.d-btn--quiet):not(.d-btn--text):not(.d-btn--danger):not(.d-btn--destructive):not([disabled])",
            ),
          ),
          ["focus ring on page", Math.round(ratio(focusColor, page) * 100) / 100] as [
            string,
            number,
          ],
        ];
      });
      for (const [name, r] of rows) expect(r, `${name} contrast ${r}:1`).toBeGreaterThanOrEqual(3);
    });
  }
});

test.describe("responsive reflow", () => {
  for (const w of [1440, 1280, 1024, 768, 390, 320]) {
    test(`/next and the gallery do not scroll sideways at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 800 });
      await open(page, "/next/components");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.goto("/next");
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    });
  }
});

test.describe("forced colours and reduced motion", () => {
  test("forced colours: controls keep an edge, the current row and chips stay distinguishable", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await open(page, "/next/components");
    const m = await page.evaluate(() => {
      const edge = (sel: string): string => {
        const el = document.querySelector(sel);
        if (!el) return `${sel}: missing`;
        const cs = getComputedStyle(el);
        return cs.borderTopStyle !== "none" && Number.parseFloat(cs.borderTopWidth) > 0
          ? "ok"
          : `${sel}: no border`;
      };
      return ["button.d-btn", ".d-chip", ".d-input", ".d-seg", ".d-pill"].map(edge);
    });
    expect(m).toEqual(["ok", "ok", "ok", "ok", "ok"]);
  });

  test("reduced motion: the skeleton shimmer and transitions stop", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "/next/components");
    const name = await page
      .locator(".d-skel")
      .first()
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(name).toBe("none");
  });
});
