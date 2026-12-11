import { setLocale } from "@/i18n";
import type {
  ErpnextItemMapping,
  ErpnextTransitWarehouseMapping,
  ErpnextWarehouseMapping,
} from "@/lib/erp-mapping-queries";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const maps = vi.hoisted(() => ({
  tenantAdminListErpnextItemMappings: vi.fn(),
  tenantAdminSuggestErpnextItemMapping: vi.fn(),
  tenantAdminConfirmErpnextItemMapping: vi.fn(),
  tenantAdminRetireErpnextItemMapping: vi.fn(),
  tenantAdminListErpnextWarehouseMappings: vi.fn(),
  tenantAdminSetErpnextWarehouseMapping: vi.fn(),
  tenantAdminRetireErpnextWarehouseMapping: vi.fn(),
  tenantAdminGetErpnextTransitWarehouseMapping: vi.fn(),
  tenantAdminSetErpnextTransitWarehouseMapping: vi.fn(),
  tenantAdminRetireErpnextTransitWarehouseMapping: vi.fn(),
}));
vi.mock("@/lib/erp-mapping-queries", () =>
  Object.fromEntries(
    Object.keys(maps).map((n) => [n, (...a: unknown[]) => maps[n as keyof typeof maps](...a)]),
  ),
);
const catalog = vi.hoisted(() => ({ consoleListCatalogProducts: vi.fn() }));
vi.mock("@/lib/catalog-queries", () => ({
  consoleListCatalogProducts: (...a: unknown[]) => catalog.consoleListCatalogProducts(...a),
}));
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role: "owner" }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import BooksPage from "@/next/pages/BooksPage";
import type { ScopeStores, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";

/**
 * RT-1789 (Books W2) the Links writes on the classic mapping hooks, API mocked: each asks first and
 * names the link and whether it applies to the whole tenant or a store; confirm and retire send the
 * version on screen, one request per confirm; a 409 re-reads the lists; an answer that may have
 * applied says to read the row again and is never re-sent; a 429 may be sent again; a suggestion
 * takes its product from the catalog picker only; a warehouse can be linked only for a store with
 * none; the transit Sheet says shipment transfers need it; an empty reference is never sent.
 */
const STORE_A = "0190f000-0000-7000-8000-0000000000a1";
const STORE_B = "0190f000-0000-7000-8000-0000000000a2";
const PRODUCT = "0190f000-0000-7000-8000-0000000000c1";

const ok = <T,>(data: T) => ({ status: 200, data });
const page = <T,>(items: T[]) => ok({ items, nextCursor: null });
const refused = (status: number, retryAfter?: number) => ({
  status,
  error: { error: { code: "x", request_id: `req-${status}` } },
  ...(retryAfter === undefined ? {} : { retryAfter }),
});

function itemRow(over: Partial<ErpnextItemMapping> = {}): ErpnextItemMapping {
  return {
    id: "0190f000-0000-7000-8000-0000000000f1",
    tenant_product_id: PRODUCT,
    erpnext_item_ref: "ITEM-COLA-330",
    state: "suggested",
    suggestion_source: "manual",
    version: 3,
    suggested_by: null,
    suggested_at: "2026-10-18T09:00:00Z",
    confirmed_by: null,
    confirmed_at: null,
    retired_at: null,
    created_at: "2026-10-18T09:00:00Z",
    updated_at: "2026-10-18T09:00:00Z",
    ...over,
  };
}

function whRow(over: Partial<ErpnextWarehouseMapping> = {}): ErpnextWarehouseMapping {
  return {
    id: "0190f000-0000-7000-8000-0000000000f2",
    store_id: STORE_A,
    purpose: "stock",
    erpnext_warehouse_ref: "Maadi Stores - NS",
    version: 2,
    set_by: null,
    set_at: "2026-10-18T09:00:00Z",
    retired_at: null,
    created_at: "2026-10-18T09:00:00Z",
    updated_at: "2026-10-18T09:00:00Z",
    ...over,
  };
}

function transitRow(): ErpnextTransitWarehouseMapping {
  return {
    id: "0190f000-0000-7000-8000-0000000000f3",
    erpnext_warehouse_ref: "Goods In Transit - NS",
    version: 5,
    set_by: null,
    set_at: "2026-10-18T09:00:00Z",
    retired_at: null,
    created_at: "2026-10-18T09:00:00Z",
    updated_at: "2026-10-18T09:00:00Z",
  } as ErpnextTransitWarehouseMapping;
}

let stores: ScopeStores;

const adapter: VNextAdapter = {
  userId: "u1",
  userName: "Salma",
  userInitial: "S",
  roleLabel: "",
  tenantName: "Delta",
  scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
  allowedPaths: new Set(),
  destinations: [],
  useStores: () => stores,
  changeScope: async () => true,
  signOut: async () => {},
  supportBar: null,
  banners: null,
  renderSurface: (s) => s,
  salesAsk: null,
};

let search = "";
function Where() {
  search = useLocation().search;
  return null;
}

function mount(path = "/next/books/links") {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider value={{ adapter, workspaces: [], pickScope: async () => true }}>
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route
                path="/next/books/:view?/:item?"
                element={
                  <>
                    <BooksPage />
                    <Where />
                  </>
                }
              />
            </Routes>
          </OverlayRootProvider>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const dialog = () => screen.getByRole("alertdialog");
const sheet = () => screen.getByRole("dialog");
const section = (name: string) => screen.getByRole("region", { name });

beforeAll(() => setLocale("en"));
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  for (const f of [...Object.values(maps), ...Object.values(catalog)]) f.mockReset();
  stores = {
    rows: [
      { id: STORE_A, name: "Maadi" },
      { id: STORE_B, name: "Zamalek" },
    ],
    state: "ready",
    retry: () => {},
  };
  maps.tenantAdminListErpnextItemMappings.mockResolvedValue(page([itemRow()]));
  maps.tenantAdminListErpnextWarehouseMappings.mockResolvedValue(page([whRow()]));
  maps.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(ok({ mapping: null }));
  catalog.consoleListCatalogProducts.mockResolvedValue(
    ok({
      items: [
        { productId: PRODUCT, name: "Cola 330", primarySku: "COLA-330", trackingMode: "none" },
      ],
      nextCursor: null,
    }),
  );
});
afterEach(cleanup);

async function askOnItem(action: "Confirm" | "Retire") {
  mount();
  const items = await screen.findByRole("table", { name: "Item mappings" });
  fireEvent.click(within(items).getByRole("button", { name: action }));
  return dialog();
}

describe("item links", () => {
  test("confirm names the link and the whole tenant, sends the version once, then offers Close", async () => {
    let answer: (v: unknown) => void = () => {};
    maps.tenantAdminConfirmErpnextItemMapping.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    const d = await askOnItem("Confirm");
    expect(d.textContent).toContain("ITEM-COLA-330");
    expect(d.textContent).toContain(PRODUCT);
    expect(d.textContent).toContain("whole tenant");
    expect(d.textContent).toContain("You can retire this link later.");
    const go = within(d).getByRole("button", { name: "Confirm" });
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(maps.tenantAdminConfirmErpnextItemMapping).toHaveBeenCalled());
    expect(maps.tenantAdminConfirmErpnextItemMapping).toHaveBeenCalledTimes(1);
    expect(maps.tenantAdminConfirmErpnextItemMapping).toHaveBeenCalledWith(itemRow().id, 3);
    answer(ok(itemRow({ state: "confirmed", version: 4 })));
    expect(await within(dialog()).findByText("Mapping confirmed.")).toBeDefined();
    expect(within(dialog()).queryByRole("button", { name: "Confirm" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Close" })),
    );
  });

  test("a 409 on retire says so, reads the lists again and offers only Close", async () => {
    maps.tenantAdminRetireErpnextItemMapping.mockResolvedValue(refused(409));
    const d = await askOnItem("Retire");
    expect(d.textContent).toContain("Retiring cannot be undone.");
    const reads = maps.tenantAdminListErpnextItemMappings.mock.calls.length;
    fireEvent.click(within(d).getByRole("button", { name: "Retire" }));
    await within(dialog()).findByText(/req-409/);
    expect(maps.tenantAdminRetireErpnextItemMapping).toHaveBeenCalledWith(itemRow().id, 3);
    await waitFor(() =>
      expect(maps.tenantAdminListErpnextItemMappings.mock.calls.length).toBeGreaterThan(reads),
    );
    expect(within(dialog()).queryByRole("button", { name: "Retire" })).toBeNull();
  });

  test("an answer that may have applied says to read the row again and is never re-sent", async () => {
    maps.tenantAdminConfirmErpnextItemMapping.mockResolvedValue(refused(503));
    const d = await askOnItem("Confirm");
    fireEvent.click(within(d).getByRole("button", { name: "Confirm" }));
    expect(
      await within(dialog()).findByText(/Read the row again before you try again/),
    ).toBeDefined();
    expect(within(dialog()).queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(maps.tenantAdminConfirmErpnextItemMapping).toHaveBeenCalledTimes(1);
  });

  test("a 429 was not applied: the confirm stays and sends again", async () => {
    maps.tenantAdminConfirmErpnextItemMapping
      .mockResolvedValueOnce(refused(429, 7))
      .mockResolvedValueOnce(ok(itemRow({ state: "confirmed" })));
    const d = await askOnItem("Confirm");
    fireEvent.click(within(d).getByRole("button", { name: "Confirm" }));
    expect(await within(dialog()).findByText(/Wait 7 seconds/)).toBeDefined();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Confirm" }));
    expect(await within(dialog()).findByText("Mapping confirmed.")).toBeDefined();
    expect(maps.tenantAdminConfirmErpnextItemMapping).toHaveBeenCalledTimes(2);
  });

  test("a confirmed link offers only Retire; an unknown state offers nothing", async () => {
    maps.tenantAdminListErpnextItemMappings.mockResolvedValue(
      page([
        itemRow({ id: "a", state: "confirmed" }),
        itemRow({ id: "b", erpnext_item_ref: "ITEM-X", state: "archived" as never }),
      ]),
    );
    mount();
    const items = await screen.findByRole("table", { name: "Item mappings" });
    const [, confirmed, unknown] = within(items).getAllByRole("row");
    expect(
      within(confirmed)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Retire"]);
    expect(within(unknown).queryAllByRole("button")).toHaveLength(0);
  });

  test("a suggestion takes its product from the picker, never a typed id, and trims the reference", async () => {
    maps.tenantAdminSuggestErpnextItemMapping.mockResolvedValue(ok(itemRow()));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a mapping" }));
    await waitFor(() => expect(search).toContain("panel=link-item"));
    const s = sheet();
    fireEvent.click(within(s).getByRole("button", { name: "Record suggestion" }));
    expect(await within(sheet()).findByText("Choose the product first.")).toBeDefined();
    expect(maps.tenantAdminSuggestErpnextItemMapping).not.toHaveBeenCalled();
    fireEvent.change(within(s).getByLabelText(/Find the product/), {
      target: { value: "cola" },
    });
    fireEvent.click(within(s).getByRole("button", { name: "Search" }));
    fireEvent.click(await within(s).findByRole("button", { name: /Choose.*Cola 330/ }));
    fireEvent.change(within(sheet()).getByLabelText(/ERPNext Item reference/), {
      target: { value: "  ITEM-COLA-330 " },
    });
    fireEvent.click(within(sheet()).getByRole("button", { name: "Record suggestion" }));
    await waitFor(() =>
      expect(maps.tenantAdminSuggestErpnextItemMapping).toHaveBeenCalledWith({
        tenant_product_id: PRODUCT,
        erpnext_item_ref: "ITEM-COLA-330",
      }),
    );
    expect(await within(sheet()).findByText(/Suggestion recorded/)).toBeDefined();
    expect(within(sheet()).queryByRole("button", { name: "Record suggestion" })).toBeNull();
    // The answer belongs to that opening: the next one starts from an empty form.
    fireEvent.click(sheet().querySelector("[data-books-sheet-close]") as HTMLElement);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Suggest a mapping" }));
    expect(await within(sheet()).findByRole("button", { name: "Record suggestion" })).toBeDefined();
    expect(within(sheet()).queryByText(/Suggestion recorded/)).toBeNull();
  });
});

describe("store warehouses", () => {
  test("link a warehouse lists only stores with none and sends the store and the reference", async () => {
    maps.tenantAdminSetErpnextWarehouseMapping.mockResolvedValue(
      ok(whRow({ store_id: STORE_B, erpnext_warehouse_ref: "Zamalek - NS" })),
    );
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Link a warehouse" }));
    const s = sheet();
    const select = within(s).getByLabelText(/^Store/) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "Choose a store",
      "Zamalek",
    ]);
    fireEvent.click(within(s).getByRole("button", { name: "Set mapping" }));
    expect(await within(sheet()).findByText("Choose a store.")).toBeDefined();
    expect(maps.tenantAdminSetErpnextWarehouseMapping).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: STORE_B } });
    fireEvent.change(within(s).getByLabelText(/ERPNext Warehouse reference/), {
      target: { value: "Zamalek - NS" },
    });
    fireEvent.click(within(s).getByRole("button", { name: "Set mapping" }));
    await waitFor(() =>
      expect(maps.tenantAdminSetErpnextWarehouseMapping).toHaveBeenCalledWith({
        store_id: STORE_B,
        erpnext_warehouse_ref: "Zamalek - NS",
      }),
    );
    expect(await within(sheet()).findByText("Warehouse mapping set.")).toBeDefined();
  });

  test("no link is offered when every store has a warehouse or the store list failed", async () => {
    stores = { rows: [{ id: STORE_A, name: "Maadi" }], state: "ready", retry: () => {} };
    const { unmount } = mount();
    expect(await screen.findByText(/Every store of yours has an active warehouse/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Link a warehouse" })).toBeNull();
    unmount();
    stores = { rows: [], state: "error", retry: () => {} };
    mount();
    expect(await screen.findByText(/Couldn't load the store list/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Link a warehouse" })).toBeNull();
  });

  test("retire names the store and sends the version on screen", async () => {
    maps.tenantAdminRetireErpnextWarehouseMapping.mockResolvedValue(ok(whRow()));
    mount();
    const table = await screen.findByRole("table", { name: "Warehouse mappings" });
    fireEvent.click(within(table).getByRole("button", { name: "Retire" }));
    const d = dialog();
    expect(d.textContent).toContain("Maadi");
    expect(d.textContent).toContain("Maadi Stores - NS");
    fireEvent.click(within(d).getByRole("button", { name: "Retire" }));
    expect(await within(dialog()).findByText("Warehouse mapping retired.")).toBeDefined();
    expect(maps.tenantAdminRetireErpnextWarehouseMapping).toHaveBeenCalledWith(whRow().id, 2);
  });
});

describe("transit warehouse", () => {
  test("the Sheet says shipment transfers need it; an empty reference is never sent", async () => {
    maps.tenantAdminSetErpnextTransitWarehouseMapping.mockResolvedValue(ok(transitRow()));
    mount();
    const transit = await waitFor(() => section("Transit warehouse"));
    fireEvent.click(within(transit).getByRole("button", { name: "Set transit warehouse" }));
    const s = sheet();
    expect(s.textContent).toContain("Stock transfers cannot be switched on without it.");
    expect(s.textContent).toContain("whole tenant");
    fireEvent.click(within(s).getByRole("button", { name: "Set transit warehouse" }));
    expect(await within(sheet()).findByText("Enter the ERPNext reference.")).toBeDefined();
    expect(maps.tenantAdminSetErpnextTransitWarehouseMapping).not.toHaveBeenCalled();
    fireEvent.change(within(s).getByLabelText(/ERPNext transit Warehouse reference/), {
      target: { value: " Goods In Transit - NS " },
    });
    fireEvent.click(within(s).getByRole("button", { name: "Set transit warehouse" }));
    await waitFor(() =>
      expect(maps.tenantAdminSetErpnextTransitWarehouseMapping).toHaveBeenCalledWith(
        "Goods In Transit - NS",
      ),
    );
    expect(await within(sheet()).findByText("Transit warehouse set.")).toBeDefined();
  });

  test("retire sends the version on screen", async () => {
    maps.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: transitRow() }),
    );
    maps.tenantAdminRetireErpnextTransitWarehouseMapping.mockResolvedValue(ok(transitRow()));
    mount();
    const transit = await waitFor(() => section("Transit warehouse"));
    fireEvent.click(await within(transit).findByRole("button", { name: "Retire" }));
    const d = dialog();
    expect(d.textContent).toContain("Goods In Transit - NS");
    expect(d.textContent).toContain("whole tenant");
    fireEvent.click(within(d).getByRole("button", { name: "Retire" }));
    expect(await within(dialog()).findByText("Transit warehouse mapping retired.")).toBeDefined();
    expect(maps.tenantAdminRetireErpnextTransitWarehouseMapping).toHaveBeenCalledWith(
      transitRow().id,
      5,
    );
  });

  test("two submits before a re-render send one request; an unknown answer says to read again", async () => {
    maps.tenantAdminSetErpnextTransitWarehouseMapping.mockResolvedValue(refused(503));
    mount();
    const transit = await waitFor(() => section("Transit warehouse"));
    fireEvent.click(within(transit).getByRole("button", { name: "Set transit warehouse" }));
    const s = sheet();
    fireEvent.change(within(s).getByLabelText(/ERPNext transit Warehouse reference/), {
      target: { value: "Goods In Transit - NS" },
    });
    const form = s.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(
      await within(sheet()).findByText(/Read the row again before you try again/),
    ).toBeDefined();
    expect(maps.tenantAdminSetErpnextTransitWarehouseMapping).toHaveBeenCalledTimes(1);
    expect(within(sheet()).queryByRole("button", { name: "Set transit warehouse" })).toBeNull();
  });

  test("a linked transit Sheet does not open while a transit warehouse is set", async () => {
    maps.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: transitRow() }),
    );
    mount("/next/books/links?panel=link-transit");
    const transit = await waitFor(() => section("Transit warehouse"));
    expect(await within(transit).findByText("Goods In Transit - NS")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
