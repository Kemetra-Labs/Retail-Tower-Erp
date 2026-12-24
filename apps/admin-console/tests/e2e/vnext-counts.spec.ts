import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1753 (W1): Stock > Counts capture in the real built shell (owner preview), against a stateful
 * mocked Backend-Core: a store's sessions, open a session (picker, keyed POST), blind capture, the
 * cut and submit (each confirmed first, keyed) and cancel (a reason). RT-1754 (W2): the variance
 * review of a submitted count, approve (acknowledged, confirmed, keyed) and recount (a reason). No sideways scroll and 44px
 * targets at 390; axe in light and dark. When `COUNTS_SHOTS_DIR` is set it writes the review
 * screenshots too. Store-manager evidence is in tests/unit/vnext-counts.test.tsx (owner-only preview).
 */
const SHOTS = process.env.COUNTS_SHOTS_DIR;
const INV = "/api/inventory/v1";
const SESSION = "0190f000-0000-7000-8000-0000000008b1";
const NEW_SESSION = "0190f000-0000-7000-8000-0000000008b2";
const COUNTING = "0190f000-0000-7000-8000-0000000007c1";
const SUBMITTED = "0190f000-0000-7000-8000-0000000008b3";
const P1 = "0190f000-0000-7000-8000-0000000009b1";
const P2 = "0190f000-0000-7000-8000-0000000009b2";
const LOC = "0190f000-0000-7000-8000-0000000007b1";
const ME = "u1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: ME,
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Northstar Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};
type Session = Record<string, unknown> & { id: string; state: string };
type Call = { method: string; url: string; body: string | null; key: string | null };

function session(id: string, over: Record<string, unknown> = {}): Session {
  return {
    id,
    storeId: STORE,
    state: "open",
    scope: { kind: "products", productIds: [P1, P2] },
    note: null,
    cut: null,
    openedBy: ME,
    openedAt: "2026-12-09T08:00:00Z",
    counterIds: [],
    submittedBy: null,
    submittedAt: null,
    approval: null,
    cancellation: null,
    lateEventFindingCount: 0,
    updatedAt: "2026-12-09T08:00:00Z",
    ...over,
  };
}

const LINES = [
  {
    productId: P1,
    lineVersion: "v1",
    stockingUnit: "kg",
    expectedQuantity: "10",
    countedQuantity: "7",
    varianceQuantity: "-3",
    flags: ["divergence"],
    acknowledgementRequired: true,
    acknowledgement: null,
    refusal: null,
    erpChange: { quantity: "-5", reasons: ["variance", "hand_movements"] },
    observations: [
      { locationId: LOC, inventoryStatus: "sellable", countedQuantity: "7", stockingUnit: "kg" },
    ],
  },
  {
    productId: P2,
    lineVersion: "v1",
    stockingUnit: "kg",
    expectedQuantity: "5",
    countedQuantity: "5",
    varianceQuantity: "0",
    flags: [],
    acknowledgementRequired: false,
    acknowledgement: null,
    refusal: { code: "count_line_movement_unclear", message: "server words" },
    erpChange: null,
    observations: [
      { locationId: LOC, inventoryStatus: "sellable", countedQuantity: "5", stockingUnit: "kg" },
    ],
  },
];

/** Writes move the session as the server would, so the next read shows the new state. */
async function mockCounts(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  const rows = new Map<string, Session>([
    [SESSION, session(SESSION)],
    [
      COUNTING,
      session(COUNTING, {
        state: "cut_taken",
        cut: { watermark: "wm-0", cutAt: "2026-12-09T08:30:00Z", takenBy: ME },
      }),
    ],
    [
      SUBMITTED,
      session(SUBMITTED, {
        state: "submitted",
        openedBy: "u9",
        submittedBy: "u9",
        submittedAt: "2026-12-09T10:00:00Z",
        cut: { watermark: "wm-1", cutAt: "2026-12-09T09:00:00Z", takenBy: "u9" },
      }),
    ],
  ]);
  page.on("request", (r) => {
    if (r.url().includes("/count-sessions") && r.method() !== "GET") {
      calls.push({
        method: r.method(),
        url: r.url(),
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route(`**${INV}/**`, (r) =>
    r.fulfill(json({ error: { code: "not_found", message: "Not found." } }, 404)),
  );
  await page.route(`**${INV}/stores/${STORE}/locations**`, (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: LOC,
            storeId: STORE,
            code: "MAIN",
            name: "Main shelf",
            kind: "primary",
            isActive: true,
          },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(
      json({
        items: [
          { productId: P1, name: "Olive oil 1L", primarySku: "OIL-1", trackingMode: "none" },
          { productId: P2, name: "Basmati rice 5kg", primarySku: "RICE-5", trackingMode: "none" },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/products\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop();
    const name = id === P1 ? "Olive oil 1L" : "Basmati rice 5kg";
    return r.fulfill(json({ summary: { productId: id, name } }));
  });
  await page.route(`**${INV}/stores/${STORE}/count-sessions**`, (r) => {
    if (r.request().method() === "POST") {
      const made = session(NEW_SESSION, { scope: { kind: "products", productIds: [P1] } });
      rows.set(NEW_SESSION, made);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(json({ items: [...rows.values()], nextCursor: null }));
  });
  await page.route(new RegExp(`${INV}/stores/${STORE}/count-sessions/[^/?]+(/[a-z-]+)?$`), (r) => {
    const parts = new URL(r.request().url()).pathname.split("/");
    const tail = parts.pop() ?? "";
    const id = rows.has(tail) ? tail : (parts.pop() ?? "");
    const row = rows.get(id);
    if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
    if (tail === "variance-lines") return r.fulfill(json({ items: LINES, nextCursor: null }));
    if (r.request().method() === "GET") return r.fulfill(json(row));
    if (tail === "observations") {
      const body = JSON.parse(r.request().postData() ?? "{}");
      return r.fulfill(json({ observations: body.observations ?? [] }));
    }
    const next: Record<string, Partial<Session>> = {
      cut: {
        state: "cut_taken",
        cut: { watermark: "wm-1", cutAt: "2026-12-09T09:00:00Z", takenBy: ME },
      },
      submit: { state: "submitted", submittedBy: ME, submittedAt: "2026-12-09T10:00:00Z" },
      approve: {
        state: "approved",
        approval: {
          approvedBy: ME,
          approvedAt: "2026-12-09T11:00:00Z",
          policy: "strict_separation",
          selfApproved: false,
        },
      },
      recount: { state: "cut_taken" },
      cancel: {
        state: "cancelled",
        cancellation: {
          cancelledBy: ME,
          cancelledAt: "2026-12-09T10:00:00Z",
          reason: "wrong shelf",
        },
      },
    };
    const done = { ...row, ...(next[tail] ?? {}) } as Session;
    rows.set(id, done);
    return r.fulfill(json(done));
  });
  return calls;
}

const STORE_PATH = `/next/stock/counts/${STORE}`;
const SESSION_PATH = `${STORE_PATH}/${SESSION}`;
const COUNTING_PATH = `${STORE_PATH}/${COUNTING}`;
const REVIEW_PATH = `${STORE_PATH}/${SUBMITTED}`;

test.describe("VNext Stock: count capture (owner)", () => {
  test("open a session from the picker with one keyed POST, then land on it", async ({ page }) => {
    const calls = await mockCounts(page);
    await page.goto(STORE_PATH);
    await expect(page.getByRole("table")).toBeVisible();
    await page.locator("#d-count-open").click();
    await expect(page).toHaveURL(/panel=count-new/);
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Olive oil 1L").check();
    await sheet.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${STORE_PATH}/${NEW_SESSION}$`));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      scope: { kind: "products", productIds: [P1] },
    });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
    // The sheet's entry became the session: Back returns to the list, not the sheet.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${STORE_PATH}$`));
  });

  test("the cut, then capture and the submit, each confirmed and keyed", async ({ page }) => {
    const calls = await mockCounts(page);
    await page.goto(SESSION_PATH);
    // Counting starts after the cut (RTV-37).
    const capture = page.locator("form.d-count-form");
    await expect(page.locator(".d-count-step .d-btn--primary")).toBeVisible();
    await expect(capture).toHaveCount(0);
    await page.locator(".d-count-step .d-btn--primary").click();
    await page.getByRole("alertdialog").locator(".d-btn--primary").click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(
      capture.locator("select").nth(1).locator("option", { hasText: "Main shelf" }),
    ).toBeAttached();
    await capture.locator("select").nth(0).selectOption(P1);
    await capture.locator("select").nth(1).selectOption(LOC);
    await capture.locator("input").nth(0).fill("7");
    await capture.locator("input").nth(1).fill("kg");
    await capture.locator("button[type=submit]").click();
    await expect(page.getByTestId("count-recorded").getByRole("listitem")).toHaveCount(1);
    await expect(page.locator(".d-count-step .d-btn--primary")).toBeVisible();
    await page.locator(".d-count-step .d-btn--primary").click();
    await page.getByRole("alertdialog").locator(".d-btn--primary").click();
    // Submitted: the variance review takes over on this page (RT-1754).
    await expect(page.locator("#d-count-variance-h")).toBeVisible();
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["cut", "observations", "submit"]);
    expect(new Set(calls.map((c) => c.key)).size).toBe(3);
  });

  test("cancel asks for a reason first and Back closes the sheet", async ({ page }) => {
    const calls = await mockCounts(page);
    await page.goto(SESSION_PATH);
    await page.locator("#d-count-cancel").click();
    await expect(page).toHaveURL(/panel=count-cancel/);
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.locator("#d-count-cancel").click();
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    expect(calls).toHaveLength(0);
    await page.getByRole("dialog").locator("textarea").fill("wrong shelf");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ reason: "wrong shelf" });
  });

  test("review: acknowledge the flagged line, then approve once, confirmed and keyed", async ({
    page,
  }) => {
    const calls = await mockCounts(page);
    await page.goto(REVIEW_PATH);
    await expect(page.getByTestId("count-line")).toHaveCount(2);
    const approve = page.locator(".d-count-reviewact .d-btn--primary");
    await expect(approve).toBeDisabled();
    await page.getByTestId("count-line").first().locator(".d-count-lineact input").first().check();
    await expect(approve).toBeEnabled();
    await approve.click();
    await page.getByRole("alertdialog").locator(".d-btn--primary").click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.locator(".d-count-reviewact")).toHaveCount(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.endsWith("/approve")).toBe(true);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      acknowledgements: [{ productId: P1, lineVersion: "v1" }],
    });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("review: recount the chosen product with a reason, in its own sheet", async ({ page }) => {
    const calls = await mockCounts(page);
    await page.goto(REVIEW_PATH);
    await page.getByTestId("count-line").nth(1).locator(".d-count-lineact input").last().check();
    await page.locator("#d-count-recount").click();
    await expect(page).toHaveURL(/panel=count-recount/);
    await page.getByRole("dialog").locator("textarea").fill("shelf was blocked");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.endsWith("/recount")).toBe(true);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      productIds: [P2],
      reason: "shelf was blocked",
    });
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockCounts(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [
        STORE_PATH,
        `${STORE_PATH}?panel=count-new`,
        SESSION_PATH,
        COUNTING_PATH,
        `${SESSION_PATH}?panel=count-cancel`,
        REVIEW_PATH,
      ]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          const small = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                "main a, main button, main select, main input, [data-ui=vnext] .d-prod-drawer button",
              ),
            ]
              .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
              // A checkbox's tap target is its whole .d-check label, not the 24px box.
              .map((el) => el.closest<HTMLElement>("label.d-check") ?? el)
              .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
              .filter((x) => x.h > 0 && x.h < 44),
          );
          expect(small, `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockCounts(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [
        STORE_PATH,
        `${STORE_PATH}?panel=count-new`,
        SESSION_PATH,
        COUNTING_PATH,
        `${SESSION_PATH}?panel=count-cancel`,
        REVIEW_PATH,
      ]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `counts ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: counts at 1440, 1024 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "COUNTS_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockCounts(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(STORE_PATH);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["store", STORE_PATH],
        ["open", `${STORE_PATH}?panel=count-new`],
        ["session", SESSION_PATH],
        ["counting", COUNTING_PATH],
        ["cancel", `${SESSION_PATH}?panel=count-cancel`],
        ["review", REVIEW_PATH],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/counts-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
