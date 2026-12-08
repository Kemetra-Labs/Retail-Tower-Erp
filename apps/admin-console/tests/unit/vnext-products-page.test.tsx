import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import { TrackingSection } from "@/next/products/Tracking";
import { productsCopyFor } from "@/next/products/copy";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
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
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => listRead(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => detailRead(...a),
  consoleListCatalogCategories: (...a: unknown[]) => categoriesRead(...a),
}));
const trackingRead = vi.fn();
vi.mock("@/lib/tracking-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking-queries")>()),
  getTrackingProfile: (...a: unknown[]) => trackingRead(...a),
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
  };
}

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>;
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
});
afterEach(cleanup);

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
  test("owner: every classic link, gated by its nav parent", async () => {
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.getByRole("link", { name: /Edit product/ })).toHaveProperty(
      "href",
      expect.stringContaining(`/catalog/products/${P1}/edit`),
    );
    expect(screen.getByRole("link", { name: /Retire product/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Add or remove codes/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Set store values/ })).toBeTruthy();
    // no store in scope: no stock detail link
    expect(screen.queryByRole("link", { name: /Stock in/ })).toBeNull();
    // the page itself offers no price edit
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  test("store manager: no edit, retire or identifier links; store values stay", async () => {
    role = "store_manager";
    access = "specific";
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.queryByRole("link", { name: /Edit product/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Retire product/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Add or remove codes/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Set store values/ })).toBeTruthy();
  });
  test("a retired product: banner and no write links", async () => {
    detailRead.mockResolvedValue(detail({}, { status: "retired" }));
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText(/This product is retired/)).toBeTruthy();
    for (const name of [
      /Edit product/,
      /Retire product/,
      /Add or remove codes/,
      /Set store values/,
    ]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
  });
  test("a link is offered only when its nav parent is open to the person", async () => {
    mount(`/next/products/product/${P1}`, []);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(
      screen.queryByRole("navigation", { name: "Change it in the current console" }),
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
  test("workspace links: import, brands, unmatched only when offered", async () => {
    mount("/next/products", ["/catalog/products", "/unknown-items"]);
    await screen.findByText("Olive oil 1L");
    expect(screen.getByRole("link", { name: /Unmatched barcodes/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Import/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Brands/ })).toBeNull();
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
    expect(within(regions[1]).getByText("reduced")).toBeTruthy();
    expect(within(regions[1]).getByText("standard")).toBeTruthy();
  });
  test("a product no store changes has no opener; the page says so", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }));
    mount(`/next/products/product/${P1}`);
    expect(await screen.findByText(/No store sets its own values/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "See store values" })).toBeNull();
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
  test("the drawer has no input or save; the only change path is the role-gated classic link", async () => {
    mount(`/next/products/product/${P1}`);
    const drawer = await openDrawer();
    expect(within(drawer).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(drawer).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(drawer).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(drawer).queryAllByRole("spinbutton")).toHaveLength(0);
    expect(within(drawer).queryByRole("button", { name: /save/i })).toBeNull();
    expect(within(drawer).getByText(/View only/)).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "Set store values" })).toHaveProperty(
      "href",
      expect.stringContaining(`/catalog/products/${P1}#catalog-detail-overrides`),
    );
  });
  test("a deep link with no store values: closing lands focus on the section heading", async () => {
    detailRead.mockResolvedValue(detail({ storeOverrides: [] }));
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
