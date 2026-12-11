import { productsCopyFor } from "../../src/next/products/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1742 (S4): the Unmatched barcodes view of the VNext Products workspace in the real built shell
 * (owner preview), against a mocked Backend-Core: list, inspect, link, dismiss, bulk dismiss, reopen
 * and the Today retarget; no sideways scroll and 44px targets at 390; axe in light and dark. When
 * `PRODUCTS_SHOTS_DIR` is set it also writes the review screenshot matrix. Store manager and
 * limited-membership evidence is in tests/unit/vnext-unmatched-page.test.tsx: the preview itself is
 * owner-only.
 */
const SHOTS = process.env.PRODUCTS_SHOTS_DIR;
const U1 = "0190f000-0000-7000-8000-0000000000e1";
const U2 = "0190f000-0000-7000-8000-0000000000e2";
const U3 = "0190f000-0000-7000-8000-0000000000e3";
const UD = "0190f000-0000-7000-8000-0000000000e4";
const P1 = "0190f000-0000-7000-8000-0000000000a1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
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
type Entry = { id: string; identifier_value: string; resolution_status: string } & Record<
  string,
  unknown
>;
const entry = (id: string, value: string, over: Record<string, unknown> = {}): Entry => ({
  id,
  tenant_id: "t1",
  store_id: STORE,
  identifier_type: "barcode",
  identifier_value: value,
  source_system: "pos-cashier-01",
  encountered_at: "2026-12-08T10:00:00Z",
  resolution_status: "pending",
  resolution_action: null,
  resolved_at: null,
  resolved_by: null,
  ...over,
});

type Call = { method: string; url: string; body: string | null; key: string | null };

/** A stateful queue: writes change what the next read returns, as the server would. */
async function mockQueue(page: Page, firstValue = "6221000000017") {
  const calls: Call[] = [];
  const rows = new Map<string, Entry>([
    [U1, entry(U1, firstValue)],
    [U2, entry(U2, "0000412", { source_system: null })],
    [U3, entry(U3, "PLU-0042", { identifier_type: "plu" })],
    [
      UD,
      entry(UD, "6221000000994", {
        resolution_status: "dismissed",
        resolution_action: "dismissed",
        resolved_at: "2026-12-08T12:00:00Z",
      }),
    ],
  ]);
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/catalog/unknown-items")) {
      calls.push({
        method: r.method(),
        url: r.url(),
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/catalog/unknown-items?**", (r) => {
    const status = new URL(r.request().url()).searchParams.get("status") ?? "pending";
    const items = [...rows.values()].filter((x) => x.resolution_status === status);
    return r.fulfill(json({ items, next_cursor: null }));
  });
  await page.route(/\/api\/v1\/catalog\/unknown-items\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop() ?? "";
    const row = rows.get(id);
    return r.fulfill(row ? json(row) : json({ error: { code: "not_found" } }, 404));
  });
  await page.route(/\/unknown-items\/[^/]+\/(link|dismiss|reopen)$/, (r) => {
    const parts = r.request().url().split("/");
    const op = parts.pop();
    const id = parts.pop() ?? "";
    const row = rows.get(id);
    if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
    if (op === "reopen") {
      const fresh = entry("0190f000-0000-7000-8000-0000000000e9", row.identifier_value);
      rows.set(fresh.id, fresh);
      return r.fulfill(json(fresh, 201));
    }
    const done = {
      ...row,
      resolution_status: op === "link" ? "resolved" : "dismissed",
      resolution_action: op === "link" ? "linked" : "dismissed",
      resolved_at: "2026-12-09T10:00:00Z",
    };
    rows.set(id, done);
    return r.fulfill(json(done));
  });
  await page.route("**/api/v1/catalog/unknown-items/bulk-dismiss", (r) => {
    const ids = (JSON.parse(r.request().postData() ?? "{}") as { ids: string[] }).ids;
    const outcomes = ids.map((id) => {
      const row = rows.get(id);
      if (row)
        rows.set(id, { ...row, resolution_status: "dismissed", resolution_action: "dismissed" });
      return { id, outcome: row ? "dismissed" : "not_found" };
    });
    return r.fulfill(json({ outcomes }));
  });
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            productId: P1,
            name: "Olive oil 1L",
            status: "active",
            categoryId: null,
            categoryName: null,
            brandId: null,
            brandName: null,
            primarySku: "OIL-1L",
            primaryBarcode: null,
            defaultPrice: { amount: "120.50", currencyCode: "EGP" },
            taxCategory: "standard",
            trackingMode: "none",
            updatedAt: "2026-12-06T10:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  return calls;
}

const writes = (calls: Call[]) => calls.filter((x) => x.method !== "GET");
const PATH = "/next/products/unmatched";

test.describe("VNext Products: unmatched barcodes (owner)", () => {
  test("list, inspect and link on the existing commands; one POST", async ({ page, appLocale }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockQueue(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(PATH);
    await expect(page.getByRole("link", { name: c.tUnmatched })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByRole("link", { name: "6221000000017" })).toBeVisible();
    const list = calls.find((x) => x.method === "GET" && x.url.includes("unknown-items?"));
    const q = new URL(list?.url ?? "").searchParams;
    expect([q.get("status"), q.get("sort"), q.get("limit"), q.has("store_id")]).toEqual([
      "pending",
      "age_desc",
      "200",
      false,
    ]);
    await page.getByRole("link", { name: "6221000000017" }).click();
    const insp = page.getByRole("complementary");
    await expect(insp.getByText("pos-cashier-01")).toBeVisible();
    // The head holds Close; the first action is Link to a product.
    await insp.getByRole("button").nth(1).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: /Olive oil 1L/ }).click();
    await sheet.locator(".d-prod-drawer__f button").first().click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes(calls)).toHaveLength(1);
    expect(writes(calls)[0]?.url).toMatch(new RegExp(`/unknown-items/${U1}/link$`));
    expect(JSON.parse(writes(calls)[0]?.body ?? "{}")).toEqual({ product_id: P1 });
    // The linked entry leaves the pending list.
    await expect(page.getByRole("link", { name: "6221000000017" })).toHaveCount(0);
  });

  test("dismiss one, bulk dismiss the rest, reopen a dismissed one (keyed)", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockQueue(page);
    await page.goto(`${PATH}?sel=${U1}`);
    await page.getByRole("complementary").getByRole("button", { name: c.uDismissOne }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm.getByText(c.uConsequence)).toBeVisible();
    await confirm.getByRole("button", { name: c.uDismissOne }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(writes(calls).map((x) => x.url.split("/").slice(-2).join("/"))).toEqual([
      `${U1}/dismiss`,
    ]);

    await page.getByRole("checkbox", { name: c.uSelectPage }).check();
    await expect(page.getByText(c.uSelected(2))).toBeVisible();
    // The bulk labels come from the shared i18n catalog, not ProductsCopy: select by role of button.
    await page.locator(".d-prod-bulk .d-btn--destructive").click();
    await page.getByRole("alertdialog").locator(".d-btn--destructive").click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    const bulk = writes(calls).find((x) => x.url.endsWith("/bulk-dismiss"));
    expect(JSON.parse(bulk?.body ?? "{}").ids).toEqual([U2, U3].sort());
    expect(bulk?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
    await expect(page.getByText(c.uEmptyTitle)).toBeVisible();
    // The per-id outcome outlives the bulk bar when the dismiss empties the queue.
    await expect(page.locator("output.d-linebanner")).toContainText(c.uOutcomes);

    await page.goto(`${PATH}?status=dismissed&sel=${UD}`);
    await page.getByRole("complementary").locator(".d-insp__f .d-btn--primary").click();
    await expect(page).toHaveURL(/sel=0190f000-0000-7000-8000-0000000000e9/);
    const reopen = writes(calls).find((x) => x.url.endsWith(`/${UD}/reopen`));
    expect(reopen?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("Today's unmatched barcodes row opens this view", async ({ page }) => {
    await mockQueue(page);
    await page.goto("/next?sel=unknown");
    const link = page.locator(`.d-insp__a a[href="${PATH}"]`);
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockQueue(page);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [PATH, `${PATH}?sel=${U1}`, `${PATH}?group=store`]) {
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
                "main a, main button, main label.d-prod-hit, [data-ui=vnext] .d-insp a, [data-ui=vnext] .d-insp button",
              ),
            ]
              .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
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
      await mockQueue(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [PATH, `${PATH}?sel=${U1}`, `${PATH}?status=dismissed&sel=${UD}`]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `unmatched ${path} ${theme} ${appLocale}`);
      }
      await page.goto(`${PATH}?sel=${U1}`);
      await page.getByRole("complementary").getByRole("button").nth(1).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expectNoAxeViolations(page, `unmatched link sheet ${theme} ${appLocale}`);
    });
  }
  // RT-1777: in Arabic the status pill sat half under the scroll edge at 1440.
  test("the status column stays inside the card at 1440 and 1280", async ({ page }) => {
    // The capture accepts identifiers up to 200 characters: the longest one must not widen the table.
    await mockQueue(page, "0123456789".repeat(20));
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${PATH}?group=store`);
      await page.waitForLoadState("networkidle");
      const clipped = await page.evaluate(() => {
        const wrap = document
          .querySelector<HTMLElement>("main .d-prod-unm")
          ?.closest(".d-tablewrap");
        if (!wrap) return ["no table"];
        const box = wrap.getBoundingClientRect();
        const pills = [...wrap.querySelectorAll<HTMLElement>("tbody td.d-prod-ustatus > *")];
        if (pills.length === 0) return ["no rows"];
        return pills
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.left < box.left - 0.5 || r.right > box.right + 0.5)
          .map(
            (r) =>
              `${Math.round(r.left)}..${Math.round(r.right)} outside ${Math.round(box.left)}..${Math.round(box.right)}`,
          );
      });
      expect(clipped, `status at ${w}px`).toEqual([]);
    }
  });
});

test("review screenshots: unmatched at 1440, 1280, 1024, 768 and 390", async ({
  page,
  appLocale,
}) => {
  test.skip(!SHOTS, "PRODUCTS_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockQueue(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(PATH);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["list", `${PATH}?group=store`],
        ["inspector", `${PATH}?sel=${U1}`],
        ["dismissed", `${PATH}?status=dismissed&sel=${UD}`],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/unmatched-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
      await page.goto(`${PATH}?sel=${U1}`);
      await page.getByRole("complementary").getByRole("button").nth(1).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /Olive oil 1L/ })
        .waitFor();
      await page.screenshot({
        path: `${SHOTS}/unmatched-link-${w}-${theme}-${appLocale}.png`,
        fullPage: true,
      });
      await page.keyboard.press("Escape");
    }
  }
});
