import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { safetyFindingsKey, trackingSummaryKey } from "@/lib/tracking-reads";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import { isFetchingStock } from "@/next/stock/useStockReads";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  PRODUCT_1,
  PRODUCT_2,
  STORE_1,
  STORE_2,
  notSellingList,
  notSellingRow,
} from "./not-selling-fixtures";

/**
 * RTV-143 Stock › Not selling in the browser tree over mocked reads: the role gate and tab, the
 * server's rows in its order with one suggestion each, the stores it could not judge, paging and
 * errors, the expired and near-expiry section (which fails on its own), what each button carries,
 * and both languages.
 */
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
const listRead = vi.fn();
vi.mock("@/lib/not-selling-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/not-selling-queries")>()),
  consoleListNotSellingStock: (...a: unknown[]) => listRead(...a),
}));
const summaryRead = vi.fn();
const findingsRead = vi.fn();
vi.mock("@/lib/tracking-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking-queries")>()),
  getTenantTrackingSummary: () => summaryRead(),
  listSafetyFindings: () => findingsRead(),
}));
const productRead = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleGetCatalogProduct: (id: string) => productRead(id),
}));
const named = async (id: string) => ({
  status: 200,
  data: { summary: { productId: id, name: id === PRODUCT_1 ? "Yoghurt 1kg" : "Cheese 500g" } },
});

const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};

function adapter(allowed: readonly string[]): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: activeStore
      ? { ...tenant, storeId: activeStore.id, storeName: activeStore.name, kind: "store" }
      : tenant,
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({
      rows: [
        { id: STORE_1, name: "Nile Corner" },
        { id: STORE_2, name: "Garden Gate" },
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

let carried: unknown = null;
function Where(): React.JSX.Element {
  const l = useLocation();
  carried = l.state;
  return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
}

const EVERYTHING = ["/inventory", "/offers"];

function mount(allowed: readonly string[] = EVERYTHING, path = "/next/stock/not-selling") {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapter(allowed), workspaces: [], pickScope: async () => true }}
        >
          <Routes>
            <Route path="/next/stock/:view?/:item?" element={<StockPage />} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const served = (patch: Parameters<typeof notSellingList>[0] = {}) => ({
  status: 200,
  data: notSellingList(patch),
});

const finding = (patch: Record<string, unknown> = {}) => ({
  kind: "expiring_lot",
  severity: "warning",
  trackingIdentityId: "55555555-5555-4555-8555-555555555555",
  tenantProductRef: PRODUCT_1,
  identityKind: "batch",
  identityCode: "LOT-7",
  expiryDate: "2027-01-05",
  storeId: STORE_1,
  storeBusinessDate: "2026-12-24",
  sellableQuantity: "30.0000",
  stockingUnit: "cup",
  ...patch,
});

const EXPIRED = finding({
  kind: "expired_lot_sellable",
  severity: "critical",
  trackingIdentityId: "66666666-6666-4666-8666-666666666666",
  tenantProductRef: PRODUCT_2,
  identityCode: "LOT-3",
  expiryDate: "2026-12-21",
  storeId: STORE_2,
  sellableQuantity: "4.0000",
});

const rowOf = async (name: string) =>
  (await screen.findByRole("heading", { level: 3, name })).closest("li") as HTMLElement;
const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  role = "owner";
  activeStore = null;
  carried = null;
  listRead.mockReset();
  listRead.mockResolvedValue(served());
  productRead.mockReset();
  productRead.mockImplementation(named);
  summaryRead.mockReset();
  summaryRead.mockResolvedValue({ status: 200, data: { hasTrackedProducts: false } });
  findingsRead.mockReset();
  findingsRead.mockResolvedValue({ status: 200, data: { findings: [], generatedAt: "x" } });
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("gate and tab", () => {
  test("the tab sits right after Reorder for the reorder roles", async () => {
    mount();
    const tabs = screen.getByRole("navigation", { name: "Stock views" });
    const names = within(tabs)
      .getAllByRole("link")
      .map((a) => a.textContent);
    expect(names.indexOf("Not selling")).toBe(names.indexOf("Reorder") + 1);
    expect(await screen.findByRole("heading", { level: 2, name: "Not selling" })).toBeTruthy();
  });

  test("a cashier has no tab and nothing is read", () => {
    role = "cashier";
    mount();
    expect(screen.queryByRole("link", { name: "Not selling" })).toBeNull();
    expect(listRead).not.toHaveBeenCalled();
    expect(summaryRead).not.toHaveBeenCalled();
    expect(findingsRead).not.toHaveBeenCalled();
  });
});

describe("the list", () => {
  test("reads the whole scope, or the header's store", async () => {
    mount();
    await screen.findByRole("heading", { level: 3, name: "Rose Water 250ml" });
    expect(listRead).toHaveBeenLastCalledWith({});
    cleanup();
    activeStore = { id: STORE_2, name: "Garden Gate" };
    mount();
    await waitFor(() => expect(listRead).toHaveBeenLastCalledWith({ store_id: STORE_2 }));
  });

  test("a row says the recorded stock, the arrival and one suggestion, and the fixed notes", async () => {
    mount();
    const row = await rowOf("Rose Water 250ml");
    expect(row.textContent).toContain("Nile Corner");
    expect(row.textContent).toContain("18 bottle");
    expect(row.textContent).toContain("From a supplier");
    expect(row.textContent).toContain("Consider an offer");
    expect(screen.getByText(/A till may still hold sales it hasn't sent/)).toBeTruthy();
    expect(screen.getByText("It isn't proof the goods are on the shelf.")).toBeTruthy();
    expect(
      screen.getByText(/Nothing sold in the last 60 days once returns are taken off/),
    ).toBeTruthy();
  });

  test("the labels of a withdrawn product, another unit, returns and an unknown arrival", async () => {
    listRead.mockResolvedValue(
      served({
        rows: [
          notSellingRow({
            catalogStatus: "retired",
            storeStatus: "inactive",
            salesState: "cannot_tell",
            unitsSold: "-2.0000",
            lastArrival: null,
            askedButUnavailable: { events: 4, quantityRequested: 6 },
          }),
        ],
      }),
    );
    mount();
    const row = await rowOf("Rose Water 250ml");
    expect(row.textContent).toContain("Withdrawn product");
    expect(row.textContent).toContain("Inactive store");
    expect(row.textContent).toContain("Sold in another unit name, so we can't tell.");
    expect(row.textContent).toContain("More came back than was sold, by 2 bottle.");
    expect(row.textContent).toContain("Arrival unknown");
    expect(row.textContent).toContain("Customers turned away: 4, quantity asked: 6");
    // Asked and turned away comes first; an inactive store opens no count.
    expect(row.textContent).toContain("Count it first");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  test("every store that was not judged is named with its reason", async () => {
    listRead.mockResolvedValue(
      served({
        rows: [],
        storesNotEvaluated: [
          { storeId: STORE_1, storeName: "Nile Corner", reason: "opened_recently" },
          { storeId: STORE_2, storeName: "Garden Gate", reason: "no_sales_in_window" },
        ],
      }),
    );
    mount();
    const note = (await screen.findByText("Some stores weren't checked")).closest(
      ".d-note",
    ) as HTMLElement;
    expect(note.textContent).toContain("Nile Corner: opened less than 60 days ago.");
    expect(note.textContent).toContain("Garden Gate: no sales received in 60 days.");
    expect(screen.getByText("An empty list doesn't mean everything sells.")).toBeTruthy();
    expect(screen.queryByText("Nothing to show")).toBeNull();
  });

  test("an empty list with every store judged says so, and counts returns", async () => {
    listRead.mockResolvedValue(served({ rows: [] }));
    mount();
    expect(await screen.findByText("Nothing to show")).toBeTruthy();
    expect(
      screen.getByText(/Every older product we checked sold something in the last 60 days/),
    ).toBeTruthy();
  });

  test("sold and returned is said on the row, and is never offered", async () => {
    listRead.mockResolvedValue(served({ rows: [notSellingRow({ soldLines: 2 })] }));
    mount();
    const row = await rowOf("Rose Water 250ml");
    expect(row.textContent).toContain("Sold and returned");
    expect(row.textContent).toContain("Look at it");
    expect(row.textContent).not.toContain("offer");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  test("a row never sold does not say sold and returned", async () => {
    mount();
    const row = await rowOf("Rose Water 250ml");
    expect(row.textContent).not.toContain("Sold and returned");
  });

  test("Load more follows the cursor and keeps the loaded rows when it fails", async () => {
    listRead
      .mockResolvedValueOnce(served({ nextCursor: "c1" }))
      .mockResolvedValueOnce({ status: 500 })
      .mockResolvedValueOnce(
        served({ rows: [notSellingRow({ productId: PRODUCT_2, productName: "Fig Jam" })] }),
      );
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    expect(await screen.findByText("Could not load this list.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Rose Water 250ml" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Fig Jam" })).toBeTruthy();
    expect(listRead).toHaveBeenLastCalledWith({ cursor: "c1" });
  });

  test("a first read that fails says so, never an empty list", async () => {
    listRead.mockResolvedValue({ status: 404 });
    mount();
    expect(await screen.findByText("This list is not available for this scope.")).toBeTruthy();
    expect(screen.queryByText("Nothing to show")).toBeNull();
  });

  test("Refresh reads the list and the batches again", async () => {
    summaryRead.mockResolvedValue({ status: 200, data: { hasTrackedProducts: true } });
    mount();
    await screen.findByRole("heading", { level: 3, name: "Rose Water 250ml" });
    await waitFor(() => expect(findingsRead).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(findingsRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(summaryRead).toHaveBeenCalledTimes(2));
  });

  // The frame reads it once and keeps it, so its age would make fresh stock look stale.
  test("the tracking summary does not count for the Updated time", () => {
    expect(isFetchingStock(trackingSummaryKey("t1"))).toBe(false);
    expect(isFetchingStock(safetyFindingsKey("t1", null))).toBe(true);
  });
});

describe("what the suggestion opens", () => {
  test("an offer draft with the product and the store", async () => {
    mount();
    const row = await rowOf("Rose Water 250ml");
    fireEvent.click(
      within(row).getByRole("button", {
        name: "Prepare an offer for Rose Water 250ml at Nile Corner",
      }),
    );
    expect(where()).toBe("/offers/new");
    expect(carried).toEqual({ offerSeed: { productId: PRODUCT_1, storeId: STORE_1 } });
  });

  test.each([
    ["a store manager", "store_manager", EVERYTHING],
    ["no offers screen", "owner", ["/inventory"]],
  ])("%s gets 'Look at it' and no offer button", async (_name, as, allowed) => {
    role = as;
    mount(allowed);
    const row = await rowOf("Rose Water 250ml");
    expect(row.textContent).toContain("Look at it");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  test("a count of the product at its store", async () => {
    listRead.mockResolvedValue(
      served({
        rows: [
          notSellingRow({
            trust: {
              state: "not_trusted",
              reason: "never_counted",
              salesLowerStock: true,
              lastCountedAt: null,
            },
          }),
        ],
      }),
    );
    mount();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Open a count of Rose Water 250ml at Nile Corner",
      }),
    );
    await waitFor(() => expect(where()).toBe(`/next/stock/counts/${STORE_1}?panel=count-new`));
    expect(carried).toMatchObject({
      vnextPanelData: { productId: PRODUCT_1, name: "Rose Water 250ml" },
    });
  });

  const untrustedRow = (reason: "sale_held_back" | "count_waiting_for_approval") =>
    served({
      rows: [
        notSellingRow({
          trust: { state: "not_trusted", reason, salesLowerStock: true, lastCountedAt: null },
        }),
      ],
    });

  test("the counts of the row's store for a count waiting for approval", async () => {
    listRead.mockResolvedValue(untrustedRow("count_waiting_for_approval"));
    mount();
    expect(
      (await screen.findByRole("link", { name: "Open counts at Nile Corner" })).getAttribute(
        "href",
      ),
    ).toBe(`/next/stock/counts/${STORE_1}`);
  });

  test("a held sale a store manager cannot open offers a count instead", async () => {
    role = "store_manager";
    listRead.mockResolvedValue(untrustedRow("sale_held_back"));
    mount();
    const row = await rowOf("Rose Water 250ml");
    expect(row.textContent).toContain("Ask the owner to resolve the held sale, then count it");
    expect(
      within(row).getByRole("button", { name: "Open a count of Rose Water 250ml at Nile Corner" }),
    ).toBeTruthy();
    expect(within(row).queryByRole("link", { name: "Open refused sales" })).toBeNull();
  });

  test("the refused sales of the row's store for a held sale", async () => {
    listRead.mockResolvedValue(
      served({
        rows: [
          notSellingRow({
            trust: {
              state: "not_trusted",
              reason: "sale_held_back",
              salesLowerStock: true,
              lastCountedAt: null,
            },
          }),
        ],
      }),
    );
    mount();
    expect(
      (await screen.findByRole("link", { name: "Open refused sales" })).getAttribute("href"),
    ).toBe(`/next/books/refused?store=${STORE_1}`);
  });
});

describe("expired and near expiry", () => {
  beforeEach(() => {
    summaryRead.mockResolvedValue({ status: 200, data: { hasTrackedProducts: true } });
    findingsRead.mockResolvedValue({
      status: 200,
      data: { findings: [finding(), EXPIRED], generatedAt: "2026-12-24T09:00:00Z" },
    });
  });

  test("is hidden for a tenant with no tracked product and nothing dated found", async () => {
    summaryRead.mockResolvedValue({ status: 200, data: { hasTrackedProducts: false } });
    findingsRead.mockResolvedValue({
      status: 200,
      data: {
        findings: [finding({ kind: "tracking_consistency" })],
        generatedAt: "2026-12-24T09:00:00Z",
      },
    });
    mount();
    await screen.findByRole("heading", { level: 3, name: "Rose Water 250ml" });
    await waitFor(() => expect(findingsRead).toHaveBeenCalled());
    expect(screen.queryByText("Expired or expiring soon")).toBeNull();
  });

  // The summary does not count retired products, whose batches can still be in stock.
  test("shows a retired product's batch although no live product is tracked", async () => {
    summaryRead.mockResolvedValue({ status: 200, data: { hasTrackedProducts: false } });
    mount();
    expect(await screen.findByText("LOT-3")).toBeTruthy();
  });

  test("expired first, then near expiry, each with days and the recorded quantity", async () => {
    mount();
    await screen.findByRole("heading", { level: 3, name: "Cheese 500g" });
    const section = screen
      .getByRole("heading", { level: 2, name: "Expired or expiring soon" })
      .closest("section") as HTMLElement;
    const rows = within(section).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("LOT-3");
    expect(rows[0]?.textContent).toContain("Expired 3 days ago");
    expect(rows[0]?.textContent).toContain("4 cup recorded, check the shelf");
    expect(rows[1]?.textContent).toContain("LOT-7");
    expect(rows[1]?.textContent).toContain("12 days left");
    expect(rows[1]?.textContent).toContain("30 cup recorded, check the shelf");
    expect(section.textContent).not.toContain("up to");
    expect(within(section).queryByText(/transfer|return|price/i)).toBeNull();
  });

  test("Refresh asks again for a name that failed, so Write off comes back", async () => {
    productRead.mockResolvedValue({ status: 500 });
    mount();
    await screen.findByText("LOT-3");
    await waitFor(() => expect(productRead).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /^Write off/ })).toBeNull();
    productRead.mockReset();
    productRead.mockImplementation(named);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Cheese 500g" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Write off/ }).length).toBeGreaterThan(0);
  });

  test("only the header's store", async () => {
    activeStore = { id: STORE_1, name: "Nile Corner" };
    mount();
    await screen.findByText("LOT-7");
    expect(screen.queryByText("LOT-3")).toBeNull();
  });

  test("a quantity the server did not send is unknown, never 0", async () => {
    findingsRead.mockResolvedValue({
      status: 200,
      data: { findings: [finding({ sellableQuantity: undefined })], generatedAt: "x" },
    });
    mount();
    expect(await screen.findByText("Unknown quantity, check the shelf")).toBeTruthy();
  });

  test("Write off opens the form with the store, product and batch", async () => {
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Write off Yoghurt 1kg at Nile Corner" }),
    );
    await waitFor(() => expect(where()).toBe("/next/stock/writeoffs?panel=writeoff-new"));
    // The panel adds its own flag beside what was handed over.
    expect((carried as { vnextPanelData: unknown }).vnextPanelData).toEqual({
      storeId: STORE_1,
      productId: PRODUCT_1,
      productName: "Yoghurt 1kg",
      identityId: "55555555-5555-4555-8555-555555555555",
      identityCode: "LOT-7",
    });
  });

  test.each([
    ["still being read", () => new Promise(() => {})],
    ["could not be read", async () => ({ status: 500 })],
  ])("no write-off while the product name is %s", async (_name, read) => {
    productRead.mockImplementation(read);
    mount();
    await screen.findByText("LOT-7");
    await waitFor(() => expect(productRead).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /^Write off/ })).toBeNull();
  });

  test("no write-off for a member without the write-offs screen, or for a serial number", async () => {
    mount(["/offers"]);
    await screen.findByText("LOT-7");
    expect(screen.queryByRole("button", { name: /^Write off/ })).toBeNull();
    cleanup();
    findingsRead.mockResolvedValue({
      status: 200,
      data: { findings: [finding({ identityKind: "serial" })], generatedAt: "x" },
    });
    mount();
    await screen.findByText("LOT-7");
    expect(screen.queryByRole("button", { name: /^Write off/ })).toBeNull();
  });

  test("a failed batch read leaves the list on screen", async () => {
    findingsRead.mockResolvedValue({ status: 500 });
    mount();
    expect(await screen.findByText("Could not load the expiry list.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Rose Water 250ml" })).toBeTruthy();
  });

  test("a failed list leaves the batches on screen", async () => {
    listRead.mockResolvedValue({ status: 500 });
    mount();
    expect(await screen.findByText("Could not load this list.")).toBeTruthy();
    expect(await screen.findByText("LOT-7")).toBeTruthy();
  });
});

test("Arabic: the tab, the suggestion and the notes", async () => {
  setLocale("ar");
  summaryRead.mockResolvedValue({ status: 200, data: { hasTrackedProducts: true } });
  findingsRead.mockResolvedValue({
    status: 200,
    data: { findings: [finding(), EXPIRED], generatedAt: "x" },
  });
  mount();
  expect(screen.getByRole("link", { name: "لا يُباع" })).toBeTruthy();
  const row = await rowOf("Rose Water 250ml");
  expect(row.textContent).toContain("فكّر في عرض");
  expect(screen.getByText("وهي لا تثبت أن البضاعة موجودة على الرف.")).toBeTruthy();
  expect(screen.getByText(/بعد خصم المرتجعات/)).toBeTruthy();
  expect((await screen.findByText("باقي 12 يومًا")).textContent).toBeTruthy();
  expect(screen.getByText("انتهى منذ 3 أيام")).toBeTruthy();
});
