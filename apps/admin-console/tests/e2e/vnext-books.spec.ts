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
 * RT-1786 (Books W1): the repair request, and closing a refused sale without recording, in the
 * shell: one keyed request per confirm, Escape and Back, axe and 44px for the dialog and the Sheet.
 */
const SHOTS = process.env.BOOKS_SHOTS_DIR;
const QREF = "0190f000-0000-7000-8000-0000000009a1";
const INSTANCE = "0190f000-0000-7000-8000-0000000000e1";
const RUN = "0190f000-0000-7000-8000-0000000000d1";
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

const stockResult = (n: number, over: Record<string, unknown>) => ({
  id: `0190f000-0000-7000-8000-00000000f10${n}`,
  runId: RUN,
  mismatchClass: "quantity_divergence",
  resultState: "open",
  retailQuantity: "10.000000",
  erpnextQuantity: "12.000000",
  differenceQuantity: "2.000000",
  product: { id: `p${n}`, name: `Extra virgin olive oil, one litre bottle ${n}` },
  detail: {},
  ...over,
});
const stockResults = [
  stockResult(1, {
    detail: { reasons: ["erp_book_differs"], expected_erp_book: "10.000000" },
  }),
  stockResult(2, {
    differenceQuantity: "-4.000000",
    erpnextQuantity: "6.000000",
    detail: { reasons: ["not_settled_since_switch"], switch_difference: "-4.000000" },
  }),
  stockResult(3, {
    mismatchClass: "expected_pending_erp",
    erpnextQuantity: "10.000000",
    differenceQuantity: "0.000000",
    detail: { reasons: ["pending_covered_by_count"] },
  }),
];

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
            runId: RUN,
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
  await page.route(new RegExp(`/api/v1/catalog/erpnext-reconciliation/runs/${RUN}$`), (r) =>
    r.fulfill(
      json({
        id: RUN,
        storeId: STORE,
        kind: "stock",
        trigger: "scheduled",
        status: "completed",
        startedAt: "2026-12-10T02:00:00Z",
        finishedAt: "2026-12-10T02:03:00Z",
      }),
    ),
  );
  await page.route(new RegExp(`/api/v1/catalog/erpnext-reconciliation/runs/${RUN}/results`), (r) =>
    r.fulfill(json({ items: stockResults, nextCursor: null })),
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
    // RT-1810/RT-1812: the tile says its own count and window, never the server's English detail.
    await expect(page.getByText(c.tilePosting(3))).toBeVisible();
    await expect(page.getByText("3 rejected postings")).toHaveCount(0);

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

test.describe("VNext Books: stock reconciliation results (RTV-41)", () => {
  test("opens from the run, GET only, in words, with where to act", async ({ page, appLocale }) => {
    const c = booksCopyFor(appLocale);
    const calls = await mockBooks(page);
    await page.goto("/next/books/sync");
    await page.locator(`a[href="/next/books/sync/${RUN}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/next/books/sync/${RUN}`));
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.locator("tbody tr")).toHaveCount(3);
    await expect(page.locator(`tbody a[href="/next/stock/counts/${STORE}"]`)).toHaveCount(1);
    await expect(page.locator('tbody a[href="/next/books/repair"]')).toHaveCount(1);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("axe, light and dark; no sideways scroll; 44px targets at 390", async ({
    page,
    appLocale,
  }) => {
    await mockBooks(page);
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const [w, h] of [
        [1440, 900],
        [1024, 768],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(`/next/books/sync/${RUN}`);
        await expect(page.locator("tbody tr")).toHaveCount(3);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `results at ${w}px`).toBeLessThanOrEqual(0);
        await expectNoAxeViolations(page, `books results ${theme} ${w} ${appLocale}`);
        if (SHOTS)
          await page.screenshot({
            path: `${SHOTS}/books-stock-results-${w}-${theme}-${appLocale}.png`,
            fullPage: true,
          });
      }
    }
    // The buttons and the filter; links inside a sentence follow the text's own line height.
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#d-main button, #d-main select, .d-books-aside")]
        .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
        .filter((el) => el.getBoundingClientRect().height < 44)
        .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
    );
    expect(small).toEqual([]);
  });
});

test.describe("VNext Books: writes (W1)", () => {
  test("request a sync repair: Escape cancels the dialog only; the answer offers only Close", async ({
    page,
    appLocale,
    t,
  }) => {
    const c = booksCopyFor(appLocale);
    await mockBooks(page);
    const sent: { key: string | null }[] = [];
    await page.route(new RegExp(`/api/v1/catalog/sale-sync-ops/sales/${SALE}/repair$`), (r) => {
      sent.push({ key: r.request().headers()["idempotency-key"] ?? null });
      return r.fulfill(json(syncStatus({ storeId: STORE, syncStatus: "failed-retryable" })));
    });
    await page.goto(`/next/books/repair?sel=${SALE}`);
    const insp = page.locator(".d-books-insp");
    await insp.getByRole("button", { name: t("saleSync.repair.action") }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("POS-CAI-0042");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(insp).toBeVisible();
    expect(sent).toEqual([]);

    await insp.getByRole("button", { name: t("saleSync.repair.action") }).click();
    await dialog.getByRole("button", { name: t("saleSync.repair.confirm") }).click();
    await expect(dialog.getByRole("status")).toBeVisible();
    await expect(dialog.getByRole("button")).toHaveText([c.close]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).toBeTruthy();
    await dialog.getByRole("button", { name: c.close }).click();
    await expect(dialog).toHaveCount(0);
    await expect(insp.getByRole("status")).toBeVisible();
  });

  test("close without recording: Back closes the Sheet; the reason is sent once with a key", async ({
    page,
    appLocale,
    t,
  }) => {
    const c = booksCopyFor(appLocale);
    await mockBooks(page);
    const sent: { body: unknown; key: string | null }[] = [];
    await page.route(
      new RegExp(`/api/v1/catalog/sale-sync-ops/quarantined-sales/${QREF}/write-off$`),
      (r) => {
        sent.push({
          body: r.request().postDataJSON(),
          key: r.request().headers()["idempotency-key"] ?? null,
        });
        return r.fulfill(
          json({
            ...refused,
            state: "written-off",
            writeOff: { at: "2026-12-11T09:00:00Z", note: "Test sale at opening" },
          }),
        );
      },
    );
    await page.goto(`/next/books/refused?sel=${QREF}`);
    const insp = page.locator(".d-books-insp");
    await insp.getByRole("button", { name: t("saleQuarantine.writeOff.action") }).click();
    await expect(page).toHaveURL(/panel=write-off/);
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText(c.writeOffBody);
    await page.goBack();
    await expect(page).not.toHaveURL(/panel=/);
    await expect(sheet).toHaveCount(0);
    await expect(insp).toBeVisible();

    await insp.getByRole("button", { name: t("saleQuarantine.writeOff.action") }).click();
    await sheet.getByRole("textbox").fill("Test sale at opening");
    await sheet.getByRole("button", { name: t("saleQuarantine.writeOff.commit") }).click();
    await expect(sheet.getByRole("status")).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ note: "Test sale at opening" });
    expect(sent[0]?.key).toBeTruthy();
    await expect(
      sheet.getByRole("button", { name: t("saleQuarantine.writeOff.commit") }),
    ).toHaveCount(0);
    await sheet.locator(".d-insp__f").getByRole("button", { name: c.close }).click();
    await expect(page).not.toHaveURL(/panel=/);
    await expect(insp.getByRole("button", { name: t("saleQuarantine.repair.action") })).toHaveCount(
      0,
    );
  });

  test("the dialog and the Sheet: axe in light and dark, 44px targets at 390", async ({
    page,
    appLocale,
    t,
  }) => {
    await mockBooks(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const small = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[aria-modal=true] button, [aria-modal=true] textarea",
          ),
        ]
          .filter((el) => el.offsetParent !== null)
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
      );
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((th) => {
        window.localStorage.setItem("rt.theme.v1:last", th);
        window.localStorage.setItem("rt.theme.v1:user:u1", th);
      }, theme);
      await page.goto(`/next/books/repair?sel=${SALE}`);
      await page.getByRole("button", { name: t("saleSync.repair.action") }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      expect(await small(), "repair dialog").toEqual([]);
      if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/w1-repair-dialog-390-${theme}-${appLocale}.png` });
      await expectNoAxeViolations(page, `books repair dialog ${theme} ${appLocale}`);

      await page.goto(`/next/books/refused?sel=${QREF}`);
      await page.getByRole("button", { name: t("saleQuarantine.repair.action") }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      expect(await small(), "record dialog").toEqual([]);
      if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/w1-record-dialog-390-${theme}-${appLocale}.png` });
      await expectNoAxeViolations(page, `books record dialog ${theme} ${appLocale}`);

      await page.goto(`/next/books/refused?sel=${QREF}&panel=write-off`);
      await expect(page.getByRole("dialog")).toBeVisible();
      expect(await small(), "write-off sheet").toEqual([]);
      if (SHOTS)
        await page.screenshot({
          path: `${SHOTS}/w1-write-off-sheet-390-${theme}-${appLocale}.png`,
        });
      await expectNoAxeViolations(page, `books write-off sheet ${theme} ${appLocale}`);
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
