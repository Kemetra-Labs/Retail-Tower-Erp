import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page as catalogPage, product } from "./catalog-fixtures";
import { eInvoice, eInvoiceLine } from "./einvoice-fixtures";

/**
 * RT-1759 (W6a) Stock > Purchasing in VNext, on the classic RT-1693 reads and keyed creates: a
 * store's goods receipts and returns (totals as the server sent them), and "Receive goods" and
 * "Return to a supplier" in the side sheet, each confirmed (store, supplier, item count, the total as
 * typed) before it is sent. One click sends one request; an unclear answer resends the same key.
 * Store roles see the view where the shell offers classic Purchasing. Data router, so Back is real.
 */

const ME = "0190f5a2-3b4c-7d8e-9f01-0000000000c1";
const STORE_A = "0190f5a2-3b4c-7d8e-9f01-00000000000a";
const STORE_B = "0190f5a2-3b4c-7d8e-9f01-00000000000b";
const SUPPLIER = "0190f5a2-3b4c-7d8e-9f01-0000000000d1";
const OIL = "0190f5a2-3b4c-7d8e-9f01-0000000000e1";
const RECEIPT_1 = "0190f5a2-3b4c-7d8e-9f01-0000000000f1";
const REQUEST = "0190f5a2-3b4c-7d8e-9f01-0000000000e1";
const KEY_SHAPE = /^[\x21-\x7E]{16,128}$/;

let role = "store_manager";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: { id: STORE_A, name: "Cairo Festival" },
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "specific" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const api = vi.hoisted(() => ({
  listSuppliers: vi.fn(),
  getSupplier: vi.fn(),
  createSupplier: vi.fn(),
  updateSupplier: vi.fn(),
  listGoodsReceipts: vi.fn(),
  createGoodsReceipt: vi.fn(),
  listSupplierInvoices: vi.fn(),
  createSupplierInvoice: vi.fn(),
  listSupplierPayments: vi.fn(),
  createSupplierPayment: vi.fn(),
  listSupplierReturns: vi.fn(),
  requestSupplierReturn: vi.fn(),
}));
vi.mock("@/lib/purchasing-queries", () => api);
// RTV-59: purchase orders are off here, so every case below is the screen as it was before them.
vi.mock("@/lib/purchase-order-queries", () => ({
  getPurchaseOrdersSetting: async () => ({ status: 200, data: { enabled: false } }),
  listPurchaseOrders: vi.fn(),
  getPurchaseOrder: vi.fn(),
  createPurchaseOrder: vi.fn(),
  closePurchaseOrder: vi.fn(),
  cancelPurchaseOrder: vi.fn(),
}));
const repair = vi.hoisted(() => ({ repairPosting: vi.fn() }));
vi.mock("@/lib/erp-posting-repair-queries", () => ({
  IDEMPOTENCY_IN_PROGRESS_STATUS: 425,
  repairPosting: repair.repairPosting,
}));
const catalog = { list: vi.fn(), get: vi.fn() };
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => catalog.list(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => catalog.get(...a),
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const items = <T,>(rows: T[], nextPageToken?: string) => ok({ items: rows, nextPageToken });

function receipt(over: Record<string, unknown> = {}) {
  return {
    receiptId: RECEIPT_1,
    storeId: STORE_A,
    supplierId: SUPPLIER,
    supplierName: "Nile Foods",
    businessDate: "2026-12-09",
    recordedAt: "2026-12-09T10:00:00Z",
    supplierDeliveryNote: "DN-7",
    note: null,
    currencyCode: "EGP",
    lines: [
      {
        lineRef: "r1",
        tenantProductRef: OIL,
        productName: "Olive oil",
        quantity: "10",
        stockingUnit: "bottle",
        unitCost: "55.5",
        lineCost: "555.000000",
        returnedQuantity: "2",
      },
    ],
    totalCost: "555.000000",
    billing: "unbilled",
    invoiceId: null,
    posting: { status: "posted" },
    ...over,
  };
}

function supplierReturn() {
  return {
    returnId: "0190f5a2-3b4c-7d8e-9f01-0000000000f9",
    storeId: STORE_A,
    receiptId: RECEIPT_1,
    supplierId: SUPPLIER,
    supplierName: "Nile Foods",
    businessDate: "2026-12-10",
    recordedAt: "2026-12-10T10:00:00Z",
    reason: "damaged",
    currencyCode: "EGP",
    lines: [
      {
        lineRef: "x1",
        receiptLineRef: "r1",
        tenantProductRef: OIL,
        productName: "Olive oil",
        quantity: "1",
        stockingUnit: "bottle",
        unitCost: "55.5",
        lineCost: "55.500000",
      },
    ],
    totalCost: "55.500000",
    posting: { status: "pending" },
  };
}

let allowed = ["/inventory", "/purchasing"];
let userId = ME;
function adapter(): VNextAdapter {
  return {
    userId,
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: {
      storeId: STORE_A,
      storeName: "Cairo Festival",
      kind: "store",
      limited: true,
      accessCount: 2,
    },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({
      rows: [
        { id: STORE_A, name: "Cairo Festival" },
        { id: STORE_B, name: "Alexandria" },
      ],
      state: "ready",
      retry: () => {},
    }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>;
}

function mount(path: string, client = createQueryClient()) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [
          { path: "/next/stock/:view?/:item?/:sub?", element: <StockPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const RECEIPTS = "/next/stock/purchasing/receipts";
const RETURNS = "/next/stock/purchasing/returns";
const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  role = "store_manager";
  userId = ME;
  allowed = ["/inventory", "/purchasing"];
  setLocale("en");
  for (const fn of [...Object.values(api), ...Object.values(catalog), repair.repairPosting])
    fn.mockReset();
  api.listSuppliers.mockResolvedValue(
    items([{ supplierId: SUPPLIER, name: "Nile Foods", active: true, version: 1 }]),
  );
  api.listGoodsReceipts.mockResolvedValue(items([receipt()]));
  api.listSupplierReturns.mockResolvedValue(items([supplierReturn()]));
  catalog.list.mockImplementation(async () =>
    catalogPage([product({ productId: OIL, name: "Olive oil", primarySku: "OIL-1" })]),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocale("en");
});

async function openReceiveSheet() {
  mount(RECEIPTS);
  fireEvent.click(await screen.findByRole("button", { name: "Receive goods" }));
  await waitFor(() => expect(where()).toBe(`${RECEIPTS}?panel=receipt-new`));
  return screen.findByRole("dialog");
}

async function fillReceipt(sheet: HTMLElement) {
  fireEvent.change(within(sheet).getByLabelText(/^Supplier/), { target: { value: SUPPLIER } });
  fireEvent.change(within(sheet).getByLabelText("Find a product to add"), {
    target: { value: "oil" },
  });
  fireEvent.click(within(sheet).getByRole("button", { name: "Search" }));
  fireEvent.click(await within(sheet).findByRole("button", { name: "Add Olive oil" }));
  fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "3" } });
  fireEvent.change(within(sheet).getByLabelText(/^Stocking unit/), {
    target: { value: "bottle" },
  });
  fireEvent.change(within(sheet).getByLabelText(/^Unit cost/), { target: { value: "0.1" } });
}

describe("Purchasing access (W6a)", () => {
  test("store roles see the tab where the shell offers classic Purchasing", async () => {
    for (const r of ["owner", "tenant_admin", "store_manager"]) {
      role = r;
      mount("/next/stock/purchasing");
      expect(await screen.findByRole("link", { name: "Purchasing" })).toBeTruthy();
      expect(await screen.findByRole("heading", { name: "Receive goods", level: 2 })).toBeTruthy();
      cleanup();
    }
  });

  test("no tab and nothing read without the route or for another role", async () => {
    for (const [r, paths] of [
      ["store_manager", ["/inventory"]],
      ["cashier", ["/inventory", "/purchasing"]],
    ] as const) {
      role = r;
      allowed = [...paths];
      api.listGoodsReceipts.mockClear();
      mount(RECEIPTS);
      expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Purchasing" })).toBeNull();
      expect(api.listGoodsReceipts).not.toHaveBeenCalled();
      cleanup();
    }
  });

  test("only owner and tenant_admin get the classic link to invoices and payments", async () => {
    mount(RECEIPTS);
    await screen.findByRole("link", { name: "Purchasing" });
    expect(screen.queryByRole("link", { name: "Supplier invoices and payments" })).toBeNull();
    cleanup();
    role = "owner";
    mount(RECEIPTS);
    const link = await screen.findByRole("link", { name: "Supplier invoices and payments" });
    expect(link.getAttribute("href")).toBe("/purchasing/invoices");
  });
});

describe("Purchasing lists", () => {
  test("receipts read for the active store and show the server's total and items", async () => {
    mount("/next/stock/purchasing");
    const row = await screen.findByTestId("receipt-row");
    expect(api.listGoodsReceipts).toHaveBeenCalledWith(STORE_A, { pageToken: undefined });
    expect(row.textContent).toContain("555.00 EGP");
    expect(row.textContent).toContain("Posted");
    const toggle = within(row).getByRole("button", {
      name: "Items of the receipt from Nile Foods on 2026-12-09",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("10 bottle")).toBeTruthy();
  });

  test("another store reads its own documents; the choice stays in the URL", async () => {
    mount(RETURNS);
    expect(await screen.findByTestId("return-row")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Store"), { target: { value: STORE_B } });
    await waitFor(() =>
      expect(api.listSupplierReturns).toHaveBeenCalledWith(STORE_B, { pageToken: undefined }),
    );
    expect(where()).toBe(`${RETURNS}?store=${STORE_B}`);
  });

  test("a refused list reads as not available, never as empty", async () => {
    api.listGoodsReceipts.mockResolvedValue({ status: 404, error: {} });
    mount(RECEIPTS);
    expect(await screen.findByTestId("purchasing-read-error")).toBeTruthy();
    expect(screen.queryByText("No goods received at this store yet.")).toBeNull();
  });

  test("an unknown section is not a page", async () => {
    mount("/next/stock/purchasing/invoices");
    expect(await screen.findByText(/not found|not available/i)).toBeTruthy();
    expect(api.listGoodsReceipts).not.toHaveBeenCalled();
  });
});

describe("Receive goods", () => {
  test("checks first, confirms store, supplier, count and typed total, then sends once", async () => {
    let answer: (v: unknown) => void = () => {};
    api.createGoodsReceipt.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    const sheet = await openReceiveSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the receipt" }));
    expect(await within(sheet).findByText("Add at least one line.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await fillReceipt(sheet);
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the receipt" }));
    const ask = await screen.findByRole("alertdialog");
    const facts = within(ask).getByTestId("purchasing-confirm").textContent;
    expect(facts).toContain("Store: Cairo Festival");
    expect(facts).toContain("Supplier: Nile Foods");
    expect(facts).toContain("1 item");
    expect(facts).toContain("0.30");
    expect(api.createGoodsReceipt).not.toHaveBeenCalled();
    const confirm = within(ask).getByRole("button", { name: "Record the receipt" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.createGoodsReceipt).toHaveBeenCalledTimes(1);
    const [store, body, key] = api.createGoodsReceipt.mock.calls[0];
    expect(store).toBe(STORE_A);
    expect(body).toMatchObject({
      supplierId: SUPPLIER,
      lines: [{ tenantProductRef: OIL, quantity: "3", stockingUnit: "bottle", unitCost: "0.1" }],
    });
    expect(key).toMatch(KEY_SHAPE);
    await act(async () => answer(ok(receipt(), 201)));
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    await waitFor(() => expect(where()).toBe(RECEIPTS));
  });

  test("an unclear answer says so and the resend uses the same key", async () => {
    api.createGoodsReceipt.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.createGoodsReceipt.mockResolvedValue(ok(receipt(), 201));
    const sheet = await openReceiveSheet();
    await fillReceipt(sheet);
    const sendOnce = async (label: string) => {
      fireEvent.click(within(sheet).getByRole("button", { name: label }));
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Record the receipt",
        }),
      );
    };
    await sendOnce("Confirm the receipt");
    expect(await within(sheet).findByText(/No clear answer came back/)).toBeTruthy();
    await sendOnce("Send again");
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    const [first, second] = api.createGoodsReceipt.mock.calls;
    expect(second[2]).toBe(first[2]);
  });

  test("a 503 keeps the key across a store switch and back", async () => {
    api.createGoodsReceipt.mockResolvedValueOnce({ status: 503, data: undefined });
    api.createGoodsReceipt.mockResolvedValue(ok(receipt(), 201));
    const router = mount(RECEIPTS);
    const send = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Receive goods" }));
      const sheet = await screen.findByRole("dialog");
      await fillReceipt(sheet);
      fireEvent.click(
        within(sheet).getByRole("button", { name: /Confirm the receipt|Send again/ }),
      );
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Record the receipt",
        }),
      );
    };
    await send();
    expect(await screen.findByText(/No clear answer came back/)).toBeTruthy();
    await act(() => router.navigate(`${RECEIPTS}?store=${STORE_B}`));
    await act(() => router.navigate(`${RECEIPTS}?store=${STORE_A}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await send();
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    const [first, second] = api.createGoodsReceipt.mock.calls;
    expect(second[0]).toBe(STORE_A);
    expect(second[2]).toBe(first[2]);
  });

  test("a blocked send moves focus to the first field in error, outside the form too", async () => {
    const sheet = await openReceiveSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the receipt" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(sheet).getByLabelText(/^Supplier/)),
    );
  });
});

describe("Return to a supplier", () => {
  /** Recorded at once, or waiting for a second person (RTV-46). */
  const answer = (state: "recorded" | "pending") => ({
    requestId: REQUEST,
    state,
    returnId: state === "recorded" ? supplierReturn().returnId : null,
  });

  async function fillReturn(goodsLeft: boolean, client = createQueryClient()) {
    const router = mount(RETURNS, client);
    fireEvent.click(await screen.findByRole("button", { name: "Return to a supplier" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Goods receipt/), {
      target: { value: RECEIPT_1 },
    });
    fireEvent.change(within(sheet).getByLabelText(/^Return reason/), {
      target: { value: "damaged" },
    });
    fireEvent.change(within(sheet).getByLabelText(/^Return quantity of Olive oil/), {
      target: { value: "2" },
    });
    if (goodsLeft) fireEvent.click(within(sheet).getByLabelText(/already has the goods/));
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the return" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("until a second person approves");
    fireEvent.click(within(ask).getByRole("button", { name: "Record the return" }));
    await waitFor(() => expect(api.requestSupplierReturn).toHaveBeenCalledTimes(1));
    return router;
  }

  const reopen = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Return to a supplier" }));
    return screen.findByRole("dialog");
  };
  const quantityIn = (sheet: HTMLElement) =>
    within(sheet).getByLabelText(/^Return quantity/) as HTMLInputElement;
  async function sendIn(sheet: HTMLElement, name: string) {
    fireEvent.click(within(sheet).getByRole("button", { name }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Record the return",
      }),
    );
  }
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  test("an unclear answer locks the form and sends the very same request again", async () => {
    api.requestSupplierReturn.mockRejectedValueOnce(new Error("offline"));
    api.requestSupplierReturn.mockResolvedValue(ok(answer("pending"), 201));
    await fillReturn(true);
    const sheet = screen.getByRole("dialog");
    expect(await within(sheet).findByTestId("return-unclear")).toBeTruthy();
    const left = within(sheet).getByLabelText(/already has the goods/) as HTMLInputElement;
    const quantity = within(sheet).getByLabelText(/^Return quantity/) as HTMLInputElement;
    expect([left.disabled, quantity.disabled]).toEqual([true, true]);
    fireEvent.click(within(sheet).getByRole("button", { name: "Send again" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Record the return",
      }),
    );
    await waitFor(() => expect(where()).toBe(`/next/stock/writeoffs/${STORE_A}/${REQUEST}`));
    const [first, second] = api.requestSupplierReturn.mock.calls;
    expect(second[1]).toEqual(first[1]);
    expect(second[2]).toBe(first[2]);
  });

  test("once the person looked and it is not there, the form opens for a new return", async () => {
    api.requestSupplierReturn.mockRejectedValueOnce(new Error("offline"));
    await fillReturn(false);
    const sheet = screen.getByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("button", { name: /it is in neither list/ }));
    const quantity = within(sheet).getByLabelText(/^Return quantity/) as HTMLInputElement;
    await waitFor(() => expect(quantity.disabled).toBe(false));
    expect(quantity.value).toBe("2");
    expect(within(sheet).queryByTestId("return-unclear")).toBeNull();
    api.requestSupplierReturn.mockResolvedValue(ok(answer("recorded"), 201));
    await sendIn(sheet, "Confirm the return");
    expect(await screen.findByText("Return recorded.")).toBeTruthy();
    const [first, second] = api.requestSupplierReturn.mock.calls;
    expect(second[2]).not.toBe(first[2]);
  });

  test("an unclear return reads the list again, closes without a question and opens as it was sent", async () => {
    // Recorded, and only its answer was lost.
    api.requestSupplierReturn.mockImplementationOnce(async () => {
      const recorded = { ...supplierReturn(), returnId: REQUEST };
      api.listSupplierReturns.mockResolvedValue(items([recorded, supplierReturn()]));
      throw new Error("offline");
    });
    api.requestSupplierReturn.mockResolvedValue(ok(answer("recorded"), 201));
    await fillReturn(true);
    const first = screen.getByRole("dialog");
    const words = (await within(first).findByTestId("return-unclear")).textContent;
    expect(words).toContain("Cairo Festival");
    await waitFor(() => expect(screen.getAllByTestId("return-row")).toHaveLength(2));
    fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    await closed();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const again = await reopen();
    expect([quantityIn(again).value, quantityIn(again).disabled]).toEqual(["2", true]);
    await sendIn(again, "Send again");
    expect(await screen.findByText("Return recorded.")).toBeTruthy();
    const [sent, resent] = api.requestSupplierReturn.mock.calls;
    expect(resent[1]).toEqual(sent[1]);
    expect(resent[2]).toBe(sent[2]);
  });

  test("a return accepted after its sheet was left closes the reopened one, and is not offered again", async () => {
    let give: (value: unknown) => void = () => {};
    api.requestSupplierReturn.mockReturnValueOnce(
      new Promise((resolve) => {
        give = resolve;
      }),
    );
    const client = createQueryClient();
    await fillReturn(false, client);
    cleanup();
    mount(RETURNS, client);
    const sheet = await reopen();
    expect([quantityIn(sheet).value, quantityIn(sheet).disabled]).toEqual(["2", true]);
    await act(async () => give(ok(answer("pending"), 201)));
    await closed();
    expect(await screen.findAllByText(/The return request you sent earlier is saved/)).toBeTruthy();
    const next = await reopen();
    expect((within(next).getByLabelText(/^Goods receipt/) as HTMLSelectElement).value).toBe("");
    expect(api.requestSupplierReturn).toHaveBeenCalledTimes(1);
  });

  /** A return with no answer for a minute; `give` lets the server answer after that. */
  async function slowReturn() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let give: (value: unknown) => void = () => {};
    api.requestSupplierReturn.mockReturnValueOnce(
      new Promise((resolve) => {
        give = resolve;
      }),
    );
    const client = createQueryClient();
    const router = await fillReturn(false, client);
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await pass(59_000);
    expect(screen.queryByTestId("return-unclear")).toBeNull();
    await pass(2_000);
    expect(await screen.findByTestId("return-unclear")).toBeTruthy();
    return {
      client,
      router,
      pass,
      answer: () => act(async () => give(ok(answer("pending"), 201))),
    };
  }
  const RECEIVED = /The return request you sent earlier is saved/;

  test("a return with no answer stops waiting after a minute, and its answer closes the sheet", async () => {
    const slow = await slowReturn();
    await slow.answer();
    await closed();
    expect(await screen.findAllByText(RECEIVED)).toBeTruthy();
    expect(screen.queryByTestId("return-held")).toBeNull();
  });

  test("with the sheet closed the page says a return is open, reads again, and says when it arrived", async () => {
    const slow = await slowReturn();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await closed();
    expect(screen.getByTestId("return-held").textContent).toContain("Cairo Festival");
    const before = api.listSupplierReturns.mock.calls.length;
    await slow.pass(61_000);
    expect(api.listSupplierReturns.mock.calls.length - before).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    expect(await screen.findByTestId("return-unclear")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await closed();
    await slow.answer();
    expect(await screen.findAllByText(RECEIVED)).toBeTruthy();
    expect(screen.queryByTestId("return-held")).toBeNull();
  });

  test("an answer that came while the person was elsewhere is told when they come back, once", async () => {
    const slow = await slowReturn();
    cleanup();
    await slow.answer();
    mount(RETURNS, slow.client);
    expect(await screen.findAllByText(RECEIVED)).toBeTruthy();
    cleanup();
    mount(RETURNS, slow.client);
    await screen.findAllByTestId("return-row");
    expect(screen.queryByText(RECEIVED)).toBeNull();
  });

  test("a return given up as lost that arrives after all closes the form before it is sent again", async () => {
    const slow = await slowReturn();
    fireEvent.click(screen.getByRole("button", { name: /it is in neither list/ }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm the return" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    await slow.answer();
    await closed();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findAllByText(RECEIVED)).toBeTruthy();
    expect(api.requestSupplierReturn).toHaveBeenCalledTimes(1);
  });

  test("a different return typed meanwhile stays when the given-up one arrives", async () => {
    const slow = await slowReturn();
    fireEvent.click(screen.getByRole("button", { name: /it is in neither list/ }));
    const sheet = screen.getByRole("dialog");
    fireEvent.change(quantityIn(sheet), { target: { value: "1" } });
    await slow.answer();
    expect(await screen.findAllByText(RECEIVED)).toBeTruthy();
    expect([quantityIn(sheet).value, quantityIn(sheet).disabled]).toEqual(["1", false]);
  });

  test("a refusal that came while the person was elsewhere is on the page when they come back", async () => {
    let give: (value: unknown) => void = () => {};
    api.requestSupplierReturn.mockReturnValueOnce(
      new Promise((resolve) => {
        give = resolve;
      }),
    );
    const client = createQueryClient();
    await fillReturn(false, client);
    cleanup();
    await act(async () => give({ status: 409, error: { error: { code: "conflict" } } }));
    mount(RETURNS, client);
    expect((await screen.findByTestId("return-held")).textContent).toMatch(/was refused/);
  });

  test("an unclear return is not sent again after 70 hours, when the server may record it twice", async () => {
    await slowReturn();
    vi.setSystemTime(Date.now() + 71 * 3_600_000);
    const sheet = screen.getByRole("dialog");
    await sendIn(sheet, "Send again");
    expect(await within(sheet).findByText(/sent too long ago/)).toBeTruthy();
    expect(sheet.textContent).not.toContain("it will not be recorded twice");
    expect(api.requestSupplierReturn).toHaveBeenCalledTimes(1);
    fireEvent.click(within(sheet).getByRole("button", { name: /it is in neither list/ }));
    await waitFor(() => expect(quantityIn(sheet).disabled).toBe(false));
  });

  test("a refusal does not come back on the next, empty form", async () => {
    api.requestSupplierReturn.mockResolvedValue({
      status: 409,
      error: { error: { code: "return_exceeds_received", message: "server words" } },
    });
    await fillReturn(false);
    const sheet = screen.getByRole("dialog");
    expect(await within(sheet).findByText(/above what was received/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: /Discard/ }));
    await closed();
    expect(within(await reopen()).queryByText(/above what was received/)).toBeNull();
  });

  test("an unclear return stays with its store and its person", async () => {
    api.requestSupplierReturn.mockResolvedValue({ status: 503, data: undefined });
    const client = createQueryClient();
    const router = await fillReturn(false, client);
    await screen.findByTestId("return-unclear");
    await act(() => router.navigate(`${RETURNS}?store=${STORE_B}`));
    await closed();
    await reopen();
    expect(screen.queryByTestId("return-unclear")).toBeNull();
    cleanup();
    userId = "0190f5a2-3b4c-7d8e-9f01-0000000000c2";
    mount(RETURNS, client);
    await reopen();
    expect(screen.queryByTestId("return-unclear")).toBeNull();
    cleanup();
    userId = ME;
    mount(RETURNS, client);
    await reopen();
    expect(screen.getByTestId("return-unclear")).toBeTruthy();
  });

  test("a refused resend says why and opens the form for a change", async () => {
    api.requestSupplierReturn.mockRejectedValueOnce(new Error("offline"));
    api.requestSupplierReturn.mockResolvedValue({
      status: 409,
      error: { error: { code: "return_exceeds_received", message: "server words" } },
    });
    await fillReturn(false);
    const sheet = screen.getByRole("dialog");
    await within(sheet).findByTestId("return-unclear");
    await sendIn(sheet, "Send again");
    expect(await within(sheet).findByText(/above what was received/)).toBeTruthy();
    expect([quantityIn(sheet).value, quantityIn(sheet).disabled]).toEqual(["2", false]);
  });

  test("a return that waits opens its request and is not called recorded", async () => {
    api.requestSupplierReturn.mockResolvedValue(ok(answer("pending"), 201));
    await fillReturn(true);
    expect(api.requestSupplierReturn.mock.calls[0][1]).toMatchObject({ goodsLeft: true });
    await waitFor(() => expect(where()).toBe(`/next/stock/writeoffs/${STORE_A}/${REQUEST}`));
    expect(screen.queryByText("Return recorded.")).toBeNull();
  });

  test("chooses a receipt, confirms with the receipt's costs, and sends the chosen lines", async () => {
    api.requestSupplierReturn.mockResolvedValue(ok(answer("recorded"), 201));
    mount(RETURNS);
    fireEvent.click(await screen.findByRole("button", { name: "Return to a supplier" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Goods receipt/), {
      target: { value: RECEIPT_1 },
    });
    fireEvent.change(within(sheet).getByLabelText(/^Return reason/), {
      target: { value: "damaged" },
    });
    fireEvent.change(within(sheet).getByLabelText(/^Return quantity of Olive oil/), {
      target: { value: "2" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the return" }));
    const ask = await screen.findByRole("alertdialog");
    const facts = within(ask).getByTestId("purchasing-confirm").textContent;
    expect(facts).toContain("Supplier: Nile Foods");
    expect(facts).toContain("111.00 EGP");
    fireEvent.click(within(ask).getByRole("button", { name: "Record the return" }));
    await waitFor(() => expect(api.requestSupplierReturn).toHaveBeenCalledTimes(1));
    const [store, body, key] = api.requestSupplierReturn.mock.calls[0];
    expect(store).toBe(STORE_A);
    expect(body).toMatchObject({
      receiptId: RECEIPT_1,
      reason: "damaged",
      goodsLeft: false,
      lines: [{ receiptLineRef: "r1", quantity: "2" }],
    });
    expect(key).toMatch(KEY_SHAPE);
    expect(await screen.findByText("Return recorded.")).toBeTruthy();
  });

  test("a refusal reads by its code and the next send is a new action", async () => {
    api.requestSupplierReturn.mockResolvedValueOnce({
      status: 409,
      error: { error: { code: "return_exceeds_received", message: "server words" } },
    });
    api.requestSupplierReturn.mockResolvedValue(ok(answer("recorded"), 201));
    mount(`${RETURNS}?panel=return-new`);
    // A linked sheet can open before this store's receipts have been read.
    await screen.findByRole("option", { name: "Nile Foods · 2026-12-09" });
    const sheet = screen.getByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Goods receipt/), {
      target: { value: RECEIPT_1 },
    });
    fireEvent.change(within(sheet).getByLabelText(/^Return reason/), {
      target: { value: "excess" },
    });
    fireEvent.change(within(sheet).getByLabelText(/^Return quantity of Olive oil/), {
      target: { value: "9" },
    });
    const send = async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the return" }));
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Record the return",
        }),
      );
    };
    await send();
    expect(await within(sheet).findByText(/above what was received/)).toBeTruthy();
    expect(screen.queryByText(/server words/)).toBeNull();
    await send();
    expect(await screen.findByText("Return recorded.")).toBeTruthy();
    const [first, second] = api.requestSupplierReturn.mock.calls;
    expect(second[2]).not.toBe(first[2]);
  });
});

describe("Arabic", () => {
  test("the view and its confirm read from the Arabic copy", async () => {
    setLocale("ar");
    mount(RETURNS);
    expect(await screen.findByRole("link", { name: "المشتريات" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "إرجاع إلى مورّد" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^إيصال الاستلام/), {
      target: { value: RECEIPT_1 },
    });
    fireEvent.change(within(sheet).getByLabelText(/^سبب الإرجاع|^سبب/), {
      target: { value: "damaged" },
    });
    fireEvent.change(within(sheet).getByLabelText(/^كمية إرجاع/), { target: { value: "1" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "تأكيد الإرجاع" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("تسجيل هذا الإرجاع إلى المورّد؟");
    expect(ask.textContent).toContain("صنف واحد");
  });
});

const SUPPLIERS = "/next/stock/purchasing/suppliers";
const nile = (over: Record<string, unknown> = {}) => ({
  supplierId: SUPPLIER,
  name: "Nile Foods",
  taxRegistrationNumber: "123456789",
  phone: "0100",
  defaultPaymentTermsDays: 30,
  note: null,
  active: true,
  version: 3,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
  erpMirror: "not_enabled",
  ...over,
});
const field = (sheet: HTMLElement, name: RegExp) => within(sheet).getByLabelText(name);

describe("Suppliers (W6b)", () => {
  test("a store manager reads the suppliers, with no add or edit; inactive ones on request", async () => {
    mount(SUPPLIERS);
    expect(await screen.findByText("Nile Foods")).toBeTruthy();
    expect(api.listSuppliers).toHaveBeenLastCalledWith({
      includeInactive: false,
      pageToken: undefined,
    });
    expect(screen.queryByRole("button", { name: "Add a supplier" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Nile Foods" })).toBeNull();
    expect(screen.queryByLabelText("Store")).toBeNull();
    fireEvent.click(screen.getByLabelText("Show inactive suppliers"));
    await waitFor(() =>
      expect(api.listSuppliers).toHaveBeenLastCalledWith({
        includeInactive: true,
        pageToken: undefined,
      }),
    );
  });

  test("an owner adds one: checks first, sends once, a resend after no answer keeps the key", async () => {
    role = "owner";
    api.createSupplier.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.createSupplier.mockResolvedValue(ok(nile(), 201));
    mount(SUPPLIERS);
    fireEvent.click(await screen.findByRole("button", { name: "Add a supplier" }));
    const sheet = await screen.findByRole("dialog");
    const save = () => within(sheet).getByRole("button", { name: /Add a supplier|Send again/ });
    fireEvent.click(save());
    await waitFor(() => expect(document.activeElement).toBe(field(sheet, /^Supplier name/)));
    expect(api.createSupplier).not.toHaveBeenCalled();
    fireEvent.change(field(sheet, /^Supplier name/), { target: { value: "  Delta Oils " } });
    fireEvent.change(field(sheet, /^Tax registration number/), { target: { value: "12" } });
    fireEvent.click(save());
    await waitFor(() =>
      expect(document.activeElement).toBe(field(sheet, /^Tax registration number/)),
    );
    fireEvent.change(field(sheet, /^Tax registration number/), {
      target: { value: "123456789" },
    });
    fireEvent.change(field(sheet, /^Payment terms/), { target: { value: "45" } });
    fireEvent.click(save());
    fireEvent.click(save());
    expect(await within(sheet).findByText(/No clear answer came back/)).toBeTruthy();
    expect(api.createSupplier).toHaveBeenCalledTimes(1);
    fireEvent.click(save());
    expect(await screen.findByText("Supplier added.")).toBeTruthy();
    const [[body, first], [again, second]] = api.createSupplier.mock.calls;
    expect(body).toEqual({
      name: "Delta Oils",
      taxRegistrationNumber: "123456789",
      phone: null,
      defaultPaymentTermsDays: 45,
    });
    expect(again).toEqual(body);
    expect(first).toMatch(KEY_SHAPE);
    expect(second).toBe(first);
  });

  test("an owner edits one: the version read is sent, with the active switch", async () => {
    role = "owner";
    api.getSupplier.mockResolvedValue(ok(nile()));
    api.updateSupplier.mockResolvedValue(ok(nile({ version: 4 })));
    mount(SUPPLIERS);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Nile Foods" }));
    await waitFor(() => expect(where()).toContain("supplier-edit"));
    await waitFor(() => expect(screen.getByLabelText(/^Phone/)).toHaveProperty("value", "0100"));
    const sheet = screen.getByRole("dialog");
    fireEvent.change(field(sheet, /^Phone/), { target: { value: "0111" } });
    fireEvent.click(within(sheet).getByLabelText("Supplier is active"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Save the supplier" }));
    expect(await screen.findByText("Supplier saved.")).toBeTruthy();
    expect(api.updateSupplier).toHaveBeenCalledTimes(1);
    const [id, body, key] = api.updateSupplier.mock.calls[0];
    expect(id).toBe(SUPPLIER);
    expect(body).toMatchObject({ name: "Nile Foods", phone: "0111", active: false, version: 3 });
    expect(body).not.toHaveProperty("note");
    expect(key).toMatch(KEY_SHAPE);
    await waitFor(() => expect(where()).toBe(SUPPLIERS));
  });

  test("a changed supplier shows its current values; the next save sends the newer version", async () => {
    role = "tenant_admin";
    // Someone renames the supplier while this sheet is open: reads after the first save see it.
    api.getSupplier.mockImplementation(async () =>
      api.updateSupplier.mock.calls.length > 0
        ? ok(nile({ name: "Nile Foods Co", version: 5 }))
        : ok(nile()),
    );
    api.updateSupplier.mockResolvedValueOnce({
      status: 409,
      error: { error: { code: "version_conflict", message: "server words" } },
    });
    api.updateSupplier.mockResolvedValue(ok(nile({ version: 6 })));
    mount(`${SUPPLIERS}?panel=supplier-edit:${SUPPLIER}`);
    // A linked sheet can mount again once the page settles: query it after its supplier is read.
    await waitFor(() => expect(screen.getByLabelText(/^Phone/)).toHaveProperty("value", "0100"));
    let sheet = screen.getByRole("dialog");
    fireEvent.change(field(sheet, /^Phone/), { target: { value: "0122" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save the supplier" }));
    sheet = await screen.findByRole("dialog");
    expect((await within(sheet).findByTestId("supplier-current")).textContent).toContain(
      "Nile Foods Co",
    );
    expect(field(sheet, /^Phone/)).toHaveProperty("value", "0122");
    fireEvent.click(within(sheet).getByRole("button", { name: "Save the supplier" }));
    expect(await screen.findByText("Supplier saved.")).toBeTruthy();
    const [[, firstBody, firstKey], [, secondBody, secondKey]] = api.updateSupplier.mock.calls;
    expect(firstBody).toMatchObject({ version: 3, phone: "0122" });
    // The field this person did not touch takes the newer value: their Save never undoes it.
    expect(secondBody).toMatchObject({ version: 5, phone: "0122", name: "Nile Foods Co" });
    expect(secondKey).not.toBe(firstKey);
  });

  test("a failed re-read after a conflict says so, never shows old values as current", async () => {
    role = "owner";
    api.getSupplier.mockImplementation(async () =>
      api.updateSupplier.mock.calls.length > 0 ? { status: 503, error: {} } : ok(nile()),
    );
    api.updateSupplier.mockResolvedValue({
      status: 409,
      error: { error: { code: "version_conflict", message: "server words" } },
    });
    mount(`${SUPPLIERS}?panel=supplier-edit:${SUPPLIER}`);
    await waitFor(() => expect(screen.getByLabelText(/^Phone/)).toHaveProperty("value", "0100"));
    fireEvent.click(screen.getByRole("button", { name: "Save the supplier" }));
    expect(await screen.findByText("The supplier could not be read.")).toBeTruthy();
    expect(screen.queryByTestId("supplier-current")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("a store manager's linked add or edit opens nothing and sends nothing", async () => {
    api.getSupplier.mockResolvedValue(ok(nile()));
    for (const panel of ["supplier-new", `supplier-edit:${SUPPLIER}`]) {
      mount(`${SUPPLIERS}?panel=${panel}`);
      expect(await screen.findByText("Nile Foods")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
    expect(api.createSupplier).not.toHaveBeenCalled();
    expect(api.updateSupplier).not.toHaveBeenCalled();
  });

  test("a supplier that cannot be read is not available, and offers no form", async () => {
    role = "owner";
    api.getSupplier.mockResolvedValue({ status: 404, error: {} });
    mount(`${SUPPLIERS}?panel=supplier-edit:${SUPPLIER}`);
    expect(await screen.findByText(/not available to you/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save the supplier" })).toBeNull();
    expect(api.updateSupplier).not.toHaveBeenCalled();
  });
});

describe("RT-1814: receiving with no suppliers", () => {
  test("a store manager is told why and who can add one; no link", async () => {
    api.listSuppliers.mockResolvedValue(items([]));
    const sheet = await openReceiveSheet();
    expect(
      await within(sheet).findByText(/No active suppliers yet\. A receipt needs one\./),
    ).toBeTruthy();
    expect(within(sheet).getByText(/Ask an owner or organization admin to add one\./)).toBeTruthy();
    expect(within(sheet).queryByRole("link", { name: "Add a supplier" })).toBeNull();
  });

  test("an owner adds one from the receipt and comes back to the receipt", async () => {
    role = "owner";
    api.listSuppliers.mockResolvedValue(items([]));
    api.createSupplier.mockResolvedValue(ok(nile({ name: "Delta Oils" }), 201));
    const sheet = await openReceiveSheet();
    fireEvent.click(await within(sheet).findByRole("link", { name: "Add a supplier" }));
    await waitFor(() => expect(where()).toBe(`${SUPPLIERS}?panel=supplier-new&store=${STORE_A}`));
    const add = await screen.findByRole("dialog");
    fireEvent.change(field(add, /^Supplier name/), { target: { value: "Delta Oils" } });
    api.listSuppliers.mockResolvedValue(
      items([{ supplierId: SUPPLIER, name: "Delta Oils", active: true, version: 1 }]),
    );
    fireEvent.click(within(add).getByRole("button", { name: "Add a supplier" }));
    // Back to the receipt's own entry: no second receipt entry is left in the history.
    await waitFor(() => expect(where()).toBe(`${RECEIPTS}?panel=receipt-new`));
    const back = await screen.findByRole("dialog");
    expect(await within(back).findByRole("option", { name: "Delta Oils" })).toBeTruthy();
    expect(within(back).queryByText(/No active suppliers yet/)).toBeNull();
    fireEvent.click(within(back).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(where()).toBe(RECEIPTS));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a pasted add link ends as an ordinary add, on Suppliers", async () => {
    role = "owner";
    api.createSupplier.mockResolvedValue(ok(nile({ name: "Delta Oils" }), 201));
    mount(`${SUPPLIERS}?panel=supplier-new&store=${STORE_A}`);
    fireEvent.click(await screen.findByRole("dialog"));
    const add = await screen.findByRole("dialog");
    fireEvent.change(field(add, /^Supplier name/), { target: { value: "Delta Oils" } });
    fireEvent.click(within(add).getByRole("button", { name: "Add a supplier" }));
    await waitFor(() => expect(api.createSupplier).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`${SUPPLIERS}?store=${STORE_A}`);
    expect(await screen.findByText("Supplier added.")).toBeTruthy();
  });

  test("while suppliers load nothing claims there are none", async () => {
    api.listSuppliers.mockReturnValue(new Promise(() => {}));
    const sheet = await openReceiveSheet();
    expect(within(sheet).queryByText(/No active suppliers yet/)).toBeNull();
  });

  test("a failed supplier read says so on the field, not that there are none", async () => {
    api.listSuppliers.mockResolvedValue({
      status: 500,
      error: { error: { code: "x", message: "x", request_id: "r" } },
    });
    const sheet = await openReceiveSheet();
    const select = within(sheet).getByLabelText(/^Supplier/);
    const hint = await within(sheet).findByText(/The suppliers could not be loaded/);
    expect(select.getAttribute("aria-describedby") ?? "").toContain(hint.id);
    expect(within(sheet).queryByText(/No active suppliers yet/)).toBeNull();
  });

  test("a typed receipt is never dropped by the link: close it first", async () => {
    role = "owner";
    api.listSuppliers.mockResolvedValue(items([]));
    const sheet = await openReceiveSheet();
    await within(sheet).findByRole("link", { name: "Add a supplier" });
    fireEvent.change(within(sheet).getByLabelText(/^Note/), { target: { value: "x" } });
    expect(within(sheet).queryByRole("link", { name: "Add a supplier" })).toBeNull();
    expect(within(sheet).getByText(/Close this receipt first/)).toBeTruthy();
  });

  test("a changed date alone also keeps the receipt: close it first", async () => {
    role = "owner";
    api.listSuppliers.mockResolvedValue(items([]));
    const sheet = await openReceiveSheet();
    await within(sheet).findByRole("link", { name: "Add a supplier" });
    fireEvent.change(within(sheet).getByLabelText(/^Date/), { target: { value: "2020-01-02" } });
    expect(within(sheet).queryByRole("link", { name: "Add a supplier" })).toBeNull();
    expect(within(sheet).getByText(/Close this receipt first/)).toBeTruthy();
  });

  test("cancelling the add goes back to the receipt", async () => {
    role = "owner";
    api.listSuppliers.mockResolvedValue(items([]));
    const sheet = await openReceiveSheet();
    fireEvent.click(await within(sheet).findByRole("link", { name: "Add a supplier" }));
    const add = await screen.findByRole("dialog");
    fireEvent.click(within(add).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(where()).toBe(`${RECEIPTS}?panel=receipt-new`));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  test("Arabic", async () => {
    setLocale("ar");
    api.listSuppliers.mockResolvedValue(items([]));
    mount(RECEIPTS);
    fireEvent.click(await screen.findByRole("button", { name: "استلام بضاعة" }));
    const sheet = await screen.findByRole("dialog");
    expect(
      await within(sheet).findByText(/لا يوجد مورّدون نشطون بعد، والاستلام يحتاج مورّدًا\./),
    ).toBeTruthy();
  });
});

/** RTV-115: the supplier's e-invoice fills in the draft; nothing is matched by name or lost. */
describe("Receive goods from an e-invoice", () => {
  const WATER = "0190f5a2-3b4c-7d8e-9f01-0000000000e2";
  const CODE = "6221234567890";
  const oil = () => product({ productId: OIL, name: "Olive oil", primaryBarcode: CODE });
  const suppliers = () => [
    {
      supplierId: SUPPLIER,
      name: "Nile Foods",
      taxRegistrationNumber: "123456789",
      active: true,
      version: 1,
    },
    { supplierId: "s-2", name: "Delta Trade", active: true, version: 1 },
  ];
  beforeEach(() => {
    api.listSuppliers.mockResolvedValue(items(suppliers()));
    catalog.list.mockImplementation(async ({ q }: { q?: string }) =>
      catalogPage(q === CODE ? [oil()] : []),
    );
  });

  const choose = (sheet: HTMLElement, content: unknown) =>
    fireEvent.change(within(sheet).getByLabelText("E-invoice file"), {
      target: {
        files: [
          new File([typeof content === "string" ? content : JSON.stringify(content)], "inv.json"),
        ],
      },
    });
  const lineNames = (sheet: HTMLElement) =>
    within(sheet)
      .queryAllByTestId("receipt-line")
      .map((l) => l.querySelector("bdi")?.textContent);
  const value = (sheet: HTMLElement, label: RegExp) =>
    (within(sheet).getByLabelText(label) as HTMLInputElement).value;

  test("fills in supplier, number, product, quantity and cost, and sends the usual request", async () => {
    api.createGoodsReceipt.mockResolvedValue(ok(receipt(), 201));
    const sheet = await openReceiveSheet();
    choose(sheet, eInvoice());
    const filled = await within(sheet).findByTestId("invoice-filled");
    expect(filled.textContent).toContain("Invoice INV-77 from Nile Foods, dated 2026-12-20.");
    expect(filled.textContent).toContain("1 item filled in.");
    expect(filled.textContent).toContain("Count what arrived");
    expect(filled.textContent).not.toContain("tax number");
    expect(value(sheet, /^Supplier/)).toBe(SUPPLIER);
    expect(value(sheet, /^Quantity/)).toBe("10");
    expect(value(sheet, /^Unit cost/)).toBe("55.5");
    expect(value(sheet, /^Stocking unit/)).toBe("");
    fireEvent.change(within(sheet).getByLabelText(/^Stocking unit/), {
      target: { value: "bottle" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the receipt" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).not.toContain("not on this receipt");
    fireEvent.click(within(ask).getByRole("button", { name: "Record the receipt" }));
    await waitFor(() => expect(api.createGoodsReceipt).toHaveBeenCalledTimes(1));
    expect(api.createGoodsReceipt.mock.calls[0][1]).toEqual({
      supplierId: SUPPLIER,
      businessDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      supplierDeliveryNote: "INV-77",
      lines: [{ tenantProductRef: OIL, quantity: "10", stockingUnit: "bottle", unitCost: "55.5" }],
    });
  });

  test("a carton shows the invoice's figures and leaves the shop's own to the person", async () => {
    const sheet = await openReceiveSheet();
    choose(sheet, eInvoice({ invoiceLines: [eInvoiceLine({ unitType: "CT" })] }));
    const line = await within(sheet).findByTestId("receipt-line");
    expect(line.textContent).toContain("On the invoice: 10 carton, 55.5 each before VAT.");
    expect(line.textContent).toContain("Enter the quantity and cost in your stocking unit.");
    expect(value(sheet, /^Quantity/)).toBe("");
    expect(value(sheet, /^Unit cost/)).toBe("");
  });

  test("a name match is never taken, and the open item can be placed or left out", async () => {
    // The search answers a name that contains the code, but the product does not hold it.
    catalog.list.mockImplementation(async ({ q }: { q?: string }) =>
      catalogPage(
        q === "Water"
          ? [product({ productId: WATER, name: "Water" })]
          : [product({ productId: WATER, name: `Water ${q}` })],
      ),
    );
    catalog.get.mockResolvedValue(ok({ identifiers: [] }));
    const sheet = await openReceiveSheet();
    choose(
      sheet,
      eInvoice({
        invoiceLines: [
          eInvoiceLine({ description: "Water 1.5L", itemCode: "6220000000001" }),
          eInvoiceLine({ description: "Tea", itemCode: "6220000000002" }),
          eInvoiceLine({ description: "Rice", itemCode: "6220000000003" }),
        ],
      }),
    );
    expect(await within(sheet).findAllByTestId("invoice-open-line")).toHaveLength(3);
    expect(lineNames(sheet)).toEqual([]);
    expect(within(sheet).getAllByText("No active product has this code.")).toHaveLength(3);

    fireEvent.click(within(sheet).getByRole("button", { name: "Find the product for Water 1.5L" }));
    const search = within(sheet).getByRole("searchbox", {
      name: "Find the product for Water 1.5L",
    });
    fireEvent.change(search, { target: { value: "Water" } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(await within(sheet).findByRole("button", { name: "Add Water" }));
    expect(lineNames(sheet)).toEqual(["Water"]);
    expect(value(sheet, /^Quantity/)).toBe("10");
    expect(document.activeElement?.textContent).toBe("2 invoice items are not on the receipt");

    fireEvent.click(within(sheet).getByRole("button", { name: "Leave out Tea" }));
    expect(within(sheet).getAllByTestId("invoice-open-line")).toHaveLength(1);
    fireEvent.change(within(sheet).getByLabelText(/^Stocking unit/), { target: { value: "b" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the receipt" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("1 item of the invoice is not on this receipt.");
  });

  test("a second barcode matches; a code on two products, or on one store only, does not", async () => {
    const other = product({ productId: WATER, name: "Water", primaryBarcode: null });
    catalog.list.mockImplementation(async ({ q }: { q?: string }) =>
      catalogPage(q === "6220000000002" ? [oil(), other] : [other]),
    );
    const id = (value: string, storeId: string | null = null) => ({
      identifierType: "barcode",
      value,
      storeId,
    });
    catalog.get.mockResolvedValue(
      ok({
        identifiers: [id("6220000000001"), id("6220000000002"), id("6220000000003", STORE_B)],
      }),
    );
    const sheet = await openReceiveSheet();
    const line = (itemCode: string) => eInvoiceLine({ itemCode, description: itemCode });
    choose(
      sheet,
      eInvoice({
        invoiceLines: [
          line("6220000000001"),
          { ...line("6220000000002"), description: "two" },
          line("6220000000003"),
          line("6220000000001"),
        ],
      }),
    );
    const open = await within(sheet).findAllByTestId("invoice-open-line");
    expect(lineNames(sheet)).toEqual(["Water"]);
    expect(open.map((o) => o.textContent)).toEqual([
      expect.stringContaining("does not point to one product for certain"),
      expect.stringContaining("does not point to one product for certain"),
      expect.stringContaining("already on the receipt"),
    ]);
  });

  test("a refused file changes nothing and says why", async () => {
    catalog.list.mockResolvedValue(catalogPage([oil()]));
    const sheet = await openReceiveSheet();
    await fillReceipt(sheet);
    const before = lineNames(sheet);
    choose(sheet, "not json");
    expect(
      await within(sheet).findByText(/not an e-invoice of the Egyptian Tax Authority/),
    ).toBeTruthy();
    choose(sheet, eInvoice({ documentType: "C" }));
    expect(await within(sheet).findByText(/credit or debit note/)).toBeTruthy();
    choose(sheet, eInvoice({ invoiceLines: Array.from({ length: 200 }, () => eInvoiceLine()) }));
    expect(await within(sheet).findByText(/more than 200 items/)).toBeTruthy();
    expect(lineNames(sheet)).toEqual(before);
    expect(within(sheet).queryByTestId("invoice-filled")).toBeNull();
  });

  test("what was typed stays, also when the invoice is removed", async () => {
    const sheet = await openReceiveSheet();
    fireEvent.change(within(sheet).getByLabelText(/^Supplier/), { target: { value: "s-2" } });
    fireEvent.change(within(sheet).getByLabelText(/^Delivery note/), {
      target: { value: "DN-9" },
    });
    choose(sheet, eInvoice());
    const filled = await within(sheet).findByTestId("invoice-filled");
    expect(filled.textContent).toContain(
      "does not have the tax number on this invoice (123456789)",
    );
    expect(filled.textContent).toContain("The delivery note number you typed was kept.");
    expect(value(sheet, /^Supplier/)).toBe("s-2");
    expect(value(sheet, /^Delivery note/)).toBe("DN-9");
    fireEvent.click(within(sheet).getByRole("button", { name: /^Remove this invoice/ }));
    expect(lineNames(sheet)).toEqual([]);
    expect(value(sheet, /^Supplier/)).toBe("s-2");
    expect(value(sheet, /^Delivery note/)).toBe("DN-9");
  });

  test("removing the invoice also takes back the supplier and number it filled in", async () => {
    const sheet = await openReceiveSheet();
    choose(sheet, eInvoice());
    await within(sheet).findByTestId("invoice-filled");
    fireEvent.click(within(sheet).getByRole("button", { name: /^Remove this invoice/ }));
    expect(value(sheet, /^Supplier/)).toBe("");
    expect(value(sheet, /^Delivery note/)).toBe("");
    expect(within(sheet).getByRole("button", { name: "Choose the invoice file" })).toBeTruthy();
  });

  test("a failed search keeps every item, stops searching, and can be checked again", async () => {
    catalog.list.mockResolvedValue({ status: 429, error: {} });
    const sheet = await openReceiveSheet();
    const line = (n: number) => eInvoiceLine({ itemCode: `622000000000${n}` });
    choose(sheet, eInvoice({ invoiceLines: [eInvoiceLine(), ...[1, 2, 3, 4, 5, 6].map(line)] }));
    expect(await within(sheet).findAllByText("This code could not be checked.")).toHaveLength(7);
    expect(catalog.list).toHaveBeenCalledTimes(4);
    catalog.list.mockImplementation(async ({ q }: { q?: string }) =>
      catalogPage(q === CODE ? [oil()] : []),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Check the codes again" }));
    await waitFor(() => expect(lineNames(sheet)).toEqual(["Olive oil"]));
    expect(within(sheet).getAllByText("No active product has this code.")).toHaveLength(6);
  });

  test("an invoice with no known supplier asks for one, in Arabic too", async () => {
    setLocale("ar");
    api.listSuppliers.mockResolvedValue(items([{ ...suppliers()[1] }]));
    mount(`${RECEIPTS}?panel=receipt-new`);
    await screen.findByTestId("receipt-row");
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText("ملف الفاتورة الإلكترونية"), {
      target: { files: [new File([JSON.stringify(eInvoice())], "inv.json")] },
    });
    const filled = await within(sheet).findByTestId("invoice-filled");
    expect(filled.textContent).toContain("مُلئ صنف واحد.");
    expect(filled.textContent).toContain("اختر المورّد. رقمه الضريبي في الفاتورة هو 123456789.");
  });
});

describe("send a refused document again (RTV-79)", () => {
  const WORK_ITEM = "0190f5a2-3b4c-7d8e-9f01-0000000000b1";
  const refused = (resend = true) =>
    receipt({
      posting: {
        status: "rejected",
        reason: "unmapped_item",
        ...(resend ? { resendRef: WORK_ITEM } : {}),
      },
    });
  const sendButton = () =>
    screen.queryByRole("button", { name: "Send to ERPNext again: Nile Foods, 2026-12-09" });
  const answer = (outcome: string) => ({ status: 200, data: { outcome } });

  async function confirmSend() {
    mount(RECEIPTS);
    await screen.findByTestId("receipt-row");
    fireEvent.click(sendButton() as HTMLElement);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("no confirmed ERPNext item mapping");
    expect(repair.repairPosting).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Send again" }));
  }

  test("an owner confirms, one send goes with a key, and the list is read again", async () => {
    role = "owner";
    api.listGoodsReceipts.mockResolvedValue(items([refused()]));
    repair.repairPosting.mockResolvedValue(answer("eligible_again"));
    await confirmSend();
    expect(await screen.findByText(/Sent again/)).toBeTruthy();
    expect(repair.repairPosting).toHaveBeenCalledTimes(1);
    expect(repair.repairPosting).toHaveBeenCalledWith(WORK_ITEM, expect.stringMatching(KEY_SHAPE));
    await waitFor(() => expect(api.listGoodsReceipts).toHaveBeenCalledTimes(2));
  });

  test("still failing says nothing was sent", async () => {
    role = "tenant_admin";
    api.listGoodsReceipts.mockResolvedValue(items([refused()]));
    repair.repairPosting.mockResolvedValue(answer("still_failing"));
    await confirmSend();
    expect(await screen.findByText(/Nothing was sent. Purchase posting is off/)).toBeTruthy();
  });

  test("an unclear answer is retried with the same key", async () => {
    role = "owner";
    api.listGoodsReceipts.mockResolvedValue(items([refused()]));
    repair.repairPosting.mockRejectedValueOnce(new Error("offline"));
    repair.repairPosting.mockResolvedValue(answer("eligible_again"));
    await confirmSend();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Sent again/)).toBeTruthy();
    const [first, second] = repair.repairPosting.mock.calls;
    expect(second).toEqual(first);
  });

  test("a refused return is sent too, and the answer names it", async () => {
    role = "owner";
    api.listSupplierReturns.mockResolvedValue(
      items([{ ...supplierReturn(), posting: { status: "rejected", resendRef: WORK_ITEM } }]),
    );
    repair.repairPosting.mockResolvedValue({
      status: 200,
      data: {
        outcome: "no_op_echo",
        resolvedDocumentRef: '{"doctype":"Purchase Receipt","name":"MAT-PRE-7"}',
      },
    });
    mount(RETURNS);
    const row = await screen.findByTestId("return-row");
    fireEvent.click(within(row).getByRole("button", { name: /^Send to ERPNext again/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Posting this document did not complete.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send again" }));
    const note = await screen.findByText(/already posted to ERPNext as MAT-PRE-7\./);
    expect(note.textContent).toContain("Nile Foods · 2026-12-10");
  });

  test("a 404 says nothing was sent and why it may be", async () => {
    role = "tenant_admin";
    api.listGoodsReceipts.mockResolvedValue(items([refused()]));
    repair.repairPosting.mockResolvedValue({
      status: 404,
      error: { error: { code: "not_found" } },
    });
    await confirmSend();
    expect(await screen.findByText(/a store you do not have access to/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("no button for a store manager, or for a document that cannot be sent", async () => {
    api.listGoodsReceipts.mockResolvedValue(items([refused()]));
    mount(RECEIPTS);
    await screen.findByTestId("receipt-row");
    expect(sendButton()).toBeNull();
    cleanup();
    role = "owner";
    api.listGoodsReceipts.mockResolvedValue(items([refused(false)]));
    mount(RECEIPTS);
    await screen.findByTestId("receipt-row");
    expect(sendButton()).toBeNull();
  });
});
