import { booksCopyFor } from "../../src/next/books/copy";
import { SALE, repairItem, syncStatus, timeline } from "../unit/sale-sync-fixtures";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1785 (Books B1): the VNext Books workspace in the real shell (owner preview), against a mocked
 * Backend-Core. Sync, Repair and Refused on their own reads, GET only; the inspectors and the refused
 * record page; no sideways scroll at 1440/1024/390; axe in light and dark. When `BOOKS_SHOTS_DIR` is
 * set the review matrix (1440/1280/1024/768/390, light and dark) is written there (D8-A previews).
 */
const SHOTS = process.env.BOOKS_SHOTS_DIR;
const QREF = "0190f000-0000-7000-8000-0000000009a1";
const INSTANCE = "0190f000-0000-7000-8000-0000000000e1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = (role: string) => ({
  user: {
    id: "u1",
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: null,
  active_role_code: role,
  memberships: [
    { tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role, store_access_kind: "all" },
  ],
});
const refused = {
  quarantineRef: QREF,
  storeId: STORE,
  deviceId: "0190f000-0000-7000-8000-0000000000a1",
  sourceSystem: "pos",
  externalId: "POS-CAI-0042",
  reasonKind: "refused",
  tillHttpStatus: 422,
  tillErrorCode: "sale_tender_mismatch",
  state: "open",
  receivedAt: "2026-12-10T10:31:00Z",
  tillRecordedAt: "2026-12-10T10:25:00Z",
  previousTerminalId: null,
  repairCount: 1,
  lastRepair: { at: "2026-12-10T11:00:00Z", outcome: "refused", httpStatus: 422, errorCode: "x" },
  uploadConflictCount: 0,
  saleRef: null,
  summary: {
    occurredAt: "2026-12-10T10:24:00Z",
    posTotal: "1250.50",
    currencyCode: "EGP",
    lineCount: 3,
  },
  writeOff: null,
};

async function mockBooks(page: Page, role = "owner") {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx(role));
  await page.route(/\/api\/v1\/connector\/instances$/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: INSTANCE,
            tenant_id: "t1",
            display_name: "Northstar ERP",
            environment: "prod",
            status: "active",
            created_at: "2026-10-01T09:00:00Z",
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/v1\/connector\/health$/, (r) =>
    r.fulfill(
      json({ items: [{ connectorId: INSTANCE, liveness: "never_seen", lastSeenAt: null }] }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-sync-ops\/summary/, (r) =>
    r.fulfill(
      json({
        domains: [
          {
            domain: "posting",
            status: "attention",
            headlineCount: 3,
            detail: "3 rejected postings",
          },
          { domain: "reconciliation", status: "ok", headlineCount: 0, detail: null },
          { domain: "product_master", status: "attention", headlineCount: 1, detail: null },
          {
            domain: "connector_health",
            status: "not_available",
            headlineCount: null,
            detail: null,
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-sync-ops\/posting-backlog/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            postingStatusId: "0190f000-0000-7000-8000-0000000000c1",
            kind: "sale_post",
            sourceSystem: "pos",
            externalId: "SALE-0001",
            status: "permanently_rejected",
            rejectionClass: "validation",
            deadLetteredAt: "2026-12-10T09:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-sync-ops\/reconciliation-runs/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            runId: "0190f000-0000-7000-8000-0000000000d1",
            storeId: STORE,
            kind: "stock",
            trigger: "scheduled",
            status: "completed",
            startedAt: "2026-12-10T02:00:00Z",
            finishedAt: "2026-12-10T02:03:00Z",
            mismatchSummary: { negative_on_hand: 2 },
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/sale-sync-ops\/needs-repair/, (r) =>
    r.fulfill(json({ items: [repairItem({ storeId: STORE })], nextCursor: null })),
  );
  await page.route(new RegExp(`/api/v1/catalog/sale-sync-ops/sales/${SALE}/status$`), (r) =>
    r.fulfill(json(syncStatus({ storeId: STORE }))),
  );
  await page.route(new RegExp(`/api/v1/catalog/sale-sync-ops/sales/${SALE}/audit-timeline$`), (r) =>
    r.fulfill(json(timeline())),
  );
  await page.route(/\/api\/v1\/catalog\/sale-sync-ops\/quarantined-sales(\?.*)?$/, (r) =>
    r.fulfill(json({ items: [refused], nextCursor: null })),
  );
  await page.route(new RegExp(`/api/v1/catalog/sale-sync-ops/quarantined-sales/${QREF}$`), (r) =>
    r.fulfill(json(refused)),
  );
  return calls;
}

test.describe("VNext Books: owner", () => {
  test("Sync, Repair and Refused load on their own reads, GET only", async ({
    page,
    appLocale,
  }) => {
    const c = booksCopyFor(appLocale);
    const calls = await mockBooks(page);
    await page.goto("/next/books");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.getByText("Northstar ERP")).toBeVisible();
    await expect(page.getByText("3 rejected postings")).toBeVisible();

    const tabs = page.getByRole("navigation", { name: c.views });
    await tabs.getByRole("link", { name: c.tRepair, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/books\/repair/);
    // Open by keyboard: a sticky table header can sit over the first row after a scroll.
    await page.locator("a.d-books-reclink").first().focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/sel=/);
    await expect(page.locator(".d-books-insp")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".d-books-insp")).toHaveCount(0);
    // Focus returns to the row that opened the inspector.
    await expect(page.locator("a.d-books-reclink").first()).toBeFocused();

    await tabs.getByRole("link", { name: c.tRefused, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/books\/refused/);
    await page.locator("a.d-books-qlink").first().focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".d-books-insp")).toContainText("sale_tender_mismatch");
    await page.getByRole("link", { name: c.openPage }).click();
    await expect(page).toHaveURL(new RegExp(`/next/books/refused/${QREF}`));
    await expect(page.getByRole("heading", { level: 2, name: c.itemTitle })).toBeVisible();
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440, 1024 and 390", async ({ page }) => {
    await mockBooks(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of ["sync", `repair?sel=${SALE}`, "refused", `refused?sel=${QREF}`]) {
        await page.goto(`/next/books/${path}`);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
      }
    }
  });

  test("every control is a 44px touch target at 390", async ({ page }) => {
    await mockBooks(page);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["sync", `repair?sel=${SALE}`, `refused?sel=${QREF}`, `refused/${QREF}`]) {
      await page.goto(`/next/books/${path}`);
      await page.waitForLoadState("networkidle");
      const small = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("#d-main a, #d-main button, #d-main select")]
          .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
      );
      expect(small, path).toEqual([]);
    }
  });

  test("axe finds nothing, light and dark", async ({ page, appLocale }) => {
    await mockBooks(page);
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of ["sync", `repair?sel=${SALE}`, `refused?sel=${QREF}`]) {
        await page.goto(`/next/books/${path}`);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `books ${path} ${theme} ${appLocale}`);
      }
    }
  });
});

test("review screenshots: the views at 1440, 1280, 1024, 768 and 390, light and dark", async ({
  page,
  appLocale,
}) => {
  test.skip(!SHOTS, "BOOKS_SHOTS_DIR not set");
  test.setTimeout(240_000);
  await mockBooks(page);
  for (const theme of ["light", "dark"] as const) {
    await page.addInitScript((t) => {
      window.localStorage.setItem("rt.theme.v1:last", t);
      window.localStorage.setItem("rt.theme.v1:user:u1", t);
    }, theme);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["sync", "sync"],
        ["repair-open", `repair?sel=${SALE}`],
        ["refused-open", `refused?sel=${QREF}`],
      ] as const) {
        await page.goto(`/next/books/${path}`);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/books-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});

test.describe("VNext Books: preview gate", () => {
  test("a store manager never reaches the Books workspace", async ({ page, appLocale }) => {
    const c = booksCopyFor(appLocale);
    await mockBooks(page, "store_manager");
    await page.goto("/next/books");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toHaveCount(0);
  });
});
