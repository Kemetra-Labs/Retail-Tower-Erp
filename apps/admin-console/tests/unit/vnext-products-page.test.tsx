import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import { TrackingSection } from "@/next/products/Tracking";
import { productsCopyFor } from "@/next/products/copy";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  type InitialEntry,
  MemoryRouter,
  Outlet,
  Route,
  RouterProvider,
  Routes,
  createMemoryRouter,
  useLocation,
  useNavigate,
} from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1735 the Products workspace (S1) in the browser tree, over mocked wrappers: requests (AC1), the
 * role matrix with genuine memberships, never a platform-admin rendered as owner (AC2, RT-1709 EV-1),
 * honest values (AC3), paging and errors (AC4), inspector and detail reads (AC5), the product page
 * (AC6), the classic links (AC7) and the states (AC9).
 */
const STORE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const P1 = "0190f000-0000-7000-8000-0000000000a1";
const P2 = "0190f000-0000-7000-8000-0000000000a2";
const P3 = "0190f000-0000-7000-8000-0000000000a3";

let role = "owner";
let access: "all" | "specific" = "all";
let activeStore: { id: string; name: string } | null = null;

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: access }],
    },
  }),
}));
let rateActive = false;
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: rateActive }) }));
const listRead = vi.fn();
const detailRead = vi.fn();
const categoriesRead = vi.fn();
const updateWrite = vi.fn();
const retireWrite = vi.fn();
const priceWrite = vi.fn();
const upsertWrite = vi.fn();
const overrideRetireWrite = vi.fn();
const addCodeWrite = vi.fn();
const retireCodeWrite = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleUpdateCatalogProduct: (...a: unknown[]) => updateWrite(...a),
  consoleRetireCatalogProduct: (...a: unknown[]) => retireWrite(...a),
  consoleSetProductDefaultPrice: (...a: unknown[]) => priceWrite(...a),
  consoleUpsertStoreOverride: (...a: unknown[]) => upsertWrite(...a),
  consoleRetireStoreOverride: (...a: unknown[]) => overrideRetireWrite(...a),
  consoleAddProductIdentifier: (...a: unknown[]) => addCodeWrite(...a),
  consoleRetireProductIdentifier: (...a: unknown[]) => retireCodeWrite(...a),
  consoleListCatalogProducts: (...a: unknown[]) => listRead(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => detailRead(...a),
  consoleListCatalogCategories: (...a: unknown[]) => categoriesRead(...a),
}));
const trackingRead = vi.fn();
vi.mock("@/lib/tracking-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking-queries")>()),
  getTrackingProfile: (...a: unknown[]) => trackingRead(...a),
}));
// RT-1757 the product page reads the stock levels too (their own suite: vnext-products-levels).
vi.mock("@/lib/stock-level-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/stock-level-queries")>()),
  consoleGetProductStockLevels: async (productId: string) => ({
    status: 200,
    data: { productId, tenantLevel: null, storeLevels: [] },
  }),
}));
const brandsRead = vi.fn();
vi.mock("@/lib/brand-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/brand-queries")>()),
  consoleListCatalogBrands: (...a: unknown[]) => brandsRead(...a),
}));

const money = (amount: string) => ({ amount, currencyCode: "EGP" });
const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  productId: id,
  name,
  status: "active",
  categoryId: null,
  categoryName: "Pantry",
  brandId: null,
  brandName: "Nile",
  primarySku: "SKU-1",
  primaryBarcode: "0006221",
  defaultPrice: money("120.50"),
  taxCategory: "standard",
  trackingMode: "none",
  updatedAt: "2026-12-06T10:00:00Z",
  ...over,
});
const page = (items: unknown[], nextCursor: string | null = null, status = 200) => ({
  status,
  data: status === 200 ? { items, nextCursor } : undefined,
  error: status === 200 ? undefined : { error: { request_id: "req-9" } },
});
const detail = (over: Record<string, unknown> = {}, summary: Record<string, unknown> = {}) => ({
  status: 200,
  data: {
    summary: row(P1, "Olive oil 1L", summary),
    description: null,
    expiryRequired: false,
    sourceGlobalProductId: null,
    createdAt: "2026-11-01T10:00:00Z",
    identifiers: [
      {
        identifierType: "barcode",
        value: "0006221",
        storeId: null,
        sourceSystem: null,
        createdAt: "2026-11-01T10:00:00Z",
      },
    ],
    storeOverrides: [
      {
        storeId: STORE,
        price: money("99.00"),
        isActive: false,
        taxCategory: null,
        updatedAt: "2026-11-02T10:00:00Z",
      },
    ],
    ...over,
  },
});

const profile = (locked: boolean, status = 200) => ({
  status,
  data:
    status === 200
      ? { product_id: P1, tracking_mode: "none", expiry_required: false, profile_locked: locked }
      : undefined,
  error: status === 200 ? undefined : { error: { request_id: "req-7" } },
});

const scopeOf = (): ScopeInfo => ({
  storeId: activeStore?.id ?? null,
  storeName: activeStore?.name ?? null,
  kind: activeStore ? "store" : access === "specific" ? "mine" : "tenant",
  limited: access === "specific",
  accessCount: access === "specific" ? 2 : null,
});

const ALL_PATHS = [
  "/catalog/products",
  "/catalog/import",
  "/catalog/brands",
  "/unknown-items",
  "/inventory",
];

function adapter(allowed: string[]): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: scopeOf(),
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({
      rows: [
        { id: STORE, name: "Nasr City" },
        { id: OTHER, name: "Maadi" },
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
    catalogAsk: <p data-testid="catalog-ask">Ask</p>,
  };
}

function Where() {
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>
      <button type="button" data-testid="history-back" onClick={() => navigate(-1)}>
        history back
      </button>
    </>
  );
}

function mount(path: string | string[], allowed: string[] = ALL_PATHS) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={Array.isArray(path) ? path : [path]}>
        <ShellProvider
          value={{ adapter: adapter(allowed), workspaces: [], pickScope: async () => true }}
        >
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route path="/next/products/:view?/:item?" element={<ProductsPage />} />
              <Route path="*" element={<p>elsewhere</p>} />
            </Routes>
            <Where />
          </OverlayRootProvider>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const productRequests = () => listRead.mock.calls.length + detailRead.mock.calls.length;

beforeEach(() => {
  // A desktop width (from 1280px the inspector sits beside the list).
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  access = "all";
  activeStore = null;
  rateActive = false;
  listRead.mockReset().mockResolvedValue(page([row(P1, "Olive oil 1L"), row(P2, "Rice 5kg")]));
  detailRead.mockReset().mockResolvedValue(detail());
  categoriesRead.mockReset().mockResolvedValue({ status: 200, data: { items: [] } });
  brandsRead.mockReset().mockResolvedValue({ status: 200, data: { items: [] } });
  trackingRead.mockReset().mockResolvedValue(profile(false));
  updateWrite.mockReset();
  retireWrite.mockReset();
  priceWrite.mockReset();
  upsertWrite.mockReset();
  overrideRetireWrite.mockReset();
  addCodeWrite.mockReset();
  retireCodeWrite.mockReset();
});
afterEach(cleanup);

describe("RTV-56 the catalog Ask slot", () => {
  test("sits above the product list, and not on the brands view", async () => {
    mount("/next/products");
    expect(screen.getByTestId("catalog-ask")).toBeTruthy();
    cleanup();
    mount("/next/products/brands");
    expect(screen.queryByTestId("catalog-ask")).toBeNull();
  });
});

describe("AC1 requests", () => {
  test("default: status active, limit 50, no store_id, no search", async () => {
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(listRead).toHaveBeenCalledTimes(1);
    expect(listRead.mock.calls[0]?.[0]).toEqual({ status: "active", limit: 50, cursor: undefined });
  });
  test("store_id only with a store in scope", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(listRead.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ store_id: STORE, status: "active", limit: 50 }),
    );
  });
  test("the search text is sent exactly as typed (leading zeros, spaces)", async () => {
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search by name or code" }), {
      target: { value: " 000123 " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    expect(listRead.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ q: " 000123 " }));
  });
  test("a search longer than 100 characters is not sent", async () => {
    mount(`/next/products?q=${"x".repeat(101)}`);
    expect(await screen.findByText(/at most 100 characters/)).toBeTruthy();
    expect(listRead).not.toHaveBeenCalled();
  });
  test("status, category and brand come from the URL", async () => {
    const cat = "33333333-3333-4333-8333-333333333333";
    mount(`/next/products?status=retired&category=${cat}`);
    await screen.findByText("Olive oil 1L");
    expect(listRead.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ status: "retired", category_id: cat }),
    );
  });
  test("only console catalog reads are made", async () => {
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(detailRead).not.toHaveBeenCalled();
    // the list plus the two filter lists of the same contract, nothing else is mocked or reachable
    expect(categoriesRead).toHaveBeenCalledTimes(1);
    expect(brandsRead).toHaveBeenCalledTimes(1);
  });
});

describe("AC2 roles (genuine memberships)", () => {
  test.each([
    ["owner", "all"],
    ["tenant_admin", "all"],
    ["tenant_admin", "specific"],
    ["store_manager", "specific"],
  ] as const)("%s (%s stores) sees the Catalog", async (r, a) => {
    role = r;
    access = a;
    mount("/next/products");
    expect(screen.getByRole("heading", { level: 1, name: "Products" })).toBeTruthy();
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
  });
  test("a store-limited member with no active store reads 'My stores' and sends no store_id", async () => {
    role = "tenant_admin";
    access = "specific";
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(listRead.mock.calls[0]?.[0]).not.toHaveProperty("store_id");
  });
  test("store staff get the denied card and no read is made", () => {
    role = "store_staff";
    mount("/next/products");
    expect(screen.getByText("You don't have access to Products")).toBeTruthy();
    expect(listRead).not.toHaveBeenCalled();
    expect(categoriesRead).not.toHaveBeenCalled();
    expect(brandsRead).not.toHaveBeenCalled();
    expect(detailRead).not.toHaveBeenCalled();
  });
  test("store staff on a product deep link: denied, no detail read", () => {
    role = "store_staff";
    mount(`/next/products/product/${P1}`);
    expect(screen.getByText("You don't have access to Products")).toBeTruthy();
    expect(detailRead).not.toHaveBeenCalled();
  });
});

describe("AC3 honest values", () => {
  test("with a store in scope: the server's store price and availability, never the tenant price", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    listRead.mockResolvedValue(
      page([
        row(P1, "Olive oil 1L", {
          storeView: {
            storeId: STORE,
            effectivePrice: money("99.00"),
            effectiveActive: false,
            effectiveTaxCategory: "standard",
            hasOverride: true,
          },
        }),
      ]),
    );
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(screen.getByText("99.00 EGP")).toBeTruthy();
    expect(screen.queryByText("120.50 EGP")).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Store price" })).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByText("Store value")).toBeTruthy();
  });
  test("a store row without a storeView is 'Not known', not the tenant price", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(screen.queryByText("120.50 EGP")).toBeNull();
    expect(screen.getAllByText("Not known").length).toBeGreaterThan(0);
  });
  test("All stores: the tenant base price and no store column", async () => {
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    expect(screen.getAllByText("120.50 EGP")).toHaveLength(2);
    expect(screen.queryByRole("columnheader", { name: "Availability" })).toBeNull();
  });
  test("no total is inferred from the loaded rows", async () => {
    listRead.mockResolvedValue(page([row(P1, "Olive oil 1L")], "c1"));
    mount("/next/products");
    expect(await screen.findByText("1 loaded")).toBeTruthy();
    expect(screen.getByText(/more exist, total not known/)).toBeTruthy();
  });
  test("the last page says end of list", async () => {
    mount("/next/products");
    expect(await screen.findByText("2 loaded")).toBeTruthy();
    expect(screen.getByText(/end of list/)).toBeTruthy();
  });
});

describe("AC4 paging and errors", () => {
  test("Load more follows nextCursor and drops a product seen twice", async () => {
    listRead
      .mockResolvedValueOnce(page([row(P1, "Olive oil 1L"), row(P2, "Rice 5kg")], "c1"))
      .mockResolvedValueOnce(page([row(P2, "Rice 5kg"), row(P3, "Tea")], null));
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Tea")).toBeTruthy();
    expect(listRead.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ cursor: "c1" }));
    expect(screen.getAllByText("Rice 5kg")).toHaveLength(1);
    expect(screen.getByText("3 loaded")).toBeTruthy();
  });
  test("a failed next page keeps the rows, with an inline Try again", async () => {
    listRead
      .mockResolvedValueOnce(page([row(P1, "Olive oil 1L")], "c1"))
      .mockResolvedValueOnce(page([], null, 500))
      .mockResolvedValueOnce(page([row(P3, "Tea")], null));
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText(/next products could not be read/)).toBeTruthy();
    expect(screen.getByText("Olive oil 1L")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Tea")).toBeTruthy();
    expect(listRead.mock.calls[2]?.[0]).toEqual(expect.objectContaining({ cursor: "c1" }));
  });
  test("a 400 on a continuation restarts the walk from the first page", async () => {
    listRead
      .mockResolvedValueOnce(page([row(P1, "Olive oil 1L")], "c1"))
      .mockResolvedValueOnce(page([], null, 400))
      .mockResolvedValueOnce(page([row(P1, "Olive oil 1L")], null));
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start again" }));
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(3));
    expect(listRead.mock.calls[2]?.[0]).toEqual(expect.objectContaining({ cursor: undefined }));
  });
  test("a failed first page shows the error view with the request id and a retry", async () => {
    listRead.mockResolvedValueOnce(page([], null, 500));
    mount("/next/products");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("req-9")).toBeTruthy();
  });
  test("a 404 reads 'Not available'", async () => {
    listRead.mockResolvedValueOnce(page([], null, 404));
    mount("/next/products");
    expect(await screen.findByText("Not available")).toBeTruthy();
  });
  test("a rate limit says so", async () => {
    rateActive = true;
    listRead.mockResolvedValueOnce(page([], null, 429));
    mount("/next/products");
    expect(await screen.findByText(/Too many requests/)).toBeTruthy();
  });
  test("after the rate-limit window a 429 offers a retry", async () => {
    rateActive = false;
    listRead.mockResolvedValueOnce(page([], null, 429));
    mount("/next/products");
    expect(await screen.findByRole("button", { name: /Try again|Retry/ })).toBeTruthy();
    expect(screen.queryByText(/Too many requests/)).toBeNull();
  });
});

describe("AC9 states", () => {
  test("loading shows a labelled skeleton", () => {
    listRead.mockReturnValue(new Promise(() => {}));
    mount("/next/products");
    expect(screen.getAllByLabelText("Loading products").length).toBeGreaterThan(0);
  });
  test("empty and filtered empty are told apart", async () => {
    listRead.mockResolvedValue(page([], null));
    mount("/next/products");
    expect(await screen.findByText("No products yet")).toBeTruthy();
    cleanup();
    mount("/next/products?status=retired");
    expect(await screen.findByText("No products match these filters")).toBeTruthy();
    const clears = screen.getAllByRole("button", { name: "Clear filters" });
    fireEvent.click(clears[clears.length - 1] as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/next/products"));
  });
  test("the tax category filter is sent and named; a value outside the list is not (RTV-125)", async () => {
    mount("/next/products?tax=unclassified");
    await screen.findByText("Olive oil 1L");
    expect(listRead.mock.calls[0]?.[0]).toMatchObject({ tax_category: "unclassified" });
    expect(screen.getByRole("button", { name: /Tax category:.*Not decided yet/ })).toBeTruthy();
    cleanup();
    listRead.mockClear();
    mount("/next/products?tax=VAT14");
    await screen.findByText("Olive oil 1L");
    expect(listRead.mock.calls[0]?.[0]).not.toHaveProperty("tax_category");
  });
  test("a filter id that is not valid is not sent", async () => {
    mount("/next/products?brand=not-a-uuid");
    expect(await screen.findByText(/filter that is not valid/)).toBeTruthy();
    expect(listRead).not.toHaveBeenCalled();
  });
});

describe("AC5 inspector and detail reads", () => {
  test("opening the inspector makes no request; it reads the loaded row", async () => {
    mount("/next/products");
    await screen.findByText("Olive oil 1L");
    const before = productRequests();
    fireEvent.click(screen.getByRole("link", { name: "Olive oil 1L" }));
    const insp = await screen.findByRole("complementary");
    expect(within(insp).getByText("SKU-1")).toBeTruthy();
    expect(within(insp).getByRole("link", { name: /Open product page/ })).toHaveProperty(
      "href",
      expect.stringContaining(`/next/products/product/${P1}`),
    );
    expect(productRequests()).toBe(before);
    fireEvent.keyDown(insp, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  });
  test("the product page makes exactly one detail read and no list read", async () => {
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" })).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(1);
    expect(detailRead).toHaveBeenCalledWith(P1);
    expect(listRead).not.toHaveBeenCalled();
  });
  test("an id that is not a UUID reads as not available, unasked", () => {
    mount("/next/products/product/abc");
    expect(screen.getByText("Not available")).toBeTruthy();
    expect(detailRead).not.toHaveBeenCalled();
  });
  test("a 404 detail reads as not available", async () => {
    detailRead.mockResolvedValue({ status: 404, error: {} });
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText("Not available")).toBeTruthy();
  });
});

describe("AC6 product page", () => {
  test("the page names each store that sets its own values; the values sit in the drawer", async () => {
    mount(`/next/products/product/${P1}`);
    const panel = await screen.findByRole("region", { name: "Store values" });
    expect(within(panel).getByText("Nasr City")).toBeTruthy();
    expect(within(panel).getByText("Sets its own: Availability and Price")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "See store values" })).toBeTruthy();
  });
  test("owner: every catalog write is on the page (S3a, S3b), no classic write link", async () => {
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.getByRole("button", { name: "Edit product" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retire product" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Edit product|Retire product/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add identifier" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Retire (Barcode|SKU)/ }).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole("link", { name: /codes|store values/i })).toBeNull();
    // no store in scope: no stock detail link
    expect(screen.queryByRole("link", { name: /Stock in/ })).toBeNull();
    // the page itself offers no price edit
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  test("store manager: no edit, retire or code controls; store values can be changed", async () => {
    role = "store_manager";
    access = "specific";
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.queryByRole("button", { name: "Edit product" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retire product" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add identifier" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Retire (Barcode|SKU)/ })).toBeNull();
    const drawer = await openDrawer();
    expect(within(drawer).getAllByRole("button", { name: /^Change/ }).length).toBeGreaterThan(0);
  });
  test("a retired product: banner and no write links", async () => {
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText(/This product is retired/)).toBeTruthy();
    for (const name of [
      /Edit product/,
      /Retire product/,
      /Add identifier/,
      /^Retire (Barcode|SKU)/,
    ]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    const drawer = await openDrawer();
    expect(within(drawer).queryByRole("button", { name: /^Change/ })).toBeNull();
    expect(within(drawer).getByText("View only.")).toBeTruthy();
  });
  test("a link is offered only when its nav parent is open to the person", async () => {
    mount(`/next/products/product/${P1}`, []);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(
      screen.queryByRole("navigation", { name: "Change it in the classic console" }),
    ).toBeNull();
  });
});

describe("AC7 classic access", () => {
  test("stock detail: with a store in scope and the inventory nav entry, resolved through its parent", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount(`/next/products/product/${P1}`);
    const link = await screen.findByRole("link", { name: /Stock in Nasr City/ });
    expect(link).toHaveProperty(
      "href",
      expect.stringContaining(`/inventory/stores/${STORE}/products/${P1}`),
    );
  });
  test("stock detail: no link without the inventory nav entry", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount(`/next/products/product/${P1}`, ["/catalog/products"]);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.queryByRole("link", { name: /Stock in/ })).toBeNull();
  });
  test("workspace links: import only when offered; unmatched (RT-1742) and brands (RT-1743) are views", async () => {
    mount("/next/products", ["/catalog/products", "/unknown-items"]);
    await screen.findByText("Olive oil 1L");
    expect(screen.getByRole("link", { name: /Unmatched barcodes/ }).getAttribute("href")).toBe(
      "/next/products/unmatched",
    );
    expect(screen.queryByRole("link", { name: /Import/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Brands/ }).getAttribute("href")).toBe(
      "/next/products/brands",
    );
    expect(screen.queryByRole("button", { name: /New/ })).toBeNull();
  });
});

/** RT-1740 (S2) the view-only store values drawer and the tracking profile read. */
const storeRequests = () => productRequests() + trackingRead.mock.calls.length;
const twoStores = () =>
  detail({
    storeOverrides: [
      {
        storeId: OTHER,
        price: null,
        isActive: true,
        taxCategory: "reduced",
        updatedAt: "2026-11-03T10:00:00Z",
      },
      {
        storeId: STORE,
        price: money("99.00"),
        isActive: false,
        taxCategory: null,
        updatedAt: "2026-11-02T10:00:00Z",
      },
    ],
  });

async function openDrawer() {
  fireEvent.click(await screen.findByRole("button", { name: "See store values" }));
  return screen.findByRole("dialog", { name: /Store values/ });
}

describe("S2 AC1 the store values drawer", () => {
  test("opens from the page: each store's raw value beside the organization value", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    const store = within(drawer).getByRole("region", { name: "Nasr City" });
    expect(within(store).getByText("99.00 EGP")).toBeTruthy();
    expect(within(store).getByText("120.50 EGP")).toBeTruthy();
    expect(within(store).getByText("Off")).toBeTruthy();
    expect(within(store).getByText("Enabled")).toBeTruthy();
    // the tax category is not overridden, so it is no deviation (nothing resolved)
    expect(within(store).queryByText("Tax category")).toBeNull();
    expect(screen.getByTestId("where").textContent).toContain("panel=stores");
  });
  test("lists only the stores in the detail response, the store in scope first and marked", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    detailRead.mockResolvedValue(twoStores());
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    const regions = within(drawer).getAllByRole("region");
    expect(regions.map((r) => r.getAttribute("aria-label"))).toEqual(["Nasr City", "Maadi"]);
    expect(within(regions[0]).getByText("Store in view")).toBeTruthy();
    expect(within(regions[1]).queryByText("Store in view")).toBeNull();
    expect(within(regions[1]).getByText("reduced").parentElement?.textContent).toBe(
      "Not decided yet (saved text: reduced)",
    );
    expect(within(regions[1]).getByText("14%")).toBeTruthy();
  });
  test("a retired product no store changes has no opener; the page says so", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }, { status: "retired" }));
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText(/No store sets its own values/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "See store values" })).toBeNull();
  });
  test("S3b a person who may set store values gets the opener even when no store sets any", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }));
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText(/No store sets its own values/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "See store values" })).toBeTruthy();
  });
  test("from the inspector with a store in scope: a link to the page's drawer", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    listRead.mockResolvedValue(
      page([
        row(P1, "Olive oil 1L", {
          storeView: {
            effectivePrice: money("99.00"),
            effectiveActive: false,
            effectiveTaxCategory: "standard",
            hasOverride: true,
          },
        }),
      ]),
    );
    mount("/next/products");
    fireEvent.click(await screen.findByRole("link", { name: "Olive oil 1L" }));
    const insp = await screen.findByRole("complementary");
    const link = within(insp).getByRole("link", { name: "See store values" });
    expect(link).toHaveProperty(
      "href",
      expect.stringContaining(`/next/products/product/${P1}?panel=stores`),
    );
    // the inspector itself still reads nothing
    expect(detailRead).not.toHaveBeenCalled();
    fireEvent.click(link);
    const drawer = await screen.findByRole("dialog", { name: /Store values/ });
    expect(within(drawer).getByRole("region", { name: "Nasr City" })).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(1);
  });
  test("All stores: the inspector offers no store values link", async () => {
    mount("/next/products");
    fireEvent.click(await screen.findByRole("link", { name: "Olive oil 1L" }));
    const insp = await screen.findByRole("complementary");
    expect(within(insp).queryByRole("link", { name: "See store values" })).toBeNull();
  });
});

describe("S2 AC2 and AC3 no request, no editable control", () => {
  test("opening and closing the drawer makes no request", async () => {
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    await waitFor(() => expect(trackingRead).toHaveBeenCalledTimes(1));
    const before = storeRequests();
    const drawer = await openDrawer();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openDrawer();
    expect(storeRequests()).toBe(before);
    expect(detailRead).toHaveBeenCalledTimes(1);
  });
  test("a deep link opens the drawer on the page's one detail read", async () => {
    mount(`/next/products/product/${P1}?panel=stores`);
    expect(await screen.findByRole("dialog", { name: /Store values/ })).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(1);
    expect(listRead).not.toHaveBeenCalled();
  });
  test("the drawer has no input or save until a store's Change; no classic link", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    expect(within(drawer).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(drawer).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(drawer).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(drawer).queryAllByRole("spinbutton")).toHaveLength(0);
    expect(within(drawer).queryByRole("button", { name: /save/i })).toBeNull();
    expect(within(drawer).queryByRole("link")).toBeNull();
  });
  test("a deep link with no store values and no opener: closing lands focus on the heading", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }, { status: "retired" }));
    mount(`/next/products/product/${P1}?panel=stores`);
    const drawer = await screen.findByRole("dialog", { name: /Store values/ });
    expect(within(drawer).getByText(/No store sets its own values/)).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Store values" })),
    );
  });
  test("focus returns to the opener even when the click did not focus it (Safari)", async () => {
    mount(`/next/products/product/${P1}`);
    const opener = await screen.findByRole("button", { name: "See store values" });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(opener);
    const drawer = await screen.findByRole("dialog", { name: /Store values/ });
    fireEvent.click(within(drawer).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
  test("opened from the page, closing goes back one history entry (Back closes it)", async () => {
    mount(`/next/products/product/${P1}`);
    fireEvent.click(await screen.findByRole("button", { name: "See store values" }));
    await screen.findByRole("dialog", { name: /Store values/ });
    expect(screen.getByTestId("where").textContent).toContain("panel=stores");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("where").textContent).toBe(`/next/products/product/${P1}`);
  });
  test("two close requests before the URL updates go back only one entry", async () => {
    mount(["/elsewhere", `/next/products/product/${P1}`]);
    fireEvent.click(await screen.findByRole("button", { name: "See store values" }));
    const drawer = await screen.findByRole("dialog", { name: /Store values/ });
    const close = within(drawer).getByRole("button", { name: "Close" });
    act(() => {
      close.click();
      close.click();
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("where").textContent).toBe(`/next/products/product/${P1}`);
  });
  test("a retired product: the drawer shows the values and no change link", async () => {
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    expect(within(drawer).getByRole("region", { name: "Nasr City" })).toBeTruthy();
    expect(within(drawer).queryByRole("link", { name: "Set store values" })).toBeNull();
  });
  test("Esc closes the drawer and focus returns to the opener", async () => {
    mount(`/next/products/product/${P1}`);
    const opener = await screen.findByRole("button", { name: "See store values" });
    opener.focus();
    fireEvent.click(opener);
    const drawer = await screen.findByRole("dialog", { name: /Store values/ });
    expect(drawer.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(screen.getByTestId("where").textContent).not.toContain("panel=");
  });
});

describe("S2 AC4 tracking profile: one read, owner and tenant admin only", () => {
  for (const [r, a] of [
    ["owner", "all"],
    ["tenant_admin", "all"],
    ["tenant_admin", "specific"],
  ] as const) {
    test(`${r} (${a} stores): exactly one read and a Tracking profile section`, async () => {
      role = r;
      access = a;
      mount(`/next/products/product/${P1}`);
      const section = await screen.findByRole("region", { name: "Tracking profile" });
      expect(await within(section).findByText("Can still change")).toBeTruthy();
      expect(trackingRead).toHaveBeenCalledTimes(1);
      expect(trackingRead).toHaveBeenCalledWith(P1);
    });
  }
  test("store manager: no read and no section", async () => {
    role = "store_manager";
    access = "specific";
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.queryByRole("region", { name: "Tracking profile" })).toBeNull();
    expect(trackingRead).not.toHaveBeenCalled();
  });
});

describe("S2 AC5 tracking profile states", () => {
  test("loaded and locked: says why", async () => {
    trackingRead.mockResolvedValue(profile(true));
    mount(`/next/products/product/${P1}`);
    const section = await screen.findByRole("region", { name: "Tracking profile" });
    expect(await within(section).findByText("Locked")).toBeTruthy();
    expect(within(section).getByText(/stock movements or sales/)).toBeTruthy();
  });
  test("a 404 reads as not available, non-disclosing", async () => {
    trackingRead.mockResolvedValue(profile(false, 404));
    mount(`/next/products/product/${P1}`);
    const section = await screen.findByRole("region", { name: "Tracking profile" });
    expect(await within(section).findByText("The tracking profile is not available.")).toBeTruthy();
    expect(within(section).queryByText(/req-7/)).toBeNull();
  });
  test("a 429 says wait while the shared window runs, with no retry", async () => {
    trackingRead.mockResolvedValue(profile(false, 429));
    rateActive = true;
    mount(`/next/products/product/${P1}`);
    const section = await screen.findByRole("region", { name: "Tracking profile" });
    expect(await within(section).findByText(/Too many requests for now/)).toBeTruthy();
    expect(within(section).queryByRole("button")).toBeNull();
  });
  test("after the window a 429 offers a retry", async () => {
    trackingRead.mockResolvedValue(profile(false, 429));
    mount(`/next/products/product/${P1}`);
    const section = await screen.findByRole("region", { name: "Tracking profile" });
    expect(await within(section).findByRole("button", { name: "Try again" })).toBeTruthy();
  });
  test("a later 404 hides the values read before", async () => {
    trackingRead.mockResolvedValueOnce(profile(true)).mockResolvedValue(profile(false, 404));
    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <TrackingSection
          c={productsCopyFor("en")}
          tenantId="t1"
          memberRole="owner"
          productId={P1}
        />
      </QueryClientProvider>,
    );
    const section = await screen.findByRole("region", { name: "Tracking profile" });
    expect(await within(section).findByText("Locked")).toBeTruthy();
    await qc.invalidateQueries({ queryKey: ["catalog"] });
    expect(await within(section).findByText("The tracking profile is not available.")).toBeTruthy();
    expect(within(section).queryByText("Locked")).toBeNull();
  });
  test("any other failure: the request id and a retry that reads again", async () => {
    trackingRead.mockResolvedValueOnce(profile(false, 500)).mockResolvedValue(profile(true));
    mount(`/next/products/product/${P1}`);
    const section = await screen.findByRole("region", { name: "Tracking profile" });
    expect(await within(section).findByText("req-7")).toBeTruthy();
    fireEvent.click(within(section).getByRole("button"));
    expect(await within(section).findByText("Locked")).toBeTruthy();
    expect(trackingRead).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------------------------
// RT-1741 (S3a) edit and retire on the product page.

const failed = (status: number, code?: string, requestId = "req-w") => ({
  status,
  data: undefined,
  error: { error: { code, request_id: requestId } },
});

async function openEdit() {
  mount(`/next/products/product/${P1}`);
  fireEvent.click(await screen.findByRole("button", { name: "Edit product" }));
  return screen.findByRole("dialog", { name: /Edit product/ });
}

const nameBox = (sheet: HTMLElement) => within(sheet).getByRole("textbox", { name: /Name/ });

describe("S3a AC1 roles: edit and retire for owner and tenant admin only", () => {
  for (const r of ["owner", "tenant_admin"]) {
    test(`${r}: Edit and Retire`, async () => {
      role = r;
      mount(`/next/products/product/${P1}`);
      expect(await screen.findByRole("button", { name: "Edit product" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retire product" })).toBeTruthy();
    });
  }
  test("store manager: neither (store staff are denied the workspace, AC1 of S1)", async () => {
    role = "store_manager";
    access = "specific";
    mount(`/next/products/product/${P1}?panel=edit`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.queryByRole("button", { name: "Edit product" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retire product" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("a retired product: no write control, even with ?panel=edit", async () => {
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}?panel=edit`);
    expect(await screen.findByText(/This product is retired/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit product" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retire product" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("S3a AC2 one command, only what changed, the detail from its answer", () => {
  test("text from before the fixed list reads as undecided and is sent only when one is picked (RTV-125)", async () => {
    detailRead.mockResolvedValue(detail({}, { taxCategory: "VAT14" }));
    updateWrite.mockResolvedValue(detail({}, { taxCategory: "zero_rated" }));
    const sheet = await openEdit();
    const tax = within(sheet).getByRole("combobox", { name: /Tax category/ });
    expect((tax as HTMLSelectElement).selectedOptions[0]?.textContent).toBe("Not decided yet");
    expect(within(sheet).getByText(/The saved text is “VAT14”/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    expect(updateWrite).not.toHaveBeenCalled();
    fireEvent.change(tax, { target: { value: "zero_rated" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(updateWrite).toHaveBeenCalledWith(P1, {
        expectedUpdatedAt: "2026-12-06T10:00:00Z",
        taxCategory: "zero_rated",
      }),
    );
  });
  test("edit: one PATCH with the precondition and the name only; no follow-up read", async () => {
    updateWrite.mockResolvedValue(
      detail({}, { name: "Olive oil 2L", updatedAt: "2026-12-08T10:00:00Z" }),
    );
    const sheet = await openEdit();
    await waitFor(() => expect(document.activeElement).toBe(nameBox(sheet)));
    fireEvent.change(nameBox(sheet), { target: { value: "Olive oil 2L " } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updateWrite).toHaveBeenCalledTimes(1);
    expect(updateWrite).toHaveBeenCalledWith(P1, {
      expectedUpdatedAt: "2026-12-06T10:00:00Z",
      name: "Olive oil 2L",
    });
    expect(screen.getByRole("heading", { level: 1, name: "Olive oil 2L" })).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("Changes saved").length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit product" })),
    );
  });
  test("edit: the enabled switch and the brand clear are sent as such", async () => {
    updateWrite.mockResolvedValue(detail({}, { status: "inactive" }));
    detailRead.mockResolvedValue(detail({}, { brandId: OTHER, brandName: "Nile" }));
    const sheet = await openEdit();
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Enabled" }));
    fireEvent.change(within(sheet).getByRole("combobox", { name: "Brand" }), {
      target: { value: "" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateWrite).toHaveBeenCalledTimes(1));
    expect(updateWrite.mock.calls[0]?.[1]).toEqual({
      expectedUpdatedAt: "2026-12-06T10:00:00Z",
      brandId: null,
      isActive: false,
    });
  });
  test("retire: one command with the precondition after a confirm that states the consequence", async () => {
    retireWrite.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Retire product" }));
    const dialog = await screen.findByRole("alertdialog", { name: /Retire \u2068?Olive oil 1L/ });
    expect(within(dialog).getByText(/The POS stops offering this item/)).toBeTruthy();
    expect(within(dialog).getByText("Its store values stay as they are.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, retire item" }));
    expect(await screen.findByText(/This product is retired/)).toBeTruthy();
    expect(retireWrite).toHaveBeenCalledTimes(1);
    expect(retireWrite).toHaveBeenCalledWith(P1, "2026-12-06T10:00:00Z");
    expect(detailRead).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Edit product" })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });
  test("retire: Cancel sends nothing", async () => {
    mount(`/next/products/product/${P1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Retire product" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(retireWrite).not.toHaveBeenCalled();
  });
});

describe("S3a AC3 concurrency and errors, nothing retried on its own", () => {
  test("a stale edit keeps what was typed; Reload reads once and merges", async () => {
    updateWrite.mockResolvedValue(failed(409, "stale_write"));
    const sheet = await openEdit();
    fireEvent.change(nameBox(sheet), { target: { value: "Mine" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    expect(await within(sheet).findByText(/changed since you opened it/)).toBeTruthy();
    expect(nameBox(sheet)).toHaveProperty("value", "Mine");
    expect(detailRead).toHaveBeenCalledTimes(1);
    detailRead.mockResolvedValue(
      detail({ description: "fresh" }, { updatedAt: "2026-12-07T10:00:00Z" }),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Reload" }));
    expect(await within(sheet).findByText(/The latest version is loaded/)).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(2);
    expect(nameBox(sheet)).toHaveProperty("value", "Mine");
    expect(within(sheet).getByRole("textbox", { name: /Description/ })).toHaveProperty(
      "value",
      "fresh",
    );
    updateWrite.mockResolvedValue(detail({}, { name: "Mine" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateWrite).toHaveBeenCalledTimes(2));
    expect(updateWrite.mock.calls[1]?.[1]).toEqual({
      expectedUpdatedAt: "2026-12-07T10:00:00Z",
      name: "Mine",
    });
  });
  test("a refused brand returns to its field, which takes focus", async () => {
    updateWrite.mockResolvedValue(failed(422, "brand_unavailable"));
    // Listed on the first read; the read after the refusal no longer has it.
    brandsRead.mockResolvedValueOnce({
      status: 200,
      data: { items: [{ brandId: OTHER, name: "Gone", status: "active" }] },
    });
    const sheet = await openEdit();
    const brand = within(sheet).getByRole("combobox", { name: "Brand" });
    await within(sheet).findByRole("option", { name: "Gone" });
    fireEvent.change(brand, { target: { value: OTHER } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(brand.getAttribute("aria-invalid")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(brand));
    expect(updateWrite).toHaveBeenCalledTimes(1);
    // The list is read again without the brand: the refused option keeps its name, never the id.
    await waitFor(() => expect(brandsRead).toHaveBeenCalledTimes(2));
    expect(within(sheet).getByRole("option", { name: "Gone (unavailable)" })).toBeTruthy();
  });
  test("a stale edit whose Reload finds the product retired: the sheet stays, says so, locks", async () => {
    updateWrite.mockResolvedValue(failed(409, "stale_write"));
    mount(["/elsewhere", `/next/products/product/${P1}`]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit product" }));
    const sheet = await screen.findByRole("dialog", { name: /Edit product/ });
    fireEvent.change(nameBox(sheet), { target: { value: "Mine" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await within(sheet).findByText(/changed since you opened it/);
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Reload" }));
    expect(await within(sheet).findByText(/can no longer be changed/)).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText(/This product is retired/)).toBeTruthy();
    // Back now leaves the page: nothing holds it.
    fireEvent.click(screen.getByTestId("history-back"));
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("during the shared rate-limit window Save and the retire confirm are disabled", async () => {
    rateActive = true;
    const sheet = await openEdit();
    fireEvent.change(nameBox(sheet), { target: { value: "X" } });
    const save = within(sheet).getByRole("button", { name: "Save changes" });
    expect(save).toHaveProperty("disabled", true);
    // Enter in a field submits the form even with the button disabled: still nothing is sent.
    fireEvent.submit((save as HTMLButtonElement).form as HTMLFormElement);
    expect(updateWrite).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Retire product" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Yes, retire item" })).toHaveProperty(
      "disabled",
      true,
    );
  });
  for (const [status, code, text] of [
    [404, undefined, /no longer available to you/],
    [429, undefined, /Too many requests/],
    [403, "origin_rejected", /./],
    [500, undefined, /nothing was saved/],
  ] as const) {
    test(`${status}: a persistent line with the request id, no retry`, async () => {
      updateWrite.mockResolvedValue(failed(status, code, "req-77"));
      const sheet = await openEdit();
      fireEvent.change(nameBox(sheet), { target: { value: "X" } });
      fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
      const line = await within(sheet).findByRole("alert");
      expect(line.textContent).toMatch(text);
      expect(line.textContent).toContain("req-77");
      expect(updateWrite).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("dialog", { name: /Edit product/ })).toBeTruthy();
    });
  }
  test("a stale retire stays in the dialog; Reload reads again and asks again", async () => {
    retireWrite.mockResolvedValue(failed(409, "stale_write"));
    mount(`/next/products/product/${P1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Retire product" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, retire item" }));
    expect(await within(dialog).findByText(/then decide again/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
    expect(await within(dialog).findByText(/Retire again if you still want to/)).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(2);
    expect(retireWrite).toHaveBeenCalledTimes(1);
  });
});

describe("S3a AC7 the form: focus, Esc and unsaved changes", () => {
  test("a blocked submit sends nothing and focuses the first invalid field", async () => {
    const sheet = await openEdit();
    fireEvent.change(nameBox(sheet), { target: { value: "  " } });
    within(sheet).getByRole("button", { name: "Save changes" }).focus();
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(document.activeElement).toBe(nameBox(sheet)));
    expect(within(sheet).getByText("Enter the item name.")).toBeTruthy();
    expect(updateWrite).not.toHaveBeenCalled();
  });
  test("no change: says so and sends nothing", async () => {
    const sheet = await openEdit();
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    expect(await within(sheet).findByText("There are no changes to save.")).toBeTruthy();
    expect(updateWrite).not.toHaveBeenCalled();
  });
  test("Esc with no change closes at once", async () => {
    await openEdit();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  test("Esc with changes asks; Keep editing keeps them; Discard closes", async () => {
    const sheet = await openEdit();
    fireEvent.change(nameBox(sheet), { target: { value: "Typed" } });
    fireEvent.keyDown(document, { key: "Escape" });
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(nameBox(sheet)).toHaveProperty("value", "Typed");
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("where").textContent).toBe(`/next/products/product/${P1}`);
    expect(updateWrite).not.toHaveBeenCalled();
  });
  test("Back with changes comes back to the sheet with what was typed, and asks", async () => {
    const sheet = await openEdit();
    fireEvent.change(nameBox(sheet), { target: { value: "Typed" } });
    fireEvent.click(screen.getByTestId("history-back"));
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    expect(screen.getByTestId("where").textContent).toContain("panel=edit");
    expect(nameBox(screen.getByRole("dialog", { name: /Edit product/ }))).toHaveProperty(
      "value",
      "Typed",
    );
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("where").textContent).toBe(`/next/products/product/${P1}`);
  });
  test("after Back brought the sheet back, Discard leaves no extra history entry", async () => {
    mount(["/elsewhere", `/next/products/product/${P1}`]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit product" }));
    const sheet = await screen.findByRole("dialog", { name: /Edit product/ });
    fireEvent.change(nameBox(sheet), { target: { value: "Typed" } });
    fireEvent.click(screen.getByTestId("history-back"));
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("where").textContent).toBe(`/next/products/product/${P1}`);
    fireEvent.click(screen.getByTestId("history-back"));
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("Back with no change simply closes", async () => {
    await openEdit();
    fireEvent.click(screen.getByTestId("history-back"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

// RTV-124 the default price on the product page.

async function openPrice() {
  mount(`/next/products/product/${P1}`);
  fireEvent.click(await screen.findByRole("button", { name: "Change price" }));
  return screen.findByRole("dialog", { name: /Change price/ });
}
const priceBox = (sheet: HTMLElement) => within(sheet).getByRole("textbox", { name: /New price/ });
const review = (sheet: HTMLElement, typed: string) => {
  fireEvent.change(priceBox(sheet), { target: { value: typed } });
  fireEvent.click(within(sheet).getByRole("button", { name: "Review change" }));
};
/** Type, review, and send from the question that states old and new. */
async function sendPrice(sheet: HTMLElement, typed: string) {
  review(sheet, typed);
  const ask = await screen.findByRole("alertdialog", { name: "Change this price?" });
  fireEvent.click(within(ask).getByRole("button", { name: "Change price" }));
}

describe("RTV-124 the default price", () => {
  for (const [r, a, offered] of [
    ["owner", "all", true],
    ["tenant_admin", "all", true],
    ["tenant_admin", "specific", false],
    ["store_manager", "specific", false],
  ] as const) {
    test(`${r}, ${a} stores: ${offered ? "offered" : "not offered, not even by a link"}`, async () => {
      role = r;
      access = a;
      mount(`/next/products/product/${P1}?panel=price`);
      await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
      expect(screen.queryByRole("dialog") !== null).toBe(offered);
      expect(document.getElementById("d-prod-price-open") !== null).toBe(offered);
    });
  }
  test("a retired product: no control", async () => {
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}?panel=price`);
    await screen.findByText(/This product is retired/);
    expect(screen.queryByRole("button", { name: "Change price" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("asks with old and new, then sends one exact amount; the page shows the server's answer", async () => {
    priceWrite.mockResolvedValue(
      detail({}, { defaultPrice: money("135.2500"), updatedAt: "2026-12-08T10:00:00Z" }),
    );
    const sheet = await openPrice();
    await waitFor(() => expect(document.activeElement).toBe(priceBox(sheet)));
    expect(within(sheet).getByText("120.50 EGP")).toBeTruthy();
    review(sheet, " ١٣٥٫٢٥ ");
    const ask = await screen.findByRole("alertdialog", { name: "Change this price?" });
    expect(priceWrite).not.toHaveBeenCalled();
    expect(within(ask).getByText("120.50 EGP")).toBeTruthy();
    expect(within(ask).getByText("135.25 EGP")).toBeTruthy();
    expect(within(ask).getByText(/A store with its own price keeps it/)).toBeTruthy();
    expect(within(ask).getByText(/Tills get the new price within about an hour/)).toBeTruthy();
    const yes = within(ask).getByRole("button", { name: "Change price" });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(priceWrite.mock.calls).toEqual([
      [P1, { expectedUpdatedAt: "2026-12-06T10:00:00Z", price: money("135.25") }],
    ]);
    expect(screen.getByText("135.25 EGP")).toBeTruthy();
    expect(screen.getAllByText("Price changed").length).toBeGreaterThan(0);
    expect(detailRead).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change price" })),
    );
  });
  test("a first price is asked for in EGP", async () => {
    detailRead.mockResolvedValue(detail({}, { defaultPrice: null }));
    priceWrite.mockResolvedValue(detail());
    const sheet = await openPrice();
    expect(within(sheet).getByText("No price")).toBeTruthy();
    await sendPrice(sheet, "5");
    await waitFor(() => expect(priceWrite).toHaveBeenCalledTimes(1));
    expect(priceWrite.mock.calls[0]?.[1].price).toEqual(money("5"));
  });
  test("Cancel in the question sends nothing and keeps what was typed", async () => {
    const sheet = await openPrice();
    review(sheet, "99");
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(priceBox(sheet)).toHaveProperty("value", "99");
    expect(priceWrite).not.toHaveBeenCalled();
  });
  test("a price that cannot be sent: the field says so and takes focus, nothing is asked", async () => {
    const sheet = await openPrice();
    review(sheet, "12.345");
    expect(within(sheet).getByText("Use at most two decimal places.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(priceBox(sheet)));
    review(sheet, "120.5");
    expect(within(sheet).getByText("There are no changes to save.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(priceWrite).not.toHaveBeenCalled();
  });
  test("a refused price returns to the field, which takes focus", async () => {
    priceWrite.mockResolvedValue(failed(422, "price_not_allowed"));
    const sheet = await openPrice();
    await sendPrice(sheet, "900000000000000");
    expect(await within(sheet).findByText(/This price cannot be used/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(priceBox(sheet)));
  });
  for (const [status, code, text] of [
    [409, "pricing_authority_not_legacy", /moved to the new pricing/],
    [422, "currency_not_allowed", /already has other prices/],
    [404, undefined, /no longer available to you/],
    [400, "validation_error", /did not accept this request/],
  ] as const) {
    test(`${status} ${code ?? ""}: a line with the request id, what was typed stays, no retry`, async () => {
      priceWrite.mockResolvedValue(failed(status, code, "req-77"));
      const sheet = await openPrice();
      await sendPrice(sheet, "99");
      const line = await within(sheet).findByRole("alert");
      expect(line.textContent).toMatch(text);
      expect(line.textContent).toContain("req-77");
      expect(priceBox(sheet)).toHaveProperty("value", "99");
      await waitFor(() => expect(document.activeElement).toBe(priceBox(sheet)));
      expect(priceWrite).toHaveBeenCalledTimes(1);
    });
  }
  const lost = [
    ["no answer at all", () => priceWrite.mockRejectedValue(new Error("offline"))],
    ["a gateway error", () => priceWrite.mockResolvedValue(failed(504))],
  ] as const;
  for (const [what, lose] of lost) {
    test(`${what}: the price may have changed, so it is read again and shown`, async () => {
      lose();
      const sheet = await openPrice();
      detailRead.mockResolvedValue(
        detail({}, { defaultPrice: money("99.00"), updatedAt: "2026-12-08T10:00:00Z" }),
      );
      await sendPrice(sheet, "99");
      const line = await within(sheet).findByRole("alert");
      expect(line.textContent).toMatch(/could not confirm whether the price changed/);
      expect(line.textContent).not.toMatch(/nothing was saved/);
      expect(within(sheet).getByText("99.00 EGP")).toBeTruthy();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(detailRead).toHaveBeenCalledTimes(2);
      expect(priceWrite).toHaveBeenCalledTimes(1);
      // It did change: asking for the same price again sends nothing.
      fireEvent.click(within(sheet).getByRole("button", { name: "Review change" }));
      expect(await within(sheet).findByText("There are no changes to save.")).toBeTruthy();
      expect(priceWrite).toHaveBeenCalledTimes(1);
    });
  }
  test("no answer, and the read after it fails too: says to check before trying again", async () => {
    priceWrite.mockRejectedValue(new Error("offline"));
    const sheet = await openPrice();
    detailRead.mockResolvedValue(failed(500));
    await sendPrice(sheet, "99");
    const line = await within(sheet).findByRole("alert");
    expect(line.textContent).toMatch(/check the current price before you try again/);
    expect(priceBox(sheet)).toHaveProperty("value", "99");
  });
  test("nothing can be reviewed while Reload is still reading", async () => {
    priceWrite.mockResolvedValue(failed(409, "stale_write"));
    const sheet = await openPrice();
    await sendPrice(sheet, "99");
    await within(sheet).findByText(/changed since you opened it/);
    let answer: (v: unknown) => void = () => {};
    detailRead.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Reload" }));
    const reviewButton = within(sheet).getByRole("button", { name: "Review change" });
    await waitFor(() => expect(reviewButton).toHaveProperty("disabled", true));
    fireEvent.submit((reviewButton as HTMLButtonElement).form as HTMLFormElement);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    answer(detail({}, { defaultPrice: money("110.00") }));
    await waitFor(() => expect(reviewButton).toHaveProperty("disabled", false));
  });
  test("stale: Reload shows the price it has now, keeps what was typed, and asks again", async () => {
    priceWrite.mockResolvedValue(failed(409, "stale_write"));
    const sheet = await openPrice();
    await sendPrice(sheet, "99");
    await within(sheet).findByText(/changed since you opened it/);
    detailRead.mockResolvedValue(
      detail({}, { defaultPrice: money("110.00"), updatedAt: "2026-12-07T10:00:00Z" }),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "Reload" }));
    expect(await within(sheet).findByText(/The latest version is loaded/)).toBeTruthy();
    expect(within(sheet).getByText("110.00 EGP")).toBeTruthy();
    expect(priceBox(sheet)).toHaveProperty("value", "99");
    priceWrite.mockResolvedValue(detail({}, { defaultPrice: money("99.00") }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Review change" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("110.00 EGP")).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Change price" }));
    await waitFor(() => expect(priceWrite).toHaveBeenCalledTimes(2));
    expect(priceWrite.mock.calls[1]?.[1].expectedUpdatedAt).toBe("2026-12-07T10:00:00Z");
  });
  test("found retired: the sheet stays, says so and locks", async () => {
    priceWrite.mockResolvedValue(failed(409, "product_retired"));
    const sheet = await openPrice();
    await sendPrice(sheet, "99");
    expect(await within(sheet).findByText(/can no longer be changed/)).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Review change" })).toHaveProperty(
      "disabled",
      true,
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Close" })),
    );
  });
  test("Esc with a typed price asks before dropping it", async () => {
    const sheet = await openPrice();
    fireEvent.change(priceBox(sheet), { target: { value: "99" } });
    fireEvent.keyDown(document, { key: "Escape" });
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(priceWrite).not.toHaveBeenCalled();
  });
});

// RT-1741 (S3b) store values and codes on the product page.

const noPriceOverride = (over: Record<string, unknown> = {}) => ({
  storeId: STORE,
  price: null,
  isActive: false,
  taxCategory: null,
  updatedAt: "2026-11-02T10:00:00Z",
  ...over,
});

async function changeStore(name = "Nasr City") {
  const drawer = await openDrawer();
  fireEvent.click(within(drawer).getByRole("button", { name: `Change ${name}` }));
  return drawer;
}

describe("S3b store values: one store at a time, only what changed", () => {
  test("availability change: one PUT with the precondition; the drawer shows the answer", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()] }));
    upsertWrite.mockResolvedValue(
      detail({
        storeOverrides: [noPriceOverride({ isActive: true, updatedAt: "2026-12-08T10:00:00Z" })],
      }),
    );
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: "Available" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    await waitFor(() => expect(upsertWrite).toHaveBeenCalledTimes(1));
    expect(upsertWrite).toHaveBeenCalledWith(P1, STORE, {
      expectedUpdatedAt: "2026-11-02T10:00:00Z",
      isActive: true,
    });
    await waitFor(() =>
      expect(within(drawer).queryByRole("button", { name: "Available" })).toBeNull(),
    );
    expect(detailRead).toHaveBeenCalledTimes(1);
  });
  test("the price is read-only: no price input, the organization price beside it", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    expect(within(drawer).queryByRole("spinbutton")).toBeNull();
    expect(within(drawer).queryByRole("textbox", { name: /price/i })).toBeNull();
    expect(within(drawer).getByText(/has its own price/)).toBeTruthy();
  });
  test("store manager: availability only, no tax category input", async () => {
    role = "store_manager";
    access = "specific";
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    expect(within(drawer).getByRole("button", { name: "Available" })).toBeTruthy();
    expect(within(drawer).queryByRole("textbox")).toBeNull();
  });
  test("a deviation with a price cannot be removed here; one without can, after a confirm", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()] }));
    overrideRetireWrite.mockResolvedValue(detail({ storeOverrides: [] }));
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: /Remove/ }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: /Yes/ }));
    await waitFor(() =>
      expect(overrideRetireWrite).toHaveBeenCalledWith(P1, STORE, "2026-11-02T10:00:00Z"),
    );
  });
  test("Esc on the remove confirm closes the confirm only, not the drawer or the form", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()] }));
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: /Remove/ }));
    const confirm = await screen.findByRole("alertdialog");
    await waitFor(() => expect(confirm.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("dialog", { name: /Store values/ })).toBe(drawer);
    expect(within(drawer).getByRole("button", { name: "Save store values" })).toBeTruthy();
    expect(overrideRetireWrite).not.toHaveBeenCalled();
  });
  test("with a price the remove action is not offered", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    expect(within(drawer).queryByRole("button", { name: /Remove/ })).toBeNull();
  });
  test("new values only for the store in scope; without one, the drawer says to choose", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }));
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    expect(within(drawer).getByText(/Choose a store at the top/)).toBeTruthy();
    expect(within(drawer).queryByRole("button", { name: /Set values for/ })).toBeNull();
  });
  test("the store in scope with no values: Set values creates one with a null precondition", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }));
    upsertWrite.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()] }));
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    fireEvent.click(within(drawer).getByRole("button", { name: "Set values for Nasr City" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Not available" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    await waitFor(() =>
      expect(upsertWrite).toHaveBeenCalledWith(P1, STORE, {
        expectedUpdatedAt: null,
        isActive: false,
      }),
    );
  });
  test("saving the first store value keeps the drawer; focus goes to the new Change", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    detailRead.mockResolvedValue(detail({ storeOverrides: [], identifiers: [] }));
    upsertWrite.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()], identifiers: [] }));
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    fireEvent.click(within(drawer).getByRole("button", { name: "Set values for Nasr City" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Not available" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(drawer).getByRole("button", { name: "Change Nasr City" }),
      ),
    );
    expect(drawer.isConnected).toBe(true);
    // The saved form left no draft: Back closes the drawer without asking.
    fireEvent.click(screen.getByTestId("history-back"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  test("tax category: the fixed list; following the organization clears the store's own (RTV-125)", async () => {
    detailRead.mockResolvedValue(
      detail({ storeOverrides: [noPriceOverride({ taxCategory: "exempt" })] }),
    );
    upsertWrite.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()] }));
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    const tax = within(drawer).getByRole("combobox", { name: /Tax category/ });
    expect((tax as HTMLSelectElement).value).toBe("exempt");
    const options = within(tax).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Follow the organization (14%)",
      "14%",
      "Zero-rated",
      "Exempt",
      "Another rate or schedule tax",
    ]);
    fireEvent.change(tax, { target: { value: "" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    await waitFor(() =>
      expect(upsertWrite).toHaveBeenCalledWith(P1, STORE, {
        expectedUpdatedAt: "2026-11-02T10:00:00Z",
        taxCategory: null,
      }),
    );
  });
  test("unsaved changes: Esc asks first, Keep editing keeps them, Discard closes", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: "Available" }));
    fireEvent.keyDown(document, { key: "Escape" });
    const ask = await screen.findByRole("alertdialog", { name: /Discard/ });
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(
      within(drawer).getByRole("button", { name: "Available" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(upsertWrite).not.toHaveBeenCalled();
  });
  test("Back with unsaved store values: the drawer comes back with the form and asks", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: "Available" }));
    fireEvent.click(screen.getByTestId("history-back"));
    const ask = await screen.findByRole("alertdialog", { name: /Discard/ });
    expect(screen.getByTestId("where").textContent).toContain("panel=stores");
    const back = screen.getByRole("dialog", { name: /Store values/ });
    expect(
      within(back).getByRole("button", { name: "Available" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  test("Change moves focus into that store's form", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(drawer).getByRole("heading", { name: /Values for Nasr City/ }),
      ),
    );
  });
  test("a store whose values went meanwhile keeps its form (Cancel reachable), but cannot create", async () => {
    activeStore = { id: OTHER, name: "Maadi" };
    upsertWrite.mockResolvedValue(failed(409, "stale_write"));
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: "Available" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    const reload = await within(drawer).findByRole("button", { name: /Reload/ });
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }));
    fireEvent.click(reload);
    await waitFor(() => expect(detailRead).toHaveBeenCalledTimes(2));
    const save = await within(drawer).findByRole("button", { name: "Save store values" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(true));
    expect(within(drawer).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });
  test("Cancel leaves the form only; focus returns to that store's Change", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(drawer).getByRole("button", { name: "Change Nasr City" }),
      ),
    );
  });
  test("a stale write keeps the change and offers Reload; nothing is read on its own", async () => {
    upsertWrite.mockResolvedValue(failed(409, "stale_write"));
    mount(`/next/products/product/${P1}`);
    const drawer = await changeStore();
    fireEvent.click(within(drawer).getByRole("button", { name: "Available" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    expect(await within(drawer).findByRole("button", { name: /Reload/ })).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(1);
    expect(
      within(drawer).getByRole("button", { name: "Available" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });
});

async function openAddCode() {
  mount(`/next/products/product/${P1}`);
  fireEvent.click(await screen.findByRole("button", { name: "Add identifier" }));
  return screen.findByRole("dialog", { name: /Add identifier/ });
}

describe("S3b codes: add and retire for owner and tenant admin", () => {
  test("add: the value exactly as typed, tenant-wide by default, one POST", async () => {
    addCodeWrite.mockResolvedValue(detail());
    const sheet = await openAddCode();
    expect(screen.getByTestId("where").textContent).toContain("panel=codes");
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "00ABc-1" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    await waitFor(() => expect(addCodeWrite).toHaveBeenCalledTimes(1));
    expect(addCodeWrite).toHaveBeenCalledWith(P1, {
      identifierType: "barcode",
      value: "00ABc-1",
      storeId: null,
      sourceSystem: null,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  test("a store-scoped code names the chosen store", async () => {
    addCodeWrite.mockResolvedValue(detail());
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("combobox", { name: /Applies to/ }), {
      target: { value: OTHER },
    });
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "77" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    await waitFor(() => expect(addCodeWrite.mock.calls[0]?.[1]).toMatchObject({ storeId: OTHER }));
  });
  test("external POS id: source system required, no store choice", async () => {
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("combobox", { name: /Type/ }), {
      target: { value: "external_pos_id" },
    });
    expect(within(sheet).queryByRole("combobox", { name: /Applies to/ })).toBeNull();
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "X1" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    expect(await within(sheet).findByText("Enter the source system.")).toBeTruthy();
    expect(addCodeWrite).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(sheet).getByRole("textbox", { name: /Source system/ }),
      ),
    );
  });
  test("a value with spaces at its ends is named, never trimmed", async () => {
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: " 12" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    expect(await within(sheet).findByText(/starts or ends with a space/)).toBeTruthy();
    expect(addCodeWrite).not.toHaveBeenCalled();
  });
  test("Arabic-Indic digits in a barcode: a warning, still sent as typed", async () => {
    addCodeWrite.mockResolvedValue(detail());
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "٠١٢" },
    });
    expect(within(sheet).getByText(/digits other than 0-9/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    await waitFor(() => expect(addCodeWrite.mock.calls[0]?.[1]).toMatchObject({ value: "٠١٢" }));
  });
  test("Back with an unsaved code: the sheet comes back with what was typed and asks", async () => {
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "55" },
    });
    fireEvent.click(screen.getByTestId("history-back"));
    await screen.findByRole("alertdialog", { name: /Discard/ });
    const back = screen.getByRole("dialog", { name: /Add identifier/ });
    expect((within(back).getByRole("textbox", { name: /Value/ }) as HTMLInputElement).value).toBe(
      "55",
    );
  });
  test("a taken value (409 alias_conflict) is an error on the value, naming no other product", async () => {
    addCodeWrite.mockResolvedValue(failed(409, "alias_conflict"));
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "123" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    expect(await within(sheet).findByText("Already used by another item.")).toBeTruthy();
    expect(detailRead).toHaveBeenCalledTimes(1);
  });
  test("the taken error goes once the type changes (another key was never refused)", async () => {
    addCodeWrite.mockResolvedValue(failed(409, "alias_conflict"));
    const sheet = await openAddCode();
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "123" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    expect(await within(sheet).findByText("Already used by another item.")).toBeTruthy();
    fireEvent.change(within(sheet).getByRole("combobox", { name: /Type/ }), {
      target: { value: "sku" },
    });
    expect(within(sheet).queryByText("Already used by another item.")).toBeNull();
  });
  test("an external POS id shows its source system in the row and the retire action", async () => {
    detailRead.mockResolvedValue(
      detail({
        identifiers: [
          {
            identifierType: "external_pos_id",
            value: "123",
            storeId: null,
            sourceSystem: "legacy",
            createdAt: "2026-11-01T10:00:00Z",
          },
        ],
      }),
    );
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText("legacy")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Retire .*123 \(legacy\)/ })).toBeTruthy();
  });
  test("retire a code: a confirm naming it, then one POST with its full key", async () => {
    retireCodeWrite.mockResolvedValue(detail({ identifiers: [] }));
    mount(`/next/products/product/${P1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Retire Barcode 0006221" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Retire identifier" });
    expect(within(confirm).getByText("0006221")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Yes, retire identifier" }));
    await waitFor(() =>
      expect(retireCodeWrite).toHaveBeenCalledWith(P1, {
        identifierType: "barcode",
        value: "0006221",
        storeId: null,
        sourceSystem: null,
      }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add identifier" })),
    );
  });
  test("a code no longer active (404): says so, locks, reads the product when closed", async () => {
    retireCodeWrite.mockResolvedValue(failed(404));
    mount(`/next/products/product/${P1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Retire Barcode 0006221" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Yes, retire identifier" }));
    expect(await within(confirm).findByText(/no longer active on this item/)).toBeTruthy();
    expect(
      (within(confirm).getByRole("button", { name: "Yes, retire identifier" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(detailRead).toHaveBeenCalledTimes(1);
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(detailRead).toHaveBeenCalledTimes(2));
  });
  test("store manager and a retired product: no code controls, even with ?panel=codes", async () => {
    role = "store_manager";
    access = "specific";
    mount(`/next/products/product/${P1}?panel=codes`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.queryByRole("button", { name: "Add identifier" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    role = "owner";
    access = "all";
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}?panel=codes`);
    expect(await screen.findByText(/This product is retired/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// RT-1744 Back on the product page, in a data router (navigate resolves after the router commits).

function mountData(entries: InitialEntry[]) {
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
          { path: "/next/products/:view?/:item?", element: <ProductsPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: entries, initialIndex: entries.length - 1 },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ShellProvider
        value={{ adapter: adapter(ALL_PATHS), workspaces: [], pickScope: async () => true }}
      >
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const where = () => screen.getByTestId("where").textContent;
const back = () => fireEvent.click(screen.getByTestId("history-back"));
const editDialog = () => screen.findByRole("dialog", { name: /Edit product/ });

function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("RT-1744 AC1 a linked panel: Back closes it and stays on the page", () => {
  test("store values: the first Back closes the drawer, the second leaves the page", async () => {
    mountData(["/elsewhere", `/next/products/product/${P1}?panel=stores`]);
    expect(await screen.findByRole("dialog", { name: /Store values/ })).toBeTruthy();
    await waitFor(() => expect(where()).toContain("panel=stores"));
    back();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`/next/products/product/${P1}`);
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("edit: Cancel goes back one entry and stays on the page", async () => {
    mountData(["/elsewhere", `/next/products/product/${P1}?panel=edit`]);
    const sheet = await editDialog();
    await waitFor(() => expect(where()).toContain("panel=edit"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`/next/products/product/${P1}`);
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("a linked panel that does not show is left alone (store manager, ?panel=edit)", async () => {
    role = "store_manager";
    mountData(["/elsewhere", `/next/products/product/${P1}?panel=edit`]);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
});

describe("RT-1744 AC2 a linked form with changes comes back on Back", () => {
  test("edit: Back brings the sheet back with what was typed, and asks", async () => {
    mountData(["/elsewhere", `/next/products/product/${P1}?panel=edit`]);
    const sheet = await editDialog();
    await waitFor(() => expect(where()).toContain("panel=edit"));
    fireEvent.change(nameBox(sheet), { target: { value: "Typed" } });
    back();
    const ask = await screen.findByRole("alertdialog", { name: "Discard your changes?" });
    expect(where()).toContain("panel=edit");
    expect(nameBox(await editDialog())).toHaveProperty("value", "Typed");
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`/next/products/product/${P1}`);
  });
});

describe("RT-1744 AC3 Back during a save keeps the panel until it settles", () => {
  async function savePending() {
    const answer = deferred<unknown>();
    updateWrite.mockReturnValue(answer.promise);
    mountData(["/elsewhere", `/next/products/product/${P1}`]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit product" }));
    const sheet = await editDialog();
    fireEvent.change(nameBox(sheet), { target: { value: "Olive oil 2L" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateWrite).toHaveBeenCalledTimes(1));
    return { answer, sheet };
  }
  test("saved: the sheet stays while busy, then closes with the toast and no question", async () => {
    const { answer } = await savePending();
    back();
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    expect(screen.getByRole("dialog", { name: /Edit product/ })).toBeTruthy();
    await act(async () => {
      answer.resolve(detail({}, { name: "Olive oil 2L", updatedAt: "2026-12-08T10:00:00Z" }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByText("Changes saved")).toBeTruthy();
    expect(where()).toBe(`/next/products/product/${P1}`);
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("failed: the sheet keeps the values and the error, and the URL has the panel again", async () => {
    const { answer, sheet } = await savePending();
    back();
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    await act(async () => {
      answer.resolve(failed(409, "stale_write"));
    });
    expect(await within(sheet).findByText(/changed since you opened it/)).toBeTruthy();
    await waitFor(() => expect(where()).toContain("panel=edit"));
    expect(nameBox(sheet)).toHaveProperty("value", "Olive oil 2L");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // The form still holds changes: Back now asks, as for any open form.
    back();
    expect(await screen.findByRole("alertdialog", { name: "Discard your changes?" })).toBeTruthy();
    expect(where()).toContain("panel=edit");
  });
  test("Escape while the save is in flight does nothing", async () => {
    const { answer } = await savePending();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: /Edit product/ })).toBeTruthy();
    expect(where()).toContain("panel=edit");
    await act(async () => {
      answer.resolve(detail({}, { name: "Olive oil 2L", updatedAt: "2026-12-08T10:00:00Z" }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  test("Back twice leaves the page; the late answer does not move the page", async () => {
    const { answer } = await savePending();
    back();
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
    await act(async () => {
      answer.resolve(detail({}, { name: "Olive oil 2L", updatedAt: "2026-12-08T10:00:00Z" }));
    });
    expect(where()).toBe("/elsewhere");
  });
});

describe("RT-1744 review follow-ups", () => {
  test("a pushed entry (reload, Forward) is kept: one Back closes, the next leaves", async () => {
    mountData([
      "/elsewhere",
      `/next/products/product/${P1}`,
      {
        pathname: `/next/products/product/${P1}`,
        search: "?panel=stores",
        state: { vnextPanel: true },
      },
    ]);
    expect(await screen.findByRole("dialog", { name: /Store values/ })).toBeTruthy();
    back();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`/next/products/product/${P1}`);
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("before any click or key, a pasted link keeps its entry; the first key gives the panel one", async () => {
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { hasBeenActive: false },
    });
    try {
      const router = mountData(["/elsewhere", `/next/products/product/${P1}?panel=stores`]);
      expect(await screen.findByRole("dialog", { name: /Store values/ })).toBeTruthy();
      expect(router.state.historyAction).toBe("POP");
      // An event that did not activate the page (a touch that scrolled) changes nothing.
      fireEvent.pointerDown(window);
      expect(router.state.historyAction).toBe("POP");
      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { hasBeenActive: true },
      });
      fireEvent.keyDown(window, { key: "Tab" });
      await waitFor(() => expect(router.state.historyAction).toBe("PUSH"));
      // The router commits before React renders the location.
      await waitFor(() => expect(where()).toContain("panel=stores"));
      back();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(where()).toBe(`/next/products/product/${P1}`);
    } finally {
      Reflect.deleteProperty(navigator, "userActivation");
    }
  });
  test("store values: Back during a save keeps the drawer; saved closes it with the toast", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [noPriceOverride()] }));
    const answer = deferred<unknown>();
    upsertWrite.mockReturnValue(answer.promise);
    mountData(["/elsewhere", `/next/products/product/${P1}`]);
    const drawer = await openDrawer();
    fireEvent.click(within(drawer).getByRole("button", { name: "Change Nasr City" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Available" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Save store values" }));
    await waitFor(() => expect(upsertWrite).toHaveBeenCalledTimes(1));
    back();
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    expect(screen.getByRole("dialog", { name: /Store values/ })).toBeTruthy();
    await act(async () => {
      answer.resolve(
        detail({
          storeOverrides: [noPriceOverride({ isActive: true, updatedAt: "2026-12-08T10:00:00Z" })],
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("add code: Back during the add, refused: the sheet keeps the value and the URL has it again", async () => {
    const answer = deferred<unknown>();
    addCodeWrite.mockReturnValue(answer.promise);
    mountData(["/elsewhere", `/next/products/product/${P1}`]);
    fireEvent.click(await screen.findByRole("button", { name: "Add identifier" }));
    const sheet = await screen.findByRole("dialog", { name: /Add identifier/ });
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Value/ }), {
      target: { value: "00ABc-1" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add identifier" }));
    await waitFor(() => expect(addCodeWrite).toHaveBeenCalledTimes(1));
    back();
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    expect(screen.getByRole("dialog", { name: /Add identifier/ })).toBeTruthy();
    await act(async () => {
      answer.resolve(failed(500));
    });
    await waitFor(() => expect(where()).toContain("panel=codes"));
    expect(within(sheet).getByRole("textbox", { name: /Value/ })).toHaveProperty(
      "value",
      "00ABc-1",
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
