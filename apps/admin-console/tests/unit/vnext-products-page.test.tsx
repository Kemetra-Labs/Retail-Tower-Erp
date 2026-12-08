import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import { TrackingSection } from "@/next/products/Tracking";
import { productsCopyFor } from "@/next/products/copy";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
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
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleUpdateCatalogProduct: (...a: unknown[]) => updateWrite(...a),
  consoleRetireCatalogProduct: (...a: unknown[]) => retireWrite(...a),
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
  test("owner: Edit and Retire on the page (S3a), the other classic links gated by nav", async () => {
    mount(`/next/products/product/${P1}`);
    await screen.findByRole("heading", { level: 1, name: "Olive oil 1L" });
    expect(screen.getByRole("button", { name: "Edit product" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retire product" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Edit product|Retire product/ })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Edit product" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retire product" })).toBeNull();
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
