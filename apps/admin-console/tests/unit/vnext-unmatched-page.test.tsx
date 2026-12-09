import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1742 (S4) the Unmatched barcodes view over mocked wrappers: roles (AC1), requests (AC2), errors
 * (AC3), honesty (AC4) and the behavioral-tier write paths (link, dismiss, bulk dismiss, reopen).
 */
const STORE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const U1 = "0190f000-0000-7000-8000-0000000000b1";
const U2 = "0190f000-0000-7000-8000-0000000000b2";
const U3 = "0190f000-0000-7000-8000-0000000000b3";
const P1 = "0190f000-0000-7000-8000-0000000000a1";
// The row label isolates the identifier (FSI … PDI), so match around the isolate marks.
const ROW_ONE = /^Select \u2068?6221000000017\u2069?$/;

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

const listRead = vi.fn();
const inspectRead = vi.fn();
const linkWrite = vi.fn();
const dismissWrite = vi.fn();
const reopenWrite = vi.fn();
const bulkWrite = vi.fn();
const createWrite = vi.fn();
vi.mock("@/lib/unknown-items-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/unknown-items-queries")>()),
  listUnknownItems: (...a: unknown[]) => listRead(...a),
  inspectUnknownItem: (...a: unknown[]) => inspectRead(...a),
  linkUnknownItem: (...a: unknown[]) => linkWrite(...a),
  dismissUnknownItem: (...a: unknown[]) => dismissWrite(...a),
  reopenUnknownItem: (...a: unknown[]) => reopenWrite(...a),
  bulkDismissUnknownItems: (...a: unknown[]) => bulkWrite(...a),
  createProductFromUnknownItem: (...a: unknown[]) => createWrite(...a),
}));
const productsRead = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => productsRead(...a),
  consoleListCatalogCategories: async () => ({ status: 200, data: { items: [] } }),
}));
vi.mock("@/lib/brand-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/brand-queries")>()),
  consoleListCatalogBrands: async () => ({ status: 200, data: { items: [] } }),
}));

const entry = (id: string, value: string, over: Record<string, unknown> = {}) => ({
  id,
  tenant_id: "t1",
  store_id: STORE,
  identifier_type: "barcode",
  identifier_value: value,
  source_system: "pos-01",
  encountered_at: "2026-12-08T10:00:00Z",
  resolution_status: "pending",
  resolution_action: null,
  resolved_at: null,
  resolved_by: null,
  ...over,
});
const ok = (data: unknown, status = 200) => ({ status, data, error: undefined });
const fail = (status: number, code?: string) => ({
  status,
  data: undefined,
  error: { error: { code, message: "x", request_id: "req-5" } },
});
const page = (items: unknown[], next: string | null = null) => ok({ items, next_cursor: next });

const scopeOf = (): ScopeInfo => ({
  storeId: activeStore?.id ?? null,
  storeName: activeStore?.name ?? null,
  kind: activeStore ? "store" : "tenant",
  limited: false,
  accessCount: null,
});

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

function mount(path: string, allowed = ["/catalog/products", "/unknown-items"]) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapter(allowed), workspaces: [], pickScope: async () => true }}
        >
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route path="/next/products/:view?/:item?" element={<ProductsPage />} />
            </Routes>
            <Where />
          </OverlayRootProvider>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const where = () => screen.getByTestId("where").textContent ?? "";
const PATH = "/next/products/unmatched";

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  activeStore = null;
  listRead
    .mockReset()
    .mockResolvedValue(page([entry(U1, "6221000000017"), entry(U2, "0004", { store_id: OTHER })]));
  inspectRead.mockReset().mockImplementation(async (id: string) => ok(entry(id, "6221000000017")));
  linkWrite.mockReset();
  dismissWrite.mockReset();
  reopenWrite.mockReset();
  bulkWrite.mockReset();
  createWrite.mockReset();
  productsRead.mockReset().mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          productId: P1,
          name: "Olive oil 1L",
          status: "active",
          primarySku: "SKU-1",
          primaryBarcode: null,
          defaultPrice: { amount: "1.00", currencyCode: "EGP" },
        },
      ],
      nextCursor: null,
    },
  });
});
afterEach(cleanup);

describe("AC1 roles", () => {
  test.each(["owner", "tenant_admin", "store_manager"])(
    "%s gets the view and its tab",
    async (r) => {
      role = r;
      mount(PATH);
      await screen.findByText("6221000000017");
      const tab = screen.getByRole("link", { name: "Unmatched barcodes" });
      expect(tab.getAttribute("aria-current")).toBe("page");
      expect(screen.getByRole("link", { name: "Catalog" }).getAttribute("aria-current")).toBeNull();
    },
  );
  test("store_staff: no tab, no list read", async () => {
    role = "store_staff";
    mount(PATH);
    await screen.findAllByRole("heading");
    expect(screen.queryByRole("link", { name: "Unmatched barcodes" })).toBeNull();
    expect(listRead).not.toHaveBeenCalled();
  });
  test("create from the barcode: a classic link for owner, none for a store manager", async () => {
    mount(`${PATH}?sel=${U1}`);
    const link = await screen.findByRole("link", { name: /Create a product from it/ });
    expect(link.getAttribute("href")).toBe("/unknown-items");
    cleanup();
    role = "store_manager";
    mount(`${PATH}?sel=${U1}`);
    await screen.findByRole("button", { name: "Link to a product" });
    expect(screen.queryByRole("link", { name: /Create a product from it/ })).toBeNull();
    expect(createWrite).not.toHaveBeenCalled();
  });
  test("a list 403 says the view is not available", async () => {
    listRead.mockResolvedValue(fail(403, "forbidden"));
    mount(PATH);
    expect(await screen.findByText("Unmatched barcodes are not available")).toBeTruthy();
  });
});

describe("AC2 requests and AC4 honesty", () => {
  test("default: pending, newest first, page of 50, no store_id", async () => {
    mount(PATH);
    await screen.findByText("6221000000017");
    expect(listRead).toHaveBeenCalledTimes(1);
    expect(listRead.mock.calls[0]?.[0]).toEqual({
      status: "pending",
      sort: "age_desc",
      limit: 200,
    });
    expect(inspectRead).not.toHaveBeenCalled();
  });
  test("a store in scope, a source and a grouping from the URL", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount(`${PATH}?source=pos-01&group=store&status=dismissed`);
    await screen.findByText("6221000000017");
    expect(listRead.mock.calls[0]?.[0]).toEqual({
      status: "dismissed",
      sort: "age_desc",
      store_id: STORE,
      source_system: "pos-01",
      group_by: "store",
      limit: 200,
    });
  });
  test("store names come from the store list; a group row per store", async () => {
    mount(`${PATH}?group=store`);
    await screen.findByText("6221000000017");
    expect(screen.getByText("Store: \u2068Nasr City\u2069")).toBeTruthy();
    expect(screen.getByText("Store: \u2068Maadi\u2069")).toBeTruthy();
  });
  test("Load more follows next_cursor, says no total and clears the selection", async () => {
    listRead
      .mockResolvedValueOnce(page([entry(U1, "6221000000017")], "c2"))
      .mockResolvedValueOnce(page([entry(U3, "777")]));
    mount(PATH);
    await screen.findByText("6221000000017");
    fireEvent.click(screen.getByRole("checkbox", { name: ROW_ONE }));
    expect(screen.getByText("1 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("777");
    expect(listRead.mock.calls[1]?.[0]).toMatchObject({ cursor: "c2", limit: 200 });
    expect(screen.getByText("0 selected")).toBeTruthy();
    expect(screen.queryByText(/of \d+/)).toBeNull();
  });
  test("selection resets when the status filter changes", async () => {
    mount(PATH);
    await screen.findByText("6221000000017");
    fireEvent.click(screen.getByRole("checkbox", { name: ROW_ONE }));
    fireEvent.click(screen.getByRole("button", { name: "Dismissed" }));
    await waitFor(() => expect(where()).toContain("status=dismissed"));
    fireEvent.click(screen.getByRole("button", { name: "Pending" }));
    await screen.findByText("0 selected");
  });
});

describe("dismiss (behavioral tier)", () => {
  test("one confirm, one command, the consequence said, then a toast and a fresh read", async () => {
    dismissWrite.mockResolvedValue(
      ok(entry(U1, "6221000000017", { resolution_status: "dismissed" })),
    );
    mount(`${PATH}?sel=${U1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/a new pending entry opens/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissWrite).toHaveBeenCalledTimes(1));
    expect(dismissWrite).toHaveBeenCalledWith(U1);
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText("Barcode dismissed").length).toBeGreaterThan(0);
  });
  test("409: settled elsewhere is said and the entry is read again; never retried", async () => {
    dismissWrite.mockResolvedValue(fail(409, "already_reconciled"));
    mount(`${PATH}?sel=${U1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Dismiss" }),
    );
    await screen.findByText(/settled elsewhere/);
    expect(dismissWrite).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(inspectRead).toHaveBeenCalledTimes(2));
  });
});

async function openLinkAndChoose() {
  fireEvent.click(await screen.findByRole("button", { name: "Link to a product" }));
  fireEvent.click(await screen.findByRole("button", { name: /Olive oil 1L/ }));
  return screen.findByRole("button", { name: "Link the identifier" });
}

describe("link (behavioral tier)", () => {
  test("the product id comes from the chosen result; one command", async () => {
    linkWrite.mockResolvedValue(ok(entry(U1, "6221000000017", { resolution_status: "resolved" })));
    mount(`${PATH}?sel=${U1}`);
    fireEvent.click(await openLinkAndChoose());
    await waitFor(() => expect(linkWrite).toHaveBeenCalledTimes(1));
    expect(linkWrite).toHaveBeenCalledWith(U1, P1);
    expect(productsRead.mock.calls[0]?.[0]).toEqual({ status: "active", limit: 25 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  test("alias_conflict never names the other product, and the sheet stays", async () => {
    linkWrite.mockResolvedValue(fail(409, "alias_conflict"));
    mount(`${PATH}?sel=${U1}`);
    fireEvent.click(await openLinkAndChoose());
    const msg = await screen.findByText(/already linked to another product/);
    expect(msg.textContent).not.toContain("Olive");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
  test("target_unavailable: the choice is cleared and the list is read again", async () => {
    linkWrite.mockResolvedValue(fail(409, "target_unavailable"));
    mount(`${PATH}?sel=${U1}`);
    fireEvent.click(await openLinkAndChoose());
    await screen.findByText(/no longer available/);
    await screen.findByRole("button", { name: /Olive oil 1L/ });
    expect(productsRead).toHaveBeenCalledTimes(2);
  });
  test("origin_rejected and validation_error have their own words", async () => {
    linkWrite.mockResolvedValueOnce(fail(403, "origin_rejected"));
    linkWrite.mockResolvedValueOnce(fail(400, "validation_error"));
    mount(`${PATH}?sel=${U1}`);
    const go = await openLinkAndChoose();
    fireEvent.click(go);
    await screen.findByText(/refused a change from this page/);
    fireEvent.click(screen.getByRole("button", { name: "Link the identifier" }));
    await screen.findByText(/could not be linked with this product/);
  });
});

describe("bulk dismiss (behavioral tier)", () => {
  test("exactly the selected ids, keyed; each outcome shown as it is", async () => {
    bulkWrite.mockResolvedValue(
      ok({
        outcomes: [
          { id: U1, outcome: "dismissed" },
          { id: U2, outcome: "already_reconciled" },
        ],
      }),
    );
    mount(PATH);
    await screen.findByText("6221000000017");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every loaded row" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss selected" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Dismiss selected" }),
    );
    await waitFor(() => expect(bulkWrite).toHaveBeenCalledTimes(1));
    const [ids, key] = bulkWrite.mock.calls[0] as [string[], string];
    expect(ids).toEqual([U1, U2].sort());
    expect(key.length).toBeGreaterThanOrEqual(16);
    expect(await screen.findByText(/1 item dismissed\..*already resolved/)).toBeTruthy();
  });
  test("the outcome stays on screen when the dismiss empties the queue", async () => {
    bulkWrite.mockImplementation(async () => {
      listRead.mockResolvedValue(page([]));
      return ok({
        outcomes: [
          { id: U1, outcome: "dismissed" },
          { id: U2, outcome: "not_found" },
        ],
      });
    });
    mount(PATH);
    await screen.findByText("6221000000017");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every loaded row" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss selected" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Dismiss selected" }),
    );
    await waitFor(() => expect(screen.queryByText("6221000000017")).toBeNull());
    expect(screen.queryByRole("button", { name: "Dismiss selected" })).toBeNull();
    expect(screen.getByText(/1 item dismissed\./)).toBeTruthy();
  });
  test("an uncertain failure keeps the key for a manual retry of the same selection", async () => {
    bulkWrite.mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(ok({ outcomes: [] }));
    mount(PATH);
    await screen.findByText("6221000000017");
    fireEvent.click(screen.getByRole("checkbox", { name: ROW_ONE }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss selected" }));
    const confirm = () =>
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Dismiss selected" });
    fireEvent.click(confirm());
    await waitFor(() => expect(bulkWrite).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(confirm().hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm());
    await waitFor(() => expect(bulkWrite).toHaveBeenCalledTimes(2));
    expect(bulkWrite.mock.calls[1]?.[1]).toBe(bulkWrite.mock.calls[0]?.[1]);
  });
});

describe("reopen (behavioral tier)", () => {
  const dismissed = () =>
    inspectRead.mockImplementation(async (id: string) =>
      ok(
        id === U1
          ? entry(U1, "6221000000017", {
              resolution_status: "dismissed",
              resolution_action: "dismissed",
            })
          : entry(id, "6221000000017"),
      ),
    );
  test("keyed; the inspector follows the returned new entry and says so", async () => {
    dismissed();
    reopenWrite.mockResolvedValue(ok(entry(U3, "6221000000017"), 201));
    mount(`${PATH}?status=dismissed&sel=${U1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenWrite).toHaveBeenCalledTimes(1));
    expect(reopenWrite.mock.calls[0]?.[0]).toBe(U1);
    expect(String(reopenWrite.mock.calls[0]?.[1]).length).toBeGreaterThanOrEqual(16);
    await waitFor(() => expect(where()).toContain(`sel=${U3}`));
    expect(screen.getAllByText("A new pending entry was opened").length).toBeGreaterThan(0);
  });
  test("close is held while a reopen is in flight", async () => {
    dismissed();
    let answer: (v: unknown) => void = () => {};
    reopenWrite.mockImplementation(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    mount(`${PATH}?status=dismissed&sel=${U1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenWrite).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(where()).toContain(`sel=${U1}`);
    answer(ok(entry(U3, "6221000000017"), 201));
    await waitFor(() => expect(where()).toContain(`sel=${U3}`));
  });
  test("403 at store scope: the tenant-wide words and the switch hint", async () => {
    dismissed();
    activeStore = { id: STORE, name: "Nasr City" };
    reopenWrite.mockResolvedValue(fail(403, "forbidden"));
    mount(`${PATH}?status=dismissed&sel=${U1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await screen.findByText(/needs tenant-wide authority/);
    expect(screen.getByText(/switch the scope at the top of the page to All stores/)).toBeTruthy();
  });
});

describe("honest reads", () => {
  test("a full page with no cursor says more may exist, never end of list", async () => {
    listRead.mockResolvedValue(
      page(
        Array.from({ length: 200 }, (_, i) =>
          entry(`id-${i}`, `62210000${String(i).padStart(5, "0")}`),
        ),
      ),
    );
    mount(PATH);
    expect(await screen.findByText(/showing the first 200; more may exist/)).toBeTruthy();
    expect(screen.queryByText(/end of list/)).toBeNull();
  });
  test("an item read that fails before any answer shows a failure with Retry", async () => {
    inspectRead.mockRejectedValue(new Error("network"));
    mount(`${PATH}?sel=${U1}`);
    const retry = await screen.findByRole("button", { name: "Try again" }, { timeout: 4000 });
    inspectRead.mockResolvedValue(ok(entry(U1, "6221000000017")));
    fireEvent.click(retry);
    expect(await screen.findByRole("button", { name: "Dismiss" })).toBeTruthy();
  });
});
