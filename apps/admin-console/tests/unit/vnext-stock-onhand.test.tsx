import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import { stockCopyFor } from "@/next/stock/copy";
import { isFetchingStock } from "@/next/stock/useStockReads";
import type { ScopeStores, VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/** RT-1806 S-B1 (D3): VNext Stock › On hand, a store's stock locations and movement ledger. */
const STORE = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const P1 = "44444444-4444-4444-8444-444444444444";
const P2 = "55555555-5555-4555-8555-555555555555";
const LOC = "66666666-6666-4666-8666-666666666666";

let role = "owner";
let activeStore: { id: string; name: string } | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const inv = { movements: vi.fn(), locations: vi.fn(), onHand: vi.fn(), tracking: vi.fn() };
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  listStoreMovements: (...a: unknown[]) => inv.movements(...a),
  listStockLocations: (...a: unknown[]) => inv.locations(...a),
  getOnHand: (...a: unknown[]) => inv.onHand(...a),
  listTrackingIdentities: (...a: unknown[]) => inv.tracking(...a),
}));
const productRead = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleGetCatalogProduct: (...a: unknown[]) => productRead(...a),
}));
const countsRead = vi.fn();
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  getCountSessionsSetting: (...a: unknown[]) => countsRead(...a),
}));

const movement = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  storeId: STORE,
  movementType: "inbound",
  tenantProductRef: P1,
  quantity: "12.5000",
  stockingUnit: "Nos",
  stockLocationId: LOC,
  inventoryStatus: "sellable",
  reason: "Supplier delivery",
  integrationState: "confirmed",
  occurredAt: "2026-12-10T09:30:00Z",
  ...over,
});
const location = (over: Record<string, unknown> = {}) => ({
  id: LOC,
  storeId: STORE,
  name: "Front shelf",
  code: "FRONT",
  kind: "primary",
  isActive: true,
  ...over,
});

const onHand = (over: Record<string, unknown> = {}) => ({
  storeId: STORE,
  productId: P1,
  quantity: "15.0000",
  stockingUnit: "bottle",
  negativeBalance: false,
  sellableQuantity: "12.0000",
  statusQuantities: [
    { inventoryStatus: "sellable", quantity: "12.0000" },
    { inventoryStatus: "damaged", quantity: "3.0000" },
  ],
  availability: {
    asOf: "2026-12-10T09:30:00Z",
    primaryLocationId: LOC,
    primarySellable: "12.0000",
    expiredTrackedSellable: "0.0000",
    activeReserved: "2.0000",
    safetyProtection: "1.0000",
    availableToSell: "9.0000",
    inTransitInbound: "4.0000",
    inTransitOutbound: "0.0000",
    onOrder: null,
  },
  ...over,
});

let stores: ScopeStores;
const adapter = (allowed: string[]): VNextAdapter => ({
  userId: "u1",
  userName: "S",
  userInitial: "S",
  roleLabel: "",
  tenantName: "Delta",
  scope: activeStore
    ? {
        storeId: activeStore.id,
        storeName: activeStore.name,
        kind: "store",
        limited: false,
        accessCount: null,
      }
    : { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
  allowedPaths: new Set(allowed),
  destinations: [],
  useStores: () => stores,
  changeScope: async () => true,
  signOut: async () => {},
  supportBar: null,
  banners: null,
  renderSurface: (s) => s,
  salesAsk: null,
  stockAsk: (page) => <p data-testid="stock-ask">{JSON.stringify(page)}</p>,
});

function mount(path: string, allowed: string[] = ["/inventory"], client = createQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapter(allowed), workspaces: [], pickScope: async () => true }}
        >
          <Routes>
            <Route path="/next/stock/:view?/:item?/:sub?" element={<StockPage />} />
          </Routes>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setLocale("en");
  role = "owner";
  activeStore = null;
  stores = {
    rows: [
      { id: STORE, name: "Maadi" },
      { id: OTHER, name: "Zamalek" },
    ],
    state: "ready",
    retry: () => {},
  };
  inv.movements.mockReset().mockResolvedValue({
    status: 200,
    data: { items: [movement(), movement({ id: "m2", tenantProductRef: null })], nextCursor: null },
  });
  inv.onHand.mockReset().mockResolvedValue({ status: 200, data: onHand() });
  inv.tracking.mockReset().mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: "tr1",
          kind: "batch",
          code: "LOT-7",
          expiryDate: "2027-03-01",
          manufacturedOn: null,
        },
      ],
      nextCursor: null,
    },
  });
  inv.locations.mockReset().mockResolvedValue({
    status: 200,
    data: { items: [location(), location({ id: "l2", name: "Back room", isActive: false })] },
  });
  productRead
    .mockReset()
    .mockResolvedValue({ status: 200, data: { summary: { name: "Olive oil 1L" } } });
  countsRead.mockReset().mockResolvedValue({ status: 200, data: { enabled: false } });
});
afterEach(cleanup);

describe("the On hand tab", () => {
  test("is offered to the inventory roles where the shell offers the classic inventory", async () => {
    mount("/next/stock/low");
    expect(await screen.findByRole("link", { name: "On hand" })).toBeTruthy();
  });
  test("is not offered without the classic inventory screens", () => {
    mount("/next/stock/low", []);
    expect(screen.queryByRole("link", { name: "On hand" })).toBeNull();
  });
  test("a role without inventory reads is told so and nothing is read", () => {
    role = "cashier";
    mount(`/next/stock/onhand/${STORE}`);
    expect(screen.getByText(stockCopyFor("en").noAccessTitle)).toBeTruthy();
    expect(inv.movements).not.toHaveBeenCalled();
    expect(inv.locations).not.toHaveBeenCalled();
  });
});

describe("the store list", () => {
  test("lists the stores in scope, each opening its stock", async () => {
    mount("/next/stock/onhand");
    const link = await screen.findByRole("link", { name: /Maadi/ });
    expect(link.getAttribute("href")).toBe(`/next/stock/onhand/${STORE}`);
    expect(screen.getByRole("link", { name: /Zamalek/ })).toBeTruthy();
  });
  test("with an active store only that store is offered", async () => {
    role = "store_manager";
    activeStore = { id: OTHER, name: "Zamalek" };
    mount("/next/stock/onhand");
    expect(await screen.findByRole("link", { name: /Zamalek/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Maadi/ })).toBeNull();
  });
});

describe("one store", () => {
  test("shows the locations with their counts and the ledger as served", async () => {
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(screen.getByText("Maadi", { selector: ".d-onhand-title bdi" })).toBeTruthy();
    expect(screen.getByText(/ERPNext book stock is under Differences/)).toBeTruthy();
    expect(screen.getByText("Front shelf", { selector: "th bdi" })).toBeTruthy();
    expect(screen.getByText("2 locations, 1 active")).toBeTruthy();
    expect(screen.getAllByText("12.5").length).toBe(2);
    expect(screen.getByText("No product")).toBeTruthy();
    expect(screen.getAllByText("Confirmed by ERPNext").length).toBe(2);
    expect(inv.movements).toHaveBeenCalledWith(STORE, {});
    // One catalog read per distinct product, never per row.
    expect(productRead).toHaveBeenCalledTimes(1);
    const product = screen.getByRole("link", { name: "Olive oil 1L" });
    expect(product.getAttribute("href")).toBe(`/next/stock/onhand/${STORE}/${P1}`);
  });
  test("a product whose name cannot be read is unnamed, never an error", async () => {
    productRead.mockResolvedValue({ status: 403 });
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText(/Unnamed product/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  test("the ERP posting state is shown only to the system-detail roles", async () => {
    role = "store_manager";
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(screen.queryByText("Confirmed by ERPNext")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "ERPNext state" })).toBeNull();
  });
  test("Load more reads the next page and a failed page keeps the rows", async () => {
    inv.movements
      .mockResolvedValueOnce({ status: 200, data: { items: [movement()], nextCursor: "c2" } })
      .mockResolvedValueOnce({ status: 500, error: { code: "x" } })
      .mockResolvedValueOnce({
        status: 200,
        data: { items: [movement({ id: "m3", tenantProductRef: P2 })], nextCursor: null },
      });
    mount(`/next/stock/onhand/${STORE}`);
    fireEvent.click(await screen.findByRole("button", { name: "Load older movements" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(inv.movements).toHaveBeenLastCalledWith(STORE, { cursor: "c2" });
    expect(screen.getByText("Olive oil 1L")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(inv.movements).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Load older/ })).toBeNull());
  });
  test("a store the server does not disclose reads as not available", async () => {
    inv.movements.mockResolvedValue({ status: 404 });
    inv.locations.mockResolvedValue({ status: 404 });
    mount(`/next/stock/onhand/${STORE}`);
    expect((await screen.findAllByText("This store is not available.")).length).toBe(2);
  });
  test("a 403 and a 429 say so in the classic words", async () => {
    inv.movements.mockResolvedValue({ status: 429, retryAfter: 30 });
    inv.locations.mockResolvedValue({ status: 403 });
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText(/This section is not available to your role/)).toBeTruthy();
    expect(await screen.findByText(/Too many requests/)).toBeTruthy();
  });
  test("a failed locations read leaves the ledger standing", async () => {
    inv.locations.mockResolvedValue({ status: 500 });
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(await screen.findByText(/Stock locations could not be loaded/)).toBeTruthy();
  });
  test("a malformed or out-of-scope store id is never sent", async () => {
    mount("/next/stock/onhand/not-a-uuid");
    expect(await screen.findByText("Store not found")).toBeTruthy();
    cleanup();
    mount("/next/stock/onhand/77777777-7777-4777-8777-777777777777");
    expect(await screen.findByText("Store not found")).toBeTruthy();
    expect(inv.movements).not.toHaveBeenCalled();
  });
  test("another store than the active one says so; the counts link follows the counts access", async () => {
    role = "store_manager";
    activeStore = { id: OTHER, name: "Zamalek" };
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText(/This is not your active store/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Stock counts for this store" })).toBeTruthy();
  });
  test("Arabic", async () => {
    setLocale("ar");
    mount(`/next/stock/onhand/${STORE}`);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(screen.getByRole("link", { name: "المخزون الحالي" })).toBeTruthy();
    expect(screen.getByText("المواقع: 2، النشطة: 1")).toBeTruthy();
  });
});

describe("Refresh", () => {
  test("a failed re-read of an empty ledger says so, never 'no movements'", async () => {
    inv.movements.mockResolvedValue({ status: 200, data: { items: [], nextCursor: null } });
    const client = createQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/next/stock/onhand/${STORE}`]}>
          <ShellProvider
            value={{
              adapter: adapter(["/inventory"]),
              workspaces: [],
              pickScope: async () => true,
            }}
          >
            <Routes>
              <Route path="/next/stock/:view?/:item?/:sub?" element={<StockPage />} />
            </Routes>
          </ShellProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("No stock movements at this store yet.")).toBeTruthy();
    inv.movements.mockResolvedValue({ status: 500 });
    await client.refetchQueries({ predicate: (q) => isFetchingStock(q.queryKey) });
    expect(await screen.findByText(/Stock movements could not be loaded/)).toBeTruthy();
    expect(screen.queryByText("No stock movements at this store yet.")).toBeNull();
  });

  test("re-reads the On hand view: ledger, locations, on-hand and tracking", () => {
    const k = (part: string) => ["inventory", "t1", null, part, STORE];
    expect(isFetchingStock(k("movements"))).toBe(true);
    expect(isFetchingStock(k("locations"))).toBe(true);
    expect(isFetchingStock(k("on-hand"))).toBe(true);
    expect(isFetchingStock(k("tracking"))).toBe(true);
    expect(isFetchingStock(k("other"))).toBe(false);
  });
});

describe("one product at one store (S-B2)", () => {
  const PATH = `/next/stock/onhand/${STORE}/${P1}`;
  test("shows the figures as served, the insight and the stock quantities", async () => {
    stores = { ...stores, rows: [{ id: STORE, name: "Maadi", timezone: "Africa/Cairo" }] };
    mount(PATH, ["/inventory", "/tracking"]);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(inv.onHand).toHaveBeenCalledWith(STORE, P1);
    expect(screen.getByTestId("onhand-fact-physical").textContent).toContain("15");
    expect(screen.getByTestId("onhand-fact-sellable").textContent).toContain("12");
    expect(screen.getByText(/Stock also sits in other statuses/)).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "Damaged" })).toBeTruthy();
    expect(screen.getByTestId("onhand-ats").textContent).toContain("9");
    expect(screen.getByTestId("onhand-on-order").textContent).toBe("Not available yet");
    // The as-of time is the store's own (Cairo is UTC+2): 09:30Z reads 11:30.
    expect(screen.getByText(/As of .*11:30/)).toBeTruthy();
    expect(screen.queryByText(/your time zone/)).toBeNull();
    // Owner: ERP Book is labelled and linked, never numbered; tracking is read.
    expect(screen.getByRole("link", { name: /ERPNext snapshot/ }).getAttribute("href")).toBe(
      `/next/stock/diff/${STORE}`,
    );
    const lot = await screen.findByRole("link", { name: "LOT-7" });
    expect(lot.getAttribute("href")).toBe(`/tracking/identities/tr1?store=${STORE}`);
    expect(screen.getByRole("link", { name: /classic console/ }).getAttribute("href")).toBe(
      `/inventory/stores/${STORE}/products/${P1}`,
    );
  });
  test("a store without a time zone names the viewer's", async () => {
    mount(PATH);
    expect(await screen.findByText(/your time zone/)).toBeTruthy();
  });
  test("a negative balance and a negative available-to-sell are warned, as served", async () => {
    inv.onHand.mockResolvedValue({
      status: 200,
      data: onHand({
        quantity: "-2.0000",
        negativeBalance: true,
        availability: { ...onHand().availability, availableToSell: "-3.0000" },
      }),
    });
    mount(PATH);
    expect(await screen.findByText(/On-hand is below zero/)).toBeTruthy();
    expect(screen.getByText(/Available to sell is below zero/)).toBeTruthy();
    expect(screen.getByTestId("onhand-fact-physical").textContent).toContain("-2");
    expect(screen.queryByText(/Stock also sits/)).toBeNull();
  });
  test("an answer without availability leaves available-to-sell unknown, never zero", async () => {
    inv.onHand.mockResolvedValue({ status: 200, data: onHand({ availability: undefined }) });
    mount(PATH);
    expect(await screen.findByTestId("onhand-ats-unknown")).toBeTruthy();
  });
  test("a failed read is unknown with a retry, and no figure is drawn", async () => {
    inv.onHand.mockResolvedValue({ status: 500 });
    mount(PATH);
    expect(await screen.findByText(/On-hand could not be loaded/)).toBeTruthy();
    expect(screen.getByTestId("onhand-physical").textContent).toContain("Unknown");
    expect(screen.queryByTestId("onhand-fact-physical")).toBeNull();
  });
  test("a store manager sees no ERP Book and reads no tracking", async () => {
    role = "store_manager";
    mount(PATH);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(screen.queryByText(/ERP Book/)).toBeNull();
    expect(inv.tracking).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: /classic console/ })).toBeTruthy();
  });
  test("a refused tracking read leaves the section out", async () => {
    inv.tracking.mockResolvedValue({ status: 403 });
    mount(PATH);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    await waitFor(() => expect(inv.tracking).toHaveBeenCalled());
    expect(screen.queryByText("Batches and serials")).toBeNull();
  });
  test("without the classic tracking screen the lot code is not a link", async () => {
    mount(PATH);
    expect(await screen.findByText("LOT-7")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "LOT-7" })).toBeNull();
  });
  test("a store zone the browser does not know falls back to the viewer's, and says so", async () => {
    stores = { ...stores, rows: [{ id: STORE, name: "Maadi", timezone: "Not/AZone" }] };
    mount(PATH);
    expect(await screen.findByText(/your time zone/)).toBeTruthy();
  });
  test("the product name is a heading, and 'Unnamed' is never shown while the name loads", async () => {
    let answer: (v: unknown) => void = () => {};
    productRead.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(PATH);
    expect(await screen.findByTestId("onhand-fact-physical")).toBeTruthy();
    expect(screen.queryByText(/Unnamed product/)).toBeNull();
    answer({ status: 200, data: { summary: { name: "Olive oil 1L" } } });
    expect(await screen.findByRole("heading", { name: "Olive oil 1L" })).toBeTruthy();
  });
  test("a failed re-read hides the summary and insight and offers a retry", async () => {
    const client = createQueryClient();
    mount(PATH, ["/inventory"], client);
    expect(await screen.findByTestId("onhand-fact-physical")).toBeTruthy();
    expect(screen.getByText(/Stock also sits in other statuses/)).toBeTruthy();
    inv.onHand.mockResolvedValue({ status: 500 });
    await client.refetchQueries({ predicate: (q) => isFetchingStock(q.queryKey) });
    expect(await screen.findByText(/On-hand could not be loaded/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByTestId("onhand-fact-physical")).toBeNull();
    expect(screen.queryByText(/Stock also sits in other statuses/)).toBeNull();
  });
  test("a store outside the scope is not found, and its product is never read", async () => {
    const outside = "44444444-4444-4444-8444-444444444444";
    mount(`/next/stock/onhand/${outside}/${P1}`);
    expect(await screen.findByText("Store not found")).toBeTruthy();
    expect(inv.onHand).not.toHaveBeenCalled();
  });
  test("a malformed product id is never sent", async () => {
    mount(`/next/stock/onhand/${STORE}/not-a-uuid`);
    expect(await screen.findByText("This product is not available at this store.")).toBeTruthy();
    expect(inv.onHand).not.toHaveBeenCalled();
  });
  test("another store than the active one says so", async () => {
    role = "store_manager";
    activeStore = { id: OTHER, name: "Zamalek" };
    mount(PATH);
    expect(await screen.findByText(/This is not your active store/)).toBeTruthy();
  });
  test("Arabic", async () => {
    setLocale("ar");
    mount(PATH);
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(screen.getByRole("link", { name: /الواجهة الكلاسيكية/ })).toBeTruthy();
    expect(screen.getByText(/بتوقيتك/)).toBeTruthy();
  });
});

describe("RTV-64: the stock Ask slot", () => {
  const asked = () => {
    const slot = screen.queryByTestId("stock-ask");
    return slot === null ? null : JSON.parse(slot.textContent ?? "");
  };
  test("gets the store and the product the page shows", async () => {
    const cases: Array<[string, { storeId: string | null; productId: string | null }]> = [
      ["/next/stock/low", { storeId: null, productId: null }],
      ["/next/stock/reorder", { storeId: null, productId: null }],
      ["/next/stock/onhand", { storeId: null, productId: null }],
      [`/next/stock/onhand/${STORE}`, { storeId: STORE, productId: null }],
      [`/next/stock/onhand/${STORE}/${P1}`, { storeId: STORE, productId: P1 }],
    ];
    for (const [path, page] of cases) {
      mount(path);
      expect(asked()).toEqual(page);
      expect(screen.getByRole("region", { name: "Ask about stock" })).toBeTruthy();
      cleanup();
    }
  });
  test("is not shown on other views, for a store out of scope or a broken address", () => {
    for (const path of [
      "/next/stock/counts",
      "/next/stock/transfers",
      `/next/stock/low/${STORE}`,
      `/next/stock/onhand/${LOC}`,
      "/next/stock/onhand/nope",
      `/next/stock/onhand/${STORE}/nope`,
    ]) {
      mount(path);
      expect(asked()).toBeNull();
      cleanup();
    }
  });
  test("is not shown to a role that cannot open the view", () => {
    role = "store_staff";
    mount("/next/stock/reorder");
    expect(asked()).toBeNull();
  });
});
