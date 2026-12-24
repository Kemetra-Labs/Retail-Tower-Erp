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

/**
 * RTV-59 Stock > Purchasing > Orders: shown only while the switch reads on; what is on the way (every
 * page, overdue first) or all orders; a new order; one order with Receive, "Nothing more expected"
 * and Cancel; and receiving against it in the receipt sheet, where bringing more than is left is
 * accepted by the person first, and an unclear answer is sent again with the same key.
 */

const ME = "0190f5a2-3b4c-7d8e-9f01-0000000000c1";
const STORE_A = "0190f5a2-3b4c-7d8e-9f01-00000000000a";
const STORE_B = "0190f5a2-3b4c-7d8e-9f01-00000000000b";
const SUPPLIER = "0190f5a2-3b4c-7d8e-9f01-0000000000d1";
const OIL = "0190f5a2-3b4c-7d8e-9f01-0000000000e1";
const ORDER = "0190f5a2-3b4c-7d8e-9f01-0000000000a1";
const KEY_SHAPE = /^[\x21-\x7E]{16,128}$/;

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: { id: STORE_A, name: "Cairo Festival" },
      active_role_code: "store_manager",
      memberships: [{ tenant_id: "t1", role_code: "store_manager", store_access_kind: "specific" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const api = vi.hoisted(() => ({
  listSuppliers: vi.fn(),
  listGoodsReceipts: vi.fn(),
  createGoodsReceipt: vi.fn(),
  listSupplierReturns: vi.fn(),
}));
vi.mock("@/lib/purchasing-queries", () => api);
const orders = vi.hoisted(() => ({
  getPurchaseOrdersSetting: vi.fn(),
  listPurchaseOrders: vi.fn(),
  getPurchaseOrder: vi.fn(),
  createPurchaseOrder: vi.fn(),
  closePurchaseOrder: vi.fn(),
  cancelPurchaseOrder: vi.fn(),
}));
vi.mock("@/lib/purchase-order-queries", () => orders);
const catalog = { list: vi.fn() };
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => catalog.list(...a),
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const items = <T,>(rows: T[], nextPageToken?: string) => ok({ items: rows, nextPageToken });
const refused = (status: number, code: string, details?: unknown) => ({
  status,
  error: { error: { code, message: "server words", details } },
});

function order(over: Record<string, unknown> = {}) {
  return {
    orderId: ORDER,
    storeId: STORE_A,
    supplierId: SUPPLIER,
    supplierName: "Nile Foods",
    orderDate: "2026-01-05",
    expectedDate: "2026-01-09",
    recordedAt: "2026-01-05T10:00:00Z",
    currencyCode: "EGP",
    status: "partly_received",
    lines: [
      {
        lineRef: "o1",
        tenantProductRef: OIL,
        productName: "Olive oil",
        quantity: "10.0000",
        stockingUnit: "bottle",
        unitCost: "55.50",
        lineCost: "555.00",
        receivedQuantity: "4.0000",
        onTheWayQuantity: "6.0000",
      },
    ],
    totalCost: "555.00",
    endedAt: null,
    erpPosting: "not_sent",
    ...over,
  };
}

const allowed = ["/inventory", "/purchasing"];
function adapter(userId: string): VNextAdapter {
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

function mount(path: string, { client = createQueryClient(), userId = ME } = {}) {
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
      <ShellProvider
        value={{ adapter: adapter(userId), workspaces: [], pickScope: async () => true }}
      >
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

/** An answer the test gives when it is ready. */
function later<T>() {
  let give: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    give = resolve;
  });
  return { promise, give };
}

const ORDER_KEY = ["purchasing", "t1", "order", ORDER];
const OTHER_USER = "0190f5a2-3b4c-7d8e-9f01-0000000000c2";
const ORDERS = "/next/stock/purchasing/orders";

/** Opens the receipt of the order on a page already shown, as Back or Forward would. */
async function mountReceiving(options: Parameters<typeof mount>[1] = {}) {
  const router = mount(ORDERS, options);
  await act(() => router.navigate(`${ORDERS}?panel=order-receive:${ORDER}`));
  return router;
}
const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  setLocale("en");
  for (const fn of [...Object.values(api), ...Object.values(orders), catalog.list]) fn.mockReset();
  api.listSuppliers.mockResolvedValue(
    items([{ supplierId: SUPPLIER, name: "Nile Foods", active: true, version: 1 }]),
  );
  api.listGoodsReceipts.mockResolvedValue(items([]));
  api.listSupplierReturns.mockResolvedValue(items([]));
  orders.getPurchaseOrdersSetting.mockResolvedValue(ok({ enabled: true }));
  orders.listPurchaseOrders.mockResolvedValue(items([order()]));
  orders.getPurchaseOrder.mockResolvedValue(ok(order()));
  catalog.list.mockImplementation(async () =>
    catalogPage([product({ productId: OIL, name: "Olive oil", primarySku: "OIL-1" })]),
  );
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

async function openReceive() {
  mount(`${ORDERS}?panel=order:${ORDER}`);
  fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
  await screen.findByRole("button", { name: "Confirm the receipt" });
  return screen.getByRole("dialog");
}

async function confirmReceipt(sheet: HTMLElement, submit = "Confirm the receipt") {
  fireEvent.click(within(sheet).getByRole("button", { name: submit }));
  fireEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Record the receipt",
    }),
  );
}

describe("orders off", () => {
  test("no Orders section, and receipts read as before", async () => {
    orders.getPurchaseOrdersSetting.mockResolvedValue(ok({ enabled: false }));
    mount("/next/stock/purchasing/receipts");
    expect(await screen.findByText("No goods received at this store yet.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Orders" })).toBeNull();
    expect(orders.listPurchaseOrders).not.toHaveBeenCalled();
  });

  test("a 404 from the setting reads as off, also on the Orders address", async () => {
    orders.getPurchaseOrdersSetting.mockResolvedValue({ status: 404, error: {} });
    mount(ORDERS);
    expect(await screen.findByText(/Purchase orders are not on/)).toBeTruthy();
    expect(screen.queryByTestId("order-switch-error")).toBeNull();
    expect(orders.listPurchaseOrders).not.toHaveBeenCalled();
  });

  test("a setting that could not be read says so and offers to read again", async () => {
    orders.getPurchaseOrdersSetting.mockResolvedValue({ status: 500, error: {} });
    mount("/next/stock/purchasing/receipts");
    expect(await screen.findByTestId("order-switch-error")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Receive goods" })).toBeTruthy();
  });

  test("the return sheet says a return does not reopen an order only while orders are on", async () => {
    mount("/next/stock/purchasing/returns?panel=return-new");
    expect(await screen.findByText(/A return does not reopen a purchase order\./)).toBeTruthy();
    cleanup();
    orders.getPurchaseOrdersSetting.mockResolvedValue(ok({ enabled: false }));
    mount("/next/stock/purchasing/returns?panel=return-new");
    await screen.findByRole("dialog");
    expect(screen.queryByText(/does not reopen/)).toBeNull();
  });
});

describe("the orders list", () => {
  test("reads every page on the way and shows overdue, status and each line", async () => {
    orders.listPurchaseOrders
      .mockResolvedValueOnce(
        items([order({ orderId: "later", expectedDate: null, status: "open" })], "next"),
      )
      .mockResolvedValueOnce(items([order()]));
    mount(ORDERS);
    const rows = await screen.findAllByTestId("order-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Overdue");
    expect(rows[0]?.textContent).toContain("Partly received");
    expect(rows[1]?.textContent).toContain("Not set");
    expect(orders.listPurchaseOrders).toHaveBeenLastCalledWith(STORE_A, {
      view: "on_the_way",
      pageSize: 200,
      pageToken: "next",
    });
    expect(screen.getByTestId("orders-expected").textContent).toBe(
      "2 orders still expected · 1 overdue",
    );
    fireEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: /^Items of/ }));
    const cells = [...screen.getByTestId("order-quantities").querySelectorAll("td")];
    expect(cells.map((c) => c.textContent)).toEqual(["10 bottle", "4 bottle", "6 bottle"]);
    const plain = screen.getByTestId("orders-plain").textContent;
    expect(plain).toContain("are not sent to ERPNext");
    expect(plain).toContain("does not change stock");
    expect(plain).toContain("Nothing more expected");
  });

  test("a failed later page is a failure, never a shorter list or nothing on the way", async () => {
    orders.listPurchaseOrders
      .mockResolvedValueOnce(items([order()], "next"))
      .mockResolvedValue({ status: 500, error: {} });
    mount(ORDERS);
    expect(await screen.findByTestId("purchasing-read-error")).toBeTruthy();
    expect(screen.queryByTestId("order-row")).toBeNull();
    expect(screen.queryByText("Nothing is on the way to this store.")).toBeNull();
  });

  test("all orders page with Load more", async () => {
    mount(ORDERS);
    await screen.findByTestId("order-row");
    orders.listPurchaseOrders.mockResolvedValueOnce(items([order({ status: "closed" })], "more"));
    orders.listPurchaseOrders.mockResolvedValueOnce(items([order({ orderId: "o2" })]));
    fireEvent.click(screen.getByRole("button", { name: "All orders" }));
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await waitFor(() => expect(screen.getAllByTestId("order-row")).toHaveLength(2));
    expect(orders.listPurchaseOrders).toHaveBeenLastCalledWith(STORE_A, { pageToken: "more" });
  });
});

describe("a new order", () => {
  const proposal = {
    storeId: STORE_A,
    storeName: "Cairo Festival",
    productId: OIL,
    productName: "Olive oil",
    quantity: "14.0000",
    unit: "bottle",
  };

  test.each([
    ["its own store", STORE_A, 1],
    ["another store", STORE_B, 0],
  ])("a Reorder suggestion for %s (RTV-86)", async (_which, storeId, lines) => {
    const router = mount(ORDERS);
    await act(() =>
      router.navigate(`${ORDERS}?panel=order-new`, {
        state: { vnextPanelData: { ...proposal, storeId } },
      }),
    );
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).queryAllByDisplayValue("14")).toHaveLength(lines);
    expect(within(sheet).queryAllByDisplayValue("bottle")).toHaveLength(lines);
    expect(orders.createPurchaseOrder).not.toHaveBeenCalled();
  });

  test("checks first, confirms, and resends an unclear one with the same key", async () => {
    orders.createPurchaseOrder.mockResolvedValueOnce({ status: 503 });
    orders.createPurchaseOrder.mockResolvedValue(ok(order(), 201));
    mount(ORDERS);
    fireEvent.click(await screen.findByRole("button", { name: "New order" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the order" }));
    expect(await within(sheet).findByText("Add at least one line.")).toBeTruthy();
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
    fireEvent.change(within(sheet).getByLabelText(/^Expected unit cost/), {
      target: { value: "10" },
    });
    const send = async (label: string) => {
      fireEvent.click(within(sheet).getByRole("button", { name: label }));
      const ask = await screen.findByRole("alertdialog");
      expect(ask.textContent).toContain("not sent to ERPNext");
      fireEvent.click(within(ask).getByRole("button", { name: "Record the order" }));
    };
    await send("Confirm the order");
    expect(await within(sheet).findByText(/No clear answer came back/)).toBeTruthy();
    await send("Send again");
    expect(await screen.findByText("Purchase order recorded.")).toBeTruthy();
    const [[store, body, first], [, , second]] = orders.createPurchaseOrder.mock.calls;
    expect(store).toBe(STORE_A);
    expect(body).toMatchObject({
      supplierId: SUPPLIER,
      lines: [{ tenantProductRef: OIL, quantity: "3", stockingUnit: "bottle", unitCost: "10" }],
    });
    expect(body).not.toHaveProperty("expectedDate");
    expect(first).toMatch(KEY_SHAPE);
    expect(second).toBe(first);
  });
});

describe("one order", () => {
  test("close asks first, says it can't be undone, and Cancel is not offered once received", async () => {
    orders.closePurchaseOrder.mockResolvedValue(ok(order({ status: "closed" })));
    mount(`${ORDERS}?panel=order:${ORDER}`);
    fireEvent.click(await screen.findByRole("button", { name: "Nothing more expected" }));
    expect(screen.queryByRole("button", { name: "Cancel order" })).toBeNull();
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("can't be undone");
    expect(orders.closePurchaseOrder).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Nothing more expected" }));
    expect(await screen.findByText("Purchase order closed.")).toBeTruthy();
    expect(orders.closePurchaseOrder).toHaveBeenCalledWith(ORDER, expect.stringMatching(KEY_SHAPE));
    await waitFor(() => expect(where()).toBe(ORDERS));
  });

  test("an open order can be cancelled; a refusal reads by its code", async () => {
    orders.getPurchaseOrder.mockResolvedValue(ok(order({ status: "open" })));
    orders.cancelPurchaseOrder.mockResolvedValue(refused(422, "order_has_receipts"));
    mount(`${ORDERS}?panel=order:${ORDER}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel order" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("can't be undone");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel order" }));
    expect(await screen.findByText(/so it cannot be cancelled/)).toBeTruthy();
    expect(screen.queryByText(/server words/)).toBeNull();
  });

  test("a finished order offers no action", async () => {
    orders.getPurchaseOrder.mockResolvedValue(ok(order({ status: "received" })));
    mount(`${ORDERS}?panel=order-receive:${ORDER}`);
    expect(await screen.findByText("Not sent to ERPNext")).toBeTruthy();
    for (const name of ["Receive", "Nothing more expected", "Cancel order"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Confirm the receipt" })).toBeNull();
  });

  test("another store's order is not shown", async () => {
    orders.getPurchaseOrder.mockResolvedValue(ok(order({ storeId: STORE_B })));
    mount(`${ORDERS}?panel=order:${ORDER}`);
    expect(await screen.findByTestId("order-read-error")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Receive" })).toBeNull();
  });
});

describe("receiving against an order", () => {
  const exceeds = refused(422, "receipt_exceeds_order", [
    { orderLineRef: "o1", leftQuantity: "6", extraQuantity: "2" },
  ]);

  test("fills the sheet from the order, supplier fixed, and names its line", async () => {
    api.createGoodsReceipt.mockResolvedValue(ok({ receiptId: "r" }, 201));
    const sheet = await openReceive();
    const supplier = within(sheet).getByLabelText(/^Supplier/) as HTMLInputElement;
    expect(supplier.value).toBe("Nile Foods");
    expect(supplier.disabled).toBe(true);
    expect((within(sheet).getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("6");
    expect((within(sheet).getByLabelText(/^Unit cost/) as HTMLInputElement).value).toBe("55.5");
    await confirmReceipt(sheet);
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    const [store, body] = api.createGoodsReceipt.mock.calls[0];
    expect(store).toBe(STORE_A);
    expect(body).toMatchObject({
      supplierId: SUPPLIER,
      purchaseOrderId: ORDER,
      lines: [{ tenantProductRef: OIL, orderLineRef: "o1", quantity: "6", unitCost: "55.5" }],
    });
    expect(body.lines[0]).not.toHaveProperty("acceptedExtraQuantity");
  });

  test("more than is left: shows what is left and extra, then resends it accepted, new key", async () => {
    api.createGoodsReceipt.mockResolvedValueOnce(exceeds);
    api.createGoodsReceipt.mockResolvedValue(ok({ receiptId: "r" }, 201));
    const sheet = await openReceive();
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "8" } });
    await confirmReceipt(sheet);
    const extra = await screen.findByTestId("order-extra");
    expect(extra.textContent).toBe("Olive oil: Left on the order 6 bottle, extra 2 bottle.");
    expect(api.createGoodsReceipt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Accept the extra and record" }));
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    const [[, , first], [, body, second]] = api.createGoodsReceipt.mock.calls;
    expect(body.lines[0].acceptedExtraQuantity).toBe("2");
    expect(second).not.toBe(first);
  });

  test("going back records nothing more and keeps the figures on the line", async () => {
    api.createGoodsReceipt.mockResolvedValue(exceeds);
    const sheet = await openReceive();
    await confirmReceipt(sheet);
    await screen.findByTestId("order-extra");
    const ask = screen.getByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Go back" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(sheet).getByText(/Left on the order/).textContent).toContain("extra");
    expect(api.createGoodsReceipt).toHaveBeenCalledTimes(1);
  });

  test("an unclear answer after accepting replays the accepted body with its key", async () => {
    api.createGoodsReceipt.mockResolvedValueOnce(exceeds);
    api.createGoodsReceipt.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.createGoodsReceipt.mockResolvedValue(ok({ receiptId: "r" }, 201));
    const sheet = await openReceive();
    await confirmReceipt(sheet);
    fireEvent.click(await screen.findByRole("button", { name: "Accept the extra and record" }));
    expect(await within(sheet).findByText(/No clear answer came back/)).toBeTruthy();
    await confirmReceipt(sheet, "Send again");
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    const [, [, body, key], [, again, sameKey]] = api.createGoodsReceipt.mock.calls;
    expect(again).toEqual(body);
    expect(sameKey).toBe(key);
  });

  test("after an unclear answer the sheet opens again as it was sent; a change is a new key", async () => {
    api.createGoodsReceipt.mockResolvedValue({ status: 503 });
    mount(`${ORDERS}?panel=order:${ORDER}`);
    const open = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
      await screen.findByRole("button", { name: /Confirm the receipt|Send again/ });
      return screen.getByRole("dialog");
    };
    let sheet = await open();
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "5" } });
    await confirmReceipt(sheet);
    await within(sheet).findByText(/No clear answer came back/);
    // Closing a typed sheet asks first; discarding drops the form, not the held send.
    fireEvent.click(
      within(sheet).getAllByRole("button", { name: /^(Cancel|Close)$/ })[0] as HTMLElement,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Send again" })).toBeNull());
    sheet = await open();
    expect((within(sheet).getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("5");
    expect(within(sheet).getByText(/An earlier try to record this receipt/)).toBeTruthy();
    await confirmReceipt(sheet);
    await waitFor(() => expect(api.createGoodsReceipt).toHaveBeenCalledTimes(2));
    await within(sheet).findByText(/No clear answer came back/);
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "4" } });
    await confirmReceipt(sheet, "Send again");
    await waitFor(() => expect(api.createGoodsReceipt).toHaveBeenCalledTimes(3));
    const [a, b, c] = api.createGoodsReceipt.mock.calls;
    expect(b?.[2]).toBe(a?.[2]);
    expect(c?.[2]).not.toBe(a?.[2]);
  });

  test("an ordered product removed and added again keeps its order line", async () => {
    api.createGoodsReceipt.mockResolvedValue(ok({ receiptId: "r" }, 201));
    const sheet = await openReceive();
    fireEvent.click(within(sheet).getByRole("button", { name: "Remove Olive oil" }));
    fireEvent.change(within(sheet).getByLabelText("Find a product to add"), {
      target: { value: "oil" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Search" }));
    fireEvent.click(await within(sheet).findByRole("button", { name: "Add Olive oil" }));
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "1" } });
    await confirmReceipt(sheet);
    await waitFor(() => expect(api.createGoodsReceipt).toHaveBeenCalled());
    expect(api.createGoodsReceipt.mock.calls[0][1].lines[0]).toMatchObject({
      orderLineRef: "o1",
      stockingUnit: "bottle",
    });
  });
});

describe("one delivery is never recorded twice", () => {
  test("a slow send that succeeds after leaving and coming back closes the sheet", async () => {
    const first = later<unknown>();
    api.createGoodsReceipt.mockReturnValueOnce(first.promise);
    api.createGoodsReceipt.mockResolvedValue(ok({ receiptId: "r2" }, 201));
    const router = mount(`${ORDERS}?panel=order:${ORDER}`);
    fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
    await screen.findByRole("button", { name: "Confirm the receipt" });
    await confirmReceipt(screen.getByRole("dialog"));
    await act(() => router.navigate("/next/stock/purchasing/receipts"));
    await act(() => router.navigate(`${ORDERS}?panel=order-receive:${ORDER}`));
    expect(await screen.findByText(/An earlier try to record this receipt/)).toBeTruthy();
    await act(async () => first.give(ok({ receiptId: "r1" }, 201)));
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Send again|Confirm the receipt/ })).toBeNull(),
    );
    expect(where()).not.toContain("order-receive");
    expect(api.createGoodsReceipt).toHaveBeenCalledTimes(1);
  });

  test("a slow send answered with too much, after leaving, still asks about the extra", async () => {
    const first = later<unknown>();
    api.createGoodsReceipt.mockReturnValueOnce(first.promise);
    const router = mount(`${ORDERS}?panel=order:${ORDER}`);
    fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
    await screen.findByRole("button", { name: "Confirm the receipt" });
    const sheet = screen.getByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "8" } });
    await confirmReceipt(sheet);
    await act(() => router.navigate("/next/stock/purchasing/receipts"));
    await act(() => router.navigate(`${ORDERS}?panel=order-receive:${ORDER}`));
    await screen.findByText(/An earlier try to record this receipt/);
    const details = [{ orderLineRef: "o1", leftQuantity: "6", extraQuantity: "2" }];
    await act(async () => first.give(refused(422, "receipt_exceeds_order", details)));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });

  test("a send answered after Back leaves the order that is open now alone", async () => {
    const first = later<unknown>();
    api.createGoodsReceipt.mockReturnValueOnce(first.promise);
    const router = mount(`${ORDERS}?panel=order:${ORDER}`);
    fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
    await screen.findByRole("button", { name: "Confirm the receipt" });
    await confirmReceipt(screen.getByRole("dialog"));
    await act(() => router.navigate(-1));
    await screen.findByRole("button", { name: "Receive" });
    await act(async () => first.give(ok({ receiptId: "r1" }, 201)));
    expect(await screen.findByText("Goods receipt recorded.")).toBeTruthy();
    expect(where()).toContain(`order%3A${ORDER}`);
    expect(screen.getByRole("button", { name: "Receive" })).toBeTruthy();
  });

  test("the resumed note goes once the form differs or the resend is refused", async () => {
    api.createGoodsReceipt.mockResolvedValueOnce({ status: 503 });
    api.createGoodsReceipt.mockResolvedValue(refused(422, "order_not_open"));
    const client = createQueryClient();
    await mountReceiving({ client });
    await screen.findByRole("button", { name: "Confirm the receipt" });
    await confirmReceipt(screen.getByRole("dialog"));
    await screen.findByText(/No clear answer came back/);
    cleanup();
    await mountReceiving({ client });
    const note = /An earlier try to record this receipt/;
    expect(await screen.findByText(note)).toBeTruthy();
    const sheet = screen.getByRole("dialog");
    const quantity = within(sheet).getByLabelText(/^Quantity/);
    fireEvent.change(quantity, { target: { value: "2" } });
    expect(screen.queryByText(note)).toBeNull();
    fireEvent.change(quantity, { target: { value: "6" } });
    expect(screen.getByText(note)).toBeTruthy();
    await confirmReceipt(sheet);
    expect(await within(sheet).findByTestId("purchasing-outcome")).toBeTruthy();
    expect(screen.queryByText(note)).toBeNull();
  });

  test("another person on the same tab does not get an unclear receipt", async () => {
    api.createGoodsReceipt.mockResolvedValue({ status: 503 });
    const client = createQueryClient();
    await mountReceiving({ client });
    await screen.findByRole("button", { name: "Confirm the receipt" });
    const sheet = screen.getByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "5" } });
    await confirmReceipt(sheet);
    await within(sheet).findByText(/No clear answer came back/);
    cleanup();
    await mountReceiving({ client, userId: OTHER_USER });
    await screen.findByRole("button", { name: "Confirm the receipt" });
    expect((screen.getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("6");
    expect(screen.queryByText(/An earlier try to record this receipt/)).toBeNull();
  });

  test.each([
    ["Nothing more expected", "closePurchaseOrder"],
    ["Cancel order", "cancelPurchaseOrder"],
  ] as const)("another person does not get the unclear answer of %s", async (name, call) => {
    orders.getPurchaseOrder.mockResolvedValue(ok(order({ status: "open" })));
    const first = later<unknown>();
    orders[call].mockReturnValueOnce(first.promise);
    const client = createQueryClient();
    mount(`${ORDERS}?panel=order:${ORDER}`, { client });
    fireEvent.click(await screen.findByRole("button", { name }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name }));
    cleanup();
    await act(async () => first.give({ status: 503 }));
    mount(ORDERS, { client, userId: OTHER_USER });
    fireEvent.click(await screen.findByRole("button", { name: /^Open the order from/ }));
    await screen.findByRole("button", { name });
    expect(screen.queryByTestId("purchasing-outcome")).toBeNull();
  });

  test("another person does not get the unclear answer of a new order", async () => {
    const first = later<unknown>();
    orders.createPurchaseOrder.mockReturnValueOnce(first.promise);
    const client = createQueryClient();
    mount(`${ORDERS}?panel=order-new`, { client });
    const sheet = await screen.findByRole("dialog");
    await within(sheet).findByRole("option", { name: "Nile Foods" });
    fireEvent.change(within(sheet).getByLabelText(/^Supplier/), { target: { value: SUPPLIER } });
    fireEvent.change(within(sheet).getByLabelText("Find a product to add"), {
      target: { value: "oil" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Search" }));
    fireEvent.click(await within(sheet).findByRole("button", { name: "Add Olive oil" }));
    for (const [label, value] of [
      [/^Quantity/, "3"],
      [/^Stocking unit/, "bottle"],
      [/^Expected unit cost/, "10"],
    ] as const) {
      fireEvent.change(within(sheet).getByLabelText(label), { target: { value } });
    }
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm the order" }));
    fireEvent.click(await screen.findByRole("button", { name: "Record the order" }));
    cleanup();
    await act(async () => first.give({ status: 503 }));
    mount(ORDERS, { client, userId: OTHER_USER });
    fireEvent.click(await screen.findByRole("button", { name: "New order" }));
    await screen.findByRole("button", { name: "Confirm the order" });
    expect(screen.queryByTestId("purchasing-outcome")).toBeNull();
  });
});

describe("an order that could not be read again", () => {
  test.each([500, 404])(
    "a %i on the re-read is said, and nothing is offered until it reads",
    async (status) => {
      const client = createQueryClient();
      mount(`${ORDERS}?panel=order:${ORDER}`, { client });
      await screen.findByRole("button", { name: "Receive" });
      orders.getPurchaseOrder.mockResolvedValue({ status, error: {} });
      await act(() => client.invalidateQueries({ queryKey: ORDER_KEY }));
      const line = await screen.findByTestId("order-stale");
      const actions = () =>
        ["Receive", "Nothing more expected"].map(
          (name) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
        );
      expect(actions()).toEqual([true, true]);
      orders.getPurchaseOrder.mockResolvedValue(ok(order({ status: "open" })));
      fireEvent.click(within(line).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByTestId("order-stale")).toBeNull());
      expect(actions()).toEqual([false, false]);
      expect(
        (screen.getByRole("button", { name: "Cancel order" }) as HTMLButtonElement).disabled,
      ).toBe(false);
    },
  );

  test("Cancel is disabled too, and an open confirm goes", async () => {
    orders.getPurchaseOrder.mockResolvedValue(ok(order({ status: "open" })));
    const client = createQueryClient();
    mount(`${ORDERS}?panel=order:${ORDER}`, { client });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel order" }));
    await screen.findByRole("alertdialog");
    orders.getPurchaseOrder.mockResolvedValue({ status: 500, error: {} });
    await act(() => client.invalidateQueries({ queryKey: ORDER_KEY }));
    await screen.findByTestId("order-stale");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Cancel order" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("Receive reads the order again before filling", () => {
  const stale = () =>
    order({
      lines: [{ ...order().lines[0], receivedQuantity: "1", onTheWayQuantity: "9.0000" }],
    });

  test("an old cached order is not what fills the sheet", async () => {
    const read = later<unknown>();
    orders.getPurchaseOrder.mockReturnValue(read.promise);
    const client = createQueryClient();
    client.setQueryData(ORDER_KEY, stale());
    await mountReceiving({ client });
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Confirm the receipt" })).toBeNull();
    await act(async () => read.give(ok(order())));
    await screen.findByRole("button", { name: "Confirm the receipt" });
    expect((screen.getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("6");
  });

  test("a failed read is shown with Retry, then fills", async () => {
    orders.getPurchaseOrder.mockResolvedValue({ status: 500, error: {} });
    const client = createQueryClient();
    client.setQueryData(ORDER_KEY, stale());
    await mountReceiving({ client });
    const failed = await screen.findByTestId("order-read-error");
    expect(screen.queryByRole("button", { name: "Confirm the receipt" })).toBeNull();
    orders.getPurchaseOrder.mockResolvedValue(ok(order()));
    fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Confirm the receipt" });
    expect((screen.getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("6");
  });

  test("an unclear receipt opens as sent even when the order cannot be read again", async () => {
    api.createGoodsReceipt.mockResolvedValue({ status: 503 });
    const client = createQueryClient();
    await mountReceiving({ client });
    await screen.findByRole("button", { name: "Confirm the receipt" });
    const sheet = screen.getByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "5" } });
    await confirmReceipt(sheet);
    await within(sheet).findByText(/No clear answer came back/);
    cleanup();
    orders.getPurchaseOrder.mockResolvedValue({ status: 500, error: {} });
    await mountReceiving({ client });
    expect(await screen.findByText(/An earlier try to record this receipt/)).toBeTruthy();
    expect((screen.getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("5");
  });
});

describe("the sheets", () => {
  test("after each receipt the order comes back, and it still closes", async () => {
    api.createGoodsReceipt.mockResolvedValue(ok({ receiptId: "r1" }, 201));
    mount(`${ORDERS}?panel=order:${ORDER}`);
    for (const times of [1, 2]) {
      fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
      await screen.findByRole("button", { name: "Confirm the receipt" });
      await confirmReceipt(screen.getByRole("dialog"));
      await waitFor(() => expect(api.createGoodsReceipt).toHaveBeenCalledTimes(times));
      await waitFor(() => expect(where()).not.toContain("order-receive"));
    }
    await screen.findByRole("button", { name: "Receive" });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(where()).toBe(ORDERS));
  });

  test("Receive puts focus in the receipt sheet, on the first quantity", async () => {
    mount(ORDERS);
    fireEvent.click(await screen.findByRole("button", { name: /^Open the order from/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Receive" }));
    await screen.findByRole("button", { name: "Confirm the receipt" });
    await waitFor(() => expect(where()).toContain("order-receive"));
    expect(document.activeElement).toBe(screen.getByLabelText(/^Quantity/));
  });

  test("the left and extra figures go once the quantity is changed", async () => {
    api.createGoodsReceipt.mockResolvedValue(
      refused(422, "receipt_exceeds_order", [
        { orderLineRef: "o1", leftQuantity: "6", extraQuantity: "2" },
      ]),
    );
    const sheet = await openReceive();
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "8" } });
    await confirmReceipt(sheet);
    await screen.findByTestId("order-extra");
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Go back" }),
    );
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "3" } });
    expect(within(sheet).getByText(/Left on the order/).textContent).toBe(
      "Left on the order: 6 bottle",
    );
    fireEvent.change(within(sheet).getByLabelText(/^Quantity/), { target: { value: "8" } });
    expect(within(sheet).getByText(/Left on the order/).textContent).toContain("extra 2 bottle");
  });

  test("a status this version does not know is said as unknown", async () => {
    orders.listPurchaseOrders.mockResolvedValue(items([order({ status: "on_hold" })]));
    mount(ORDERS);
    expect((await screen.findByTestId("order-row")).textContent).toContain("Unknown status");
  });
});

describe("Arabic", () => {
  test("the button that accepts the extra", async () => {
    setLocale("ar");
    api.createGoodsReceipt.mockResolvedValue(
      refused(422, "receipt_exceeds_order", [
        { orderLineRef: "o1", leftQuantity: "6", extraQuantity: "2" },
      ]),
    );
    mount(`${ORDERS}?panel=order-receive:${ORDER}`);
    const sheet = await screen.findByRole("dialog", { name: /استلام/ });
    fireEvent.click(await within(sheet).findByRole("button", { name: /تأكيد الاستلام/ }));
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(ask.querySelectorAll("button")[1] as HTMLElement);
    expect(
      await screen.findByRole("button", { name: "الموافقة على الزيادة وتسجيل الاستلام" }),
    ).toBeTruthy();
  });

  test("the list, the plain statements and the close confirm", async () => {
    setLocale("ar");
    mount(ORDERS);
    expect(await screen.findByRole("link", { name: "أوامر الشراء" })).toBeTruthy();
    const row = await screen.findByTestId("order-row");
    expect(row.textContent).toContain("متأخر");
    expect(row.textContent).toContain("استُلم جزئيًا");
    expect(screen.getByTestId("orders-plain").textContent).toContain("ولا تُرسل إلى ERPNext");
    fireEvent.click(within(row).getByRole("button", { name: /^فتح أمر الشراء/ }));
    fireEvent.click(await screen.findByRole("button", { name: "لا ننتظر المزيد" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain(
      "لا يمكن التراجع عن ذلك",
    );
  });
});
