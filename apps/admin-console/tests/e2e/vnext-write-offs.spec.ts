import { writeOffsCopyFor } from "../../src/next/stock/writeOffsCopy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RTV-30: Stock > Write-offs in the real built shell, against a stateful mocked Backend-Core: the
 * waiting list, one request, approve (one keyed POST for a double click), the record form, and the
 * one-person shop. No sideways scroll and 44px targets at 390; axe in light and dark. When
 * `WRITE_OFFS_SHOTS_DIR` is set it writes the review screenshots too.
 */
const SHOTS = process.env.WRITE_OFFS_SHOTS_DIR;
const INV = "/api/inventory/v1";
const R1 = "0190f000-0000-7000-8000-00000000e001";
const R_NEW = "0190f000-0000-7000-8000-00000000e0ff";
const R2 = "0190f000-0000-7000-8000-00000000e002";
const R_RETURN = "0190f000-0000-7000-8000-00000000e003";
const R_SHORT = "0190f000-0000-7000-8000-00000000e004";
const P1 = "0190f000-0000-7000-8000-0000000009b1";
const LOC = "0190f000-0000-7000-8000-0000000007d1";
const ME = "0190f000-0000-7000-8000-0000000000a1";
const SAMI = "0190f000-0000-7000-8000-0000000000a2";
const LIST = "/next/stock/writeoffs";
const DETAIL = `${LIST}/${STORE}/${R1}`;
const NEW = `${LIST}?panel=writeoff-new`;
const SCREENS = [
  { name: "list", path: LIST },
  { name: "request", path: DETAIL },
  { name: "record", path: NEW },
  { name: "return", path: `${LIST}/${STORE}/${R_RETURN}` },
  { name: "short-close", path: `${LIST}/${STORE}/${R_SHORT}` },
];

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

function writeOff(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    storeId: STORE,
    state: "pending",
    note: null,
    createdBy: SAMI,
    createdAt: "2026-12-20T10:00:00Z",
    expiresAt: "2027-01-19T10:00:00Z",
    approvalCause: "unknown_value",
    limit: { mode: "limit", limitAmount: "0.0000" },
    lines: [
      {
        lineNo: 1,
        kind: "event",
        tenantProductRef: P1,
        productName: "Olive oil 1L",
        stockLocationId: LOC,
        inventoryStatus: "sellable",
        trackingIdentityId: null,
        trackingCode: null,
        recordedBatchQuantity: null,
        quantity: "2.5000",
        stockingUnit: "kg",
        reason: "Broken bottles",
        occurredAt: "2026-12-20T09:00:00Z",
        unitPrice: null,
        currencyCode: null,
        lineValue: null,
        unknownValueCause: "unit",
      },
    ],
    totalValue: null,
    replacesRequestId: null,
    decidedBy: null,
    decidedAt: null,
    decisionReason: null,
    blocks: [],
    overlaps: [],
    confirmedOverlapIds: [],
    callerMayApprove: true,
    callerRefusal: null,
    callerMayReject: true,
    someoneElseCanApprove: true,
    kind: "write_off",
    supplierReturn: null,
    shortClose: null,
    ...over,
  };
}

/** RTV-46: a return to a supplier and a transfer closed short wait in the same list. */
const OTHER_KINDS = [
  writeOff(R_RETURN, {
    kind: "supplier_return",
    approvalCause: "always",
    lines: [{ ...writeOff(R1).lines[0], kind: "supplier_return", reason: "damaged" }],
    supplierReturn: {
      receiptId: "0190f000-0000-7000-8000-00000000c001",
      supplierId: "0190f000-0000-7000-8000-00000000c002",
      supplierName: "Nile Foods",
      invoiceId: "0190f000-0000-7000-8000-00000000c003",
      businessDate: "2026-12-19",
      reason: "damaged",
      goodsLeft: false,
      currencyCode: "EGP",
      totalCost: "1250.000000",
      returnId: null,
    },
  }),
  writeOff(R_SHORT, {
    kind: "transfer_short_close",
    callerMayApprove: false,
    callerRefusal: "dispatched_transfer",
    someoneElseCanApprove: false,
    lines: [{ ...writeOff(R1).lines[0], kind: "short_close", reason: "Fell off the van" }],
    shortClose: {
      transferId: "0190f000-0000-7000-8000-00000000a001",
      sourceStoreId: STORE,
      destinationStoreId: STORE,
      reason: "Fell off the van",
      dispatchedBy: ME,
      dispatchedAt: "2026-12-18T09:00:00Z",
      receivedBy: [SAMI],
    },
  }),
];

type Call = { path: string; body: string | null; key: string | null };

async function mockWriteOffs(page: Page, more: Record<string, unknown>[] = []): Promise<Call[]> {
  const calls: Call[] = [];
  const rows = new Map<string, Record<string, unknown>>(
    [writeOff(R1), ...more].map((row) => [String(row.id), row]),
  );
  page.on("request", (r) => {
    if (r.url().includes("/write-off-requests") && r.method() === "POST") {
      calls.push({
        path: new URL(r.url()).pathname,
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route(`**${INV}/**`, (r) =>
    r.fulfill(json({ error: { code: "not_found", message: "Not found." } }, 404)),
  );
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([store])));
  await page.route(/\/api\/v1\/console\/people(\?|$)/, (r) =>
    r.fulfill(json({ items: [{ user_id: SAMI, display_name: "Sami Adel" }] })),
  );
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(
      json({
        items: [{ productId: P1, name: "Olive oil 1L", primarySku: "OIL-1", trackingMode: "none" }],
        nextCursor: null,
      }),
    ),
  );
  await page.route(`**${INV}/on-hand/**`, (r) =>
    r.fulfill(
      json({
        storeId: STORE,
        productId: P1,
        quantity: "40.0000",
        stockingUnit: "kg",
        negativeBalance: false,
        sellableQuantity: "36.0000",
        statusQuantities: [{ inventoryStatus: "sellable", quantity: "36.0000" }],
      }),
    ),
  );
  await page.route(`**${INV}/stores/*/locations`, (r) =>
    r.fulfill(
      json({
        items: [
          { id: LOC, storeId: STORE, code: "MAIN", name: "Main", kind: "primary", isActive: true },
        ],
      }),
    ),
  );
  await page.route(new RegExp(`${INV}/write-off-requests(\\?.*)?$`), (r) => {
    const state = new URL(r.request().url()).searchParams.get("state") ?? "pending";
    const items = [...rows.values()].filter((row) => row.state === state);
    const waiting = [...rows.values()].filter((row) => row.state === "pending").length;
    return r.fulfill(
      json({
        items,
        nextCursor: null,
        waitingCount: waiting,
        blockedCount: 0,
        oldestWaitingAt: null,
        ownExpiredCount: 0,
      }),
    );
  });
  await page.route(new RegExp(`${INV}/stores/[^/]+/write-off-requests$`), (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const made = writeOff(R_NEW, {
      createdBy: ME,
      note: body.note ?? null,
      callerMayApprove: false,
      callerRefusal: "own_request",
      someoneElseCanApprove: false,
    });
    rows.set(R_NEW, made);
    return r.fulfill(json(made, 201));
  });
  await page.route(new RegExp(`${INV}/stores/[^/]+/write-off-requests/[^/?]+$`), (r) => {
    const row = rows.get(new URL(r.request().url()).pathname.split("/").pop() ?? "");
    return row ? r.fulfill(json(row)) : r.fulfill(json({ error: { code: "not_found" } }, 404));
  });
  await page.route(
    new RegExp(`${INV}/stores/[^/]+/write-off-requests/[^/]+/(approve|reject|cancel)$`),
    (r) => {
      const parts = new URL(r.request().url()).pathname.split("/");
      const action = parts.pop() ?? "";
      const id = parts.pop() ?? "";
      const row = rows.get(id);
      if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
      const state = { approve: "approved", reject: "rejected", cancel: "cancelled" }[action];
      const done = {
        ...row,
        state: state ?? row.state,
        decidedBy: ME,
        decidedAt: "2026-12-21T10:00:00Z",
        callerMayApprove: false,
        callerMayReject: false,
      };
      rows.set(id, done);
      return r.fulfill(json(done));
    },
  );
  return calls;
}

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

test.describe("VNext Stock: write-offs", () => {
  test("from the list to the request and approve: one keyed POST for a double click", async ({
    page,
    appLocale,
  }) => {
    const c = writeOffsCopyFor(appLocale);
    const calls = await mockWriteOffs(page);
    await page.goto(LIST);
    const list = page.getByRole("list", { name: c.caption });
    await expect(list.getByText("Sami Adel")).toBeVisible();
    await list.getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`${DETAIL}$`));
    await expect(page.locator("#d-wo-status")).toHaveText(c.notChanged);
    await page.getByRole("button", { name: c.approve }).click();
    const ask = page.getByRole("alertdialog");
    await ask.getByRole("button", { name: c.approve }).dblclick();
    await expect(page.locator("#d-wo-status")).toHaveText(c.approved);
    await expect(page.locator("#d-wo-status")).toBeFocused();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path.endsWith(`/${R1}/approve`)).toBe(true);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ confirmedOverlapIds: [] });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("record by keyboard: one keyed POST, then the request and the one-person advice", async ({
    page,
    appLocale,
  }) => {
    const c = writeOffsCopyFor(appLocale);
    const calls = await mockWriteOffs(page);
    await page.goto(LIST);
    await page.locator("#d-writeoff-new").focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(c.commonReason).fill("Broken bottles");
    await sheet.getByRole("button", { name: c.now, exact: true }).click();
    await sheet.locator("input[type=search]").fill("oil");
    await page.keyboard.press("Enter");
    await sheet.getByRole("button", { name: c.addLine("Olive oil 1L") }).click();
    await expect(sheet.getByText(c.unit, { exact: true })).toBeVisible();
    await sheet.locator("input[inputmode=decimal]").fill("2");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/${STORE}/${R_NEW}$`));
    await expect(page.getByText(c.nobodyElse)).toBeVisible();
    await expect(page.getByRole("button", { name: c.approve })).toHaveCount(0);
    await expect(page.getByRole("button", { name: c.cancelRequest })).toBeVisible();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
      lines: [{ tenantProductRef: P1, quantity: "2", stockingUnit: "kg" }],
    });
    // The sheet's entry became the request: Back returns to the list, not the sheet.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LIST}$`));
  });

  test("approve several at 390: a tick for the same loss, one keyed POST each, the results", async ({
    page,
    appLocale,
  }) => {
    const c = writeOffsCopyFor(appLocale);
    const same = {
      lineNo: 1,
      id: R1,
      kind: "write_off",
      committed: false,
      quantity: "2.5000",
      at: "2026-12-20T09:00:00Z",
    };
    const calls = await mockWriteOffs(page, [writeOff(R2, { overlaps: [same] })]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(LIST);
    await page.getByRole("button", { name: c.selectAll(2) }).click();
    const go = page.getByRole("button", { name: c.approveSelected(2) });
    await expect(go).toBeInViewport({ ratio: 1 });
    await shot(page, `several-selected-390-${appLocale}`);
    await go.click();
    const ask = page.getByRole("alertdialog");
    await expect(ask.getByRole("button", { name: c.approve })).toBeDisabled();
    await shot(page, `several-confirm-390-${appLocale}`);
    await ask.getByLabel(c.tick).check();
    await ask.getByRole("button", { name: c.approve }).dblclick();
    await expect(page.getByText(c.summary(2, 2))).toBeVisible();
    await expect(page.getByRole("heading", { name: c.resultsTitle })).toBeFocused();
    expect(calls.map((call) => call.path.split("/").slice(-2)[0])).toEqual([R1, R2]);
    expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({ confirmedOverlapIds: [R1] });
    expect(new Set(calls.map((call) => call.key)).size).toBe(2);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await smallTargets(page), "results targets").toEqual([]);
    await expectNoAxeViolations(page, `write-offs results ${appLocale}`);
    await shot(page, `several-results-390-${appLocale}`, true);
  });

  test("no sideways scroll and 44px targets at 390", async ({ page, appLocale }) => {
    await mockWriteOffs(page, OTHER_KINDS);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const { name, path } of SCREENS) {
      await page.goto(path);
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await sideways(page), `${path} ${appLocale}`).toBeLessThanOrEqual(0);
      expect(await smallTargets(page), `${path} targets`).toEqual([]);
      await shot(page, `${name}-390-${appLocale}`, true);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockWriteOffs(page, OTHER_KINDS);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:0190f000-0000-7000-8000-0000000000a1", t);
      }, theme);
      for (const { name, path } of SCREENS) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `write-offs ${path} ${theme} ${appLocale}`);
        if (theme === "light") await shot(page, `${name}-1280-${appLocale}`);
      }
    });
  }
});
