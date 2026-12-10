import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1757 (RT-1745 W4) stock levels on the VNext product page: the read and the role gate, set
 * (keyed, the key kept only for an answer that may not be final), the stale reload that keeps what
 * was typed, the critical field error, remove (unkeyed, with the level's updatedAt) and its 404.
 */
const STORE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const P1 = "0190f000-0000-7000-8000-0000000000a1";

let role = "owner";
let activeStore: { id: string; name: string } | null = null;

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const detailRead = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleGetCatalogProduct: (...a: unknown[]) => detailRead(...a),
  consoleListCatalogProducts: async () => ({ status: 200, data: { items: [], nextCursor: null } }),
  consoleListCatalogCategories: async () => ({ status: 200, data: { items: [] } }),
}));
vi.mock("@/lib/tracking-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracking-queries")>()),
  getTrackingProfile: async () => ({ status: 404, error: {} }),
}));
const levelsRead = vi.fn();
const setTenant = vi.fn();
const setStore = vi.fn();
const retireTenant = vi.fn();
const retireStore = vi.fn();
vi.mock("@/lib/stock-level-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/stock-level-queries")>()),
  consoleGetProductStockLevels: (...a: unknown[]) => levelsRead(...a),
  consoleSetTenantStockLevel: (...a: unknown[]) => setTenant(...a),
  consoleSetStoreStockLevel: (...a: unknown[]) => setStore(...a),
  consoleRetireTenantStockLevel: (...a: unknown[]) => retireTenant(...a),
  consoleRetireStoreStockLevel: (...a: unknown[]) => retireStore(...a),
}));

const T0 = "2026-12-01T10:00:00Z";
const T1 = "2026-12-02T10:00:00Z";
const tenantLevel = (reorder: string, critical: string | null, at = T0) => ({
  reorderLevel: reorder,
  criticalLevel: critical,
  updatedAt: at,
});
const levels = (tenant: unknown, stores: unknown[] = []) => ({
  status: 200,
  data: { productId: P1, tenantLevel: tenant, storeLevels: stores },
});
const failure = (status: number, code?: string) => ({
  status,
  error: { error: { code, request_id: "req-5" } },
});

const detail = (status = "active") => ({
  status: 200,
  data: {
    summary: {
      productId: P1,
      name: "Olive oil 1L",
      status,
      categoryId: null,
      categoryName: null,
      brandId: null,
      brandName: null,
      primarySku: null,
      primaryBarcode: null,
      defaultPrice: { amount: "10.00", currencyCode: "EGP" },
      taxCategory: "standard",
      trackingMode: "none",
      updatedAt: T0,
    },
    description: null,
    expiryRequired: false,
    sourceGlobalProductId: null,
    createdAt: T0,
    identifiers: [],
    storeOverrides: [],
  },
});

const scopeOf = (): ScopeInfo => ({
  storeId: activeStore?.id ?? null,
  storeName: activeStore?.name ?? null,
  kind: activeStore ? "store" : "tenant",
  limited: false,
  accessCount: null,
});

function adapter(): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: scopeOf(),
    allowedPaths: new Set(["/catalog/products", "/inventory"]),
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
      <button type="button" data-testid="history-forward" onClick={() => navigate(1)}>
        history forward
      </button>
    </>
  );
}

function mount(path = `/next/products/product/${P1}`) {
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
    { initialEntries: ["/elsewhere", path], initialIndex: 1 },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
}

const where = () => screen.getByTestId("where").textContent ?? "";
const section = () => screen.findByRole("region", { name: "Stock levels" });
const sheet = (name: RegExp) => screen.findByRole("dialog", { name });
const box = (d: HTMLElement, name: RegExp) =>
  within(d).getByRole("textbox", { name }) as HTMLInputElement;
const save = (d: HTMLElement) =>
  fireEvent.click(within(d).getByRole("button", { name: "Save level" }));

async function openTenant(label = "Change the tenant level") {
  fireEvent.click(await screen.findByRole("button", { name: label }));
  return sheet(/Tenant stock level/);
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  activeStore = null;
  detailRead.mockReset().mockResolvedValue(detail());
  levelsRead
    .mockReset()
    .mockResolvedValue(
      levels(tenantLevel("10", "2"), [{ storeId: OTHER, ...tenantLevel("5.0000", null) }]),
    );
  for (const m of [setTenant, setStore, retireTenant, retireStore]) m.mockReset();
});
afterEach(cleanup);

describe("read and roles", () => {
  test("one read; each value exactly as stored, a store by its name", async () => {
    mount();
    const s = await section();
    await within(s).findByText("5.0000");
    expect(levelsRead).toHaveBeenCalledTimes(1);
    expect(levelsRead).toHaveBeenCalledWith(P1);
    expect(within(s).getByText("Maadi")).toBeTruthy();
    expect(within(s).getByText("10")).toBeTruthy();
    expect(within(s).getByRole("button", { name: "Change the tenant level" })).toBeTruthy();
    expect(within(s).getByRole("button", { name: "Change the level for Maadi" })).toBeTruthy();
  });
  test("store manager: store levels only, and a linked tenant sheet does not open", async () => {
    role = "store_manager";
    mount(`/next/products/product/${P1}?panel=level-tenant`);
    const s = await section();
    await within(s).findByText("5.0000");
    expect(within(s).queryByRole("button", { name: /tenant level/ })).toBeNull();
    expect(within(s).getByRole("button", { name: "Change the level for Maadi" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("a retired product shows its levels with no control", async () => {
    detailRead.mockResolvedValue(detail("retired"));
    mount();
    const s = await section();
    await within(s).findByText("5.0000");
    expect(within(s).queryByRole("button")).toBeNull();
    expect(within(s).getByText(/retired, so its stock levels/)).toBeTruthy();
  });
  test("the active store without a level gets an opener; with no store, the scope note", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Set a level for Nasr City" }));
    const d = await sheet(/Stock level for Nasr City/);
    expect(where()).toContain(`panel=level-store%3A${STORE}`);
    setStore.mockResolvedValue(levels(null, [{ storeId: STORE, ...tenantLevel("3", null) }]));
    fireEvent.change(box(d, /Reorder level/), { target: { value: "3" } });
    save(d);
    await waitFor(() => expect(setStore).toHaveBeenCalledTimes(1));
    expect(setStore.mock.calls[0]?.slice(0, 3)).toEqual([
      P1,
      STORE,
      { expectedUpdatedAt: null, reorderLevel: "3", criticalLevel: null },
    ]);
    expect(await screen.findByText("The level for Nasr City is saved.")).toBeTruthy();
  });
});

describe("set", () => {
  test("one keyed PUT with the precondition; saved closes and says so", async () => {
    setTenant.mockResolvedValue(levels(tenantLevel("12", null, T1)));
    mount();
    const d = await openTenant();
    expect(box(d, /Reorder level/).value).toBe("10");
    fireEvent.change(box(d, /Reorder level/), { target: { value: "١٢" } });
    fireEvent.change(box(d, /Critical level/), { target: { value: "" } });
    save(d);
    await waitFor(() => expect(setTenant).toHaveBeenCalledTimes(1));
    const [id, body, key] = setTenant.mock.calls[0] ?? [];
    expect(id).toBe(P1);
    expect(body).toEqual({ expectedUpdatedAt: T0, reorderLevel: "12", criticalLevel: null });
    expect(typeof key).toBe("string");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("The tenant level is saved.")).toBeTruthy();
    expect(where()).toBe(`/next/products/product/${P1}`);
  });
  test("critical above reorder is named on the field; nothing is sent", async () => {
    mount();
    const d = await openTenant();
    fireEvent.change(box(d, /Critical level/), { target: { value: "11" } });
    save(d);
    expect(await within(d).findByText(/cannot be above the reorder level/)).toBeTruthy();
    expect(setTenant).not.toHaveBeenCalled();
  });
  test("no change: says so, nothing is sent", async () => {
    mount();
    const d = await openTenant();
    save(d);
    expect(await within(d).findByText(/No changes/i)).toBeTruthy();
    expect(setTenant).not.toHaveBeenCalled();
  });
  test("an unclear answer keeps the key, also after closing and opening again", async () => {
    setTenant.mockResolvedValueOnce(failure(503));
    mount();
    let d = await openTenant();
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    await within(d).findByText(/nothing was saved/);
    const first = setTenant.mock.calls[0]?.[2];
    // Cancel asks to discard (the form has changes): discard, then open and send the same again.
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    setTenant.mockResolvedValueOnce(failure(409, "conflict"));
    d = await openTenant();
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    await waitFor(() => expect(setTenant).toHaveBeenCalledTimes(2));
    expect(setTenant.mock.calls[1]?.[2]).toBe(first);
    // A final refusal drops it: the next attempt is a new intent.
    await within(d).findByText(/because of a conflict/);
    setTenant.mockResolvedValueOnce(failure(503));
    save(d);
    await waitFor(() => expect(setTenant).toHaveBeenCalledTimes(3));
    expect(setTenant.mock.calls[2]?.[2]).not.toBe(first);
  });
  test("422 lands on the critical field", async () => {
    setTenant.mockResolvedValue(failure(422, "critical_above_reorder"));
    mount();
    const d = await openTenant();
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    expect(await within(d).findByText(/cannot be above the reorder level/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(box(d, /Critical level/)));
  });
  test("stale: reads again, keeps what was typed, the next save carries the fresh precondition", async () => {
    setTenant.mockResolvedValueOnce(failure(409, "stale_write"));
    mount();
    const d = await openTenant();
    levelsRead.mockResolvedValue(levels(tenantLevel("20", "4", T1)));
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    expect(await within(d).findByText(/Someone else changed this level/)).toBeTruthy();
    await waitFor(() => expect(box(d, /Critical level/).value).toBe("4"));
    expect(box(d, /Reorder level/).value).toBe("12");
    setTenant.mockResolvedValueOnce(levels(tenantLevel("12", "4", T1)));
    save(d);
    await waitFor(() => expect(setTenant).toHaveBeenCalledTimes(2));
    expect(setTenant.mock.calls[1]?.[1]).toEqual({
      expectedUpdatedAt: T1,
      reorderLevel: "12",
      criticalLevel: "4",
    });
  });
  test("a retired product found on save locks the form", async () => {
    setTenant.mockResolvedValue(failure(409, "product_retired"));
    mount();
    const d = await openTenant();
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    expect(await within(d).findByText(/retired, so its stock levels/)).toBeTruthy();
    expect(box(d, /Reorder level/).disabled).toBe(true);
    expect(within(d).queryByRole("button", { name: "Remove level" })).toBeNull();
  });
});

describe("remove", () => {
  test("asks first, then one unkeyed POST with the level's updatedAt", async () => {
    retireStore.mockResolvedValue(levels(tenantLevel("10", "2")));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change the level for Maadi" }));
    const d = await sheet(/Stock level for Maadi/);
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    const ask = await screen.findByRole("alertdialog");
    expect(retireStore).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Yes, remove the level" }));
    await waitFor(() => expect(retireStore).toHaveBeenCalledWith(P1, OTHER, T0));
    expect((await screen.findAllByText(/The level for Maadi is removed/)).length).toBeGreaterThan(
      0,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  test("already gone: reads again and says so", async () => {
    retireTenant.mockResolvedValue(failure(404));
    mount();
    const d = await openTenant();
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Yes, remove the level",
      }),
    );
    expect((await screen.findAllByText(/had already been removed/)).length).toBeGreaterThan(0);
    expect(levelsRead).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("panels: links, Back, focus", () => {
  const back = () => fireEvent.click(screen.getByTestId("history-back"));
  test("a link to a listed store's level opens its sheet; Back closes it and stays", async () => {
    mount(`/next/products/product/${P1}?panel=level-store:${OTHER}`);
    expect(await sheet(/Stock level for Maadi/)).toBeTruthy();
    await waitFor(() => expect(where()).toContain("panel=level-store"));
    back();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(`/next/products/product/${P1}`);
    back();
    expect(await screen.findByText("elsewhere")).toBeTruthy();
  });
  test("a link to a store the read does not list offers nothing and closes", async () => {
    const unknown = "33333333-3333-4333-8333-333333333333";
    mount(`/next/products/product/${P1}?panel=level-store:${unknown}`);
    await section();
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("a link spelled in another case reaches the listed level (its updatedAt is sent)", async () => {
    retireStore.mockResolvedValue(levels(tenantLevel("10", "2")));
    mount(`/next/products/product/${P1}?panel=level-store:${OTHER.toUpperCase()}`);
    const d = await sheet(/Stock level for Maadi/);
    expect(box(d, /Reorder level/).value).toBe("5.0000");
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Yes, remove the level",
      }),
    );
    await waitFor(() => expect(retireStore).toHaveBeenCalledWith(P1, OTHER, T0));
  });
  test("Back on a level sheet with changes brings it back with what was typed, and asks", async () => {
    mount();
    const d = await openTenant();
    await waitFor(() => expect(where()).toContain("panel=level-tenant"));
    fireEvent.change(box(d, /Reorder level/), { target: { value: "77" } });
    back();
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByRole("button", { name: "Discard" })).toBeTruthy();
    const again = screen.getByRole("dialog", { name: /Tenant stock level/ });
    expect(box(again, /Reorder level/).value).toBe("77");
  });
  test("closing returns focus to the row's opener", async () => {
    mount();
    const d = await openTenant();
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("d-level-open-tenant"));
  });
});

describe("more answers", () => {
  test.each([
    ["425", () => Promise.resolve(failure(425, "idempotency_in_progress"))],
    ["429", () => Promise.resolve(failure(429))],
    ["a throw", () => Promise.reject(new Error("offline"))],
  ])("after %s the next save resends the same key", async (_name, answer) => {
    setTenant.mockImplementationOnce(answer);
    mount();
    const d = await openTenant();
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    await waitFor(() => expect(setTenant).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(within(d).getByRole("button", { name: "Save level" }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    setTenant.mockResolvedValueOnce(levels(tenantLevel("12", "2", T1)));
    save(d);
    await waitFor(() => expect(setTenant).toHaveBeenCalledTimes(2));
    expect(setTenant.mock.calls[1]?.[2]).toBe(setTenant.mock.calls[0]?.[2]);
  });
  test("remove answered stale: reads again, takes the current values, says so", async () => {
    retireTenant.mockResolvedValue(failure(409, "stale_write"));
    mount();
    const d = await openTenant();
    levelsRead.mockResolvedValue(levels(tenantLevel("30", null, T1)));
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Yes, remove the level",
      }),
    );
    expect(await within(d).findByText(/Review them before removing it/)).toBeTruthy();
    await waitFor(() => expect(box(d, /Reorder level/).value).toBe("30"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Remove level"));
  });
  test("a store manager sets and removes a store's level", async () => {
    role = "store_manager";
    setStore.mockResolvedValue(
      levels(tenantLevel("10", "2"), [{ storeId: OTHER, ...tenantLevel("6", null, T1) }]),
    );
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change the level for Maadi" }));
    const d = await sheet(/Stock level for Maadi/);
    fireEvent.change(box(d, /Reorder level/), { target: { value: "6" } });
    save(d);
    await waitFor(() => expect(setStore).toHaveBeenCalledTimes(1));
    expect(setStore.mock.calls[0]?.slice(0, 3)).toEqual([
      P1,
      OTHER,
      { expectedUpdatedAt: T0, reorderLevel: "6", criticalLevel: null },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("round 2", () => {
  test("stale on a store whose level was removed meanwhile: the sheet stays with what was typed", async () => {
    setStore.mockResolvedValueOnce(failure(409, "stale_write"));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change the level for Maadi" }));
    const d = await sheet(/Stock level for Maadi/);
    levelsRead.mockResolvedValue(levels(tenantLevel("10", "2")));
    fireEvent.change(box(d, /Reorder level/), { target: { value: "8" } });
    save(d);
    const open = await sheet(/Stock level for Maadi/);
    expect(await within(open).findByText(/Someone else changed this level/)).toBeTruthy();
    expect(box(open, /Reorder level/).value).toBe("8");
    expect(where()).toContain("panel=level-store");
    setStore.mockResolvedValueOnce(
      levels(tenantLevel("10", "2"), [{ storeId: OTHER, ...tenantLevel("8", null, T1) }]),
    );
    save(open);
    await waitFor(() => expect(setStore).toHaveBeenCalledTimes(2));
    expect(setStore.mock.calls[1]?.[2]).toEqual({
      expectedUpdatedAt: null,
      reorderLevel: "8",
      criticalLevel: null,
    });
  });
  test("two quick confirms send one remove", async () => {
    let answer: (v: unknown) => void = () => {};
    retireTenant.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount();
    const d = await openTenant();
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    const yes = within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Yes, remove the level",
    });
    fireEvent.click(yes);
    fireEvent.click(yes);
    answer(levels(null));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(retireTenant).toHaveBeenCalledTimes(1);
  });
  test("a remove that throws: says so, focus back on Remove", async () => {
    retireTenant.mockRejectedValue(new Error("offline"));
    mount();
    const d = await openTenant();
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Yes, remove the level",
      }),
    );
    expect(await within(d).findByText(/nothing was saved/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Remove level"));
  });
});

describe("review round 3", () => {
  const back = () => fireEvent.click(screen.getByTestId("history-back"));
  test("remove answered stale keeps what was typed; untouched fields take the fresh value", async () => {
    retireTenant.mockResolvedValue(failure(409, "stale_write"));
    mount();
    const d = await openTenant();
    levelsRead.mockResolvedValue(levels(tenantLevel("30", "9", T1)));
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Yes, remove the level",
      }),
    );
    expect(await within(d).findByText(/Review them before removing it/)).toBeTruthy();
    await waitFor(() => expect(box(d, /Critical level/).value).toBe("9"));
    expect(box(d, /Reorder level/).value).toBe("12");
  });
  test("a form locked as retired stays locked when Back brings it back", async () => {
    setTenant.mockResolvedValue(failure(409, "product_retired"));
    mount();
    const d = await openTenant();
    await waitFor(() => expect(where()).toContain("panel=level-tenant"));
    fireEvent.change(box(d, /Reorder level/), { target: { value: "12" } });
    save(d);
    await within(d).findByText(/retired, so its stock levels/);
    back();
    await screen.findByRole("alertdialog");
    const again = screen.getByRole("dialog", { name: /Tenant stock level/ });
    expect(box(again, /Reorder level/).value).toBe("12");
    expect(box(again, /Reorder level/).disabled).toBe(true);
  });
});

describe("review round 4", () => {
  test("a store's level removed elsewhere: opening its link again later closes", async () => {
    retireStore.mockResolvedValue(levels(tenantLevel("10", "2")));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change the level for Maadi" }));
    const d = await sheet(/Stock level for Maadi/);
    fireEvent.click(within(d).getByRole("button", { name: "Remove level" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Yes, remove the level",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("history-forward"));
    await waitFor(() => expect(where()).toBe(`/next/products/product/${P1}`));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
