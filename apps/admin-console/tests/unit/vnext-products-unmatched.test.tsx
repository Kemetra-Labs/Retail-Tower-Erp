import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import ProductsPage from "@/next/pages/ProductsPage";
import { workspaceLinks } from "@/next/products/logic";
import {
  ageOf,
  canCreateFromUnmatched,
  summarizeBulk,
  unmatchedFromSearch,
  unmatchedParams,
  unmatchedToSearch,
} from "@/next/products/unmatchedLogic";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1742 (S4) the Unmatched barcodes view in the browser tree, over mocked unknown-items and
 * catalog wrappers: roles with genuine memberships (AC1), the exact requests and headers (AC2), the
 * refusals (AC3) and honest counts and outcomes (AC4).
 */
const STORE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const I1 = "0190f000-0000-7000-8000-0000000000b1";
const I2 = "0190f000-0000-7000-8000-0000000000b2";
const I3 = "0190f000-0000-7000-8000-0000000000b3";
const P1 = "0190f000-0000-7000-8000-0000000000a1";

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

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  tenant_id: "t1",
  store_id: STORE,
  identifier_type: "barcode",
  identifier_value: `62210${id.slice(-2)}`,
  source_system: "pos-1",
  resolution_status: "pending",
  resolution_action: null,
  resolved_at: null,
  resolved_by: null,
  encountered_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  ...over,
});
const ok = (data: unknown, status = 200) => ({ status, data, error: undefined });
const refused = (status: number, code?: string) => ({
  status,
  data: undefined,
  error: { error: { code, request_id: "req-5" } },
});
const queue = (items: unknown[], next_cursor: string | null = null) => ok({ items, next_cursor });

const scopeOf = (): ScopeInfo => ({
  storeId: activeStore?.id ?? null,
  storeName: activeStore?.name ?? null,
  kind: activeStore ? "store" : access === "specific" ? "mine" : "tenant",
  limited: access === "specific",
  accessCount: access === "specific" ? 1 : null,
});

const ALL_PATHS = ["/catalog/products", "/catalog/import", "/catalog/brands", "/unknown-items"];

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
const where = () => screen.getByTestId("where").textContent ?? "";

function mount(path: string, allowed: string[] = ALL_PATHS) {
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

const PATH = "/next/products/unmatched";
/** Items the mocked server now reads as dismissed. */
const dismissedIds = new Set<string>();
const code = (id: string) => `62210${id.slice(-2)}`;

beforeEach(() => {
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
  listRead.mockReset().mockResolvedValue(queue([item(I1), item(I2, { store_id: OTHER })]));
  dismissedIds.clear();
  inspectRead
    .mockReset()
    .mockImplementation(async (id: string) =>
      ok(item(id, dismissedIds.has(id) ? { resolution_status: "dismissed" } : {})),
    );
  linkWrite.mockReset();
  dismissWrite.mockReset();
  reopenWrite.mockReset();
  bulkWrite.mockReset();
  createWrite.mockReset();
  productsRead.mockReset().mockResolvedValue(
    ok({
      items: [{ productId: P1, name: "Olive oil 1L", primarySku: "SKU-1", status: "active" }],
      nextCursor: null,
    }),
  );
});
afterEach(cleanup);

describe("RT-1742 rules", () => {
  test("filters round-trip through the URL; unknown values read as the defaults", () => {
    const f = unmatchedFromSearch(
      new URLSearchParams("status=dismissed&sort=store&group=x&source=pos"),
    );
    expect(f).toEqual({ status: "dismissed", source: "pos", sort: "store", group: "store" });
    expect(unmatchedFromSearch(new URLSearchParams("status=zzz&sort=zzz"))).toEqual({
      status: "pending",
      source: "",
      sort: "age_desc",
      group: "",
    });
    expect(unmatchedToSearch(unmatchedFromSearch(new URLSearchParams()), I1).toString()).toBe(
      `item=${I1}`,
    );
  });
  test("list params: the classic queue's, with store_id only for a store in scope", () => {
    const f = unmatchedFromSearch(new URLSearchParams("source=%20pos%20&group=source_system"));
    expect(unmatchedParams(f, null)).toEqual({
      status: "pending",
      sort: "age_desc",
      source_system: "pos",
      group_by: "source_system",
    });
    expect(unmatchedParams(unmatchedFromSearch(new URLSearchParams()), STORE)).toEqual({
      status: "pending",
      sort: "age_desc",
      store_id: STORE,
    });
  });
  test("age, create gate, bulk summary and the classic links", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    expect(ageOf("2026-12-09T11:59:40Z", now)).toEqual({ unit: "now" });
    expect(ageOf("2026-12-09T11:15:00Z", now)).toEqual({ unit: "min", n: 45 });
    expect(ageOf("2026-12-09T07:00:00Z", now)).toEqual({ unit: "h", n: 5 });
    expect(ageOf("2026-12-06T12:00:00Z", now)).toEqual({ unit: "d", n: 3 });
    expect(ageOf("not a date", now)).toBeNull();
    expect(canCreateFromUnmatched("owner")).toBe(true);
    expect(canCreateFromUnmatched("tenant_admin")).toBe(true);
    expect(canCreateFromUnmatched("store_manager")).toBe(false);
    expect(
      summarizeBulk(
        [
          { id: "a", outcome: "dismissed" },
          { id: "b", outcome: "already_reconciled" },
          { id: "c", outcome: "not_found" },
          { id: "d", outcome: "dismissed" },
          { id: "zz", outcome: "dismissed" },
        ],
        ["a", "b", "c", "d", "e"],
      ),
    ).toEqual({ dismissed: 2, alreadyHandled: 1, notFound: 1, noAnswer: 1 });
    expect(workspaceLinks(new Set(["/unknown-items", "/catalog/import"]))).toEqual([
      ["/catalog/import", "import"],
    ]);
  });
});

describe("AC1 roles", () => {
  test.each(["owner", "tenant_admin", "store_manager"])(
    "%s gets the tab and the view",
    async (r) => {
      role = r;
      mount(PATH);
      expect(await screen.findByText(code(I1))).toBeTruthy();
      expect(
        screen.getByRole("link", { name: "Unmatched barcodes" }).getAttribute("aria-current"),
      ).toBe("page");
    },
  );
  test.each(["store_staff", "cashier"])("%s gets the access card and no read", async (r) => {
    role = r;
    mount(PATH);
    expect(await screen.findByRole("heading", { name: /have access/ })).toBeTruthy();
    expect(listRead).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Unmatched barcodes" })).toBeNull();
  });
  test("create from a code: a classic link for owner and tenant admin only (S4-D1 option A)", async () => {
    mount(`${PATH}?item=${I1}`);
    const create = await screen.findByRole("link", { name: /Create a product/ });
    expect(create.getAttribute("href")).toBe("/unknown-items");
    cleanup();
    role = "store_manager";
    mount(`${PATH}?item=${I1}`);
    await screen.findByRole("button", { name: "Link to a product" });
    expect(screen.queryByRole("link", { name: /Create a product/ })).toBeNull();
    expect(createWrite).not.toHaveBeenCalled();
  });
});

describe("AC2 requests and AC4 honesty", () => {
  test("one queue read with the default params; store names from the store list", async () => {
    mount(PATH);
    await screen.findByText(code(I1));
    expect(listRead).toHaveBeenCalledTimes(1);
    expect(listRead.mock.calls[0]?.[0]).toEqual({ status: "pending", sort: "age_desc" });
    const rows = screen.getAllByRole("row");
    expect(within(rows[1] as HTMLElement).getByText("Nasr City")).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("Maadi")).toBeTruthy();
    expect(screen.getByText(/2 shown/)).toBeTruthy();
    expect(screen.getByText(/end of the list/)).toBeTruthy();
  });
  test("the active store goes as store_id; URL filters go as params", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    mount(`${PATH}?status=dismissed&sort=age_asc&source=pos-1&group=store`);
    await screen.findByText(code(I1));
    expect(listRead.mock.calls[0]?.[0]).toEqual({
      status: "dismissed",
      sort: "age_asc",
      store_id: STORE,
      source_system: "pos-1",
      group_by: "store",
    });
    expect(screen.getByText("Group: Nasr City")).toBeTruthy();
  });
  test("Load more follows next_cursor and shows a row seen twice once", async () => {
    listRead
      .mockResolvedValueOnce(queue([item(I1), item(I2)], "c2"))
      .mockResolvedValueOnce(queue([item(I2), item(I3)]));
    mount(PATH);
    await screen.findByText(code(I1));
    expect(screen.getByText(/more exist/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText(code(I3));
    expect(listRead.mock.calls[1]?.[0]).toEqual({
      status: "pending",
      sort: "age_desc",
      cursor: "c2",
    });
    expect(screen.getAllByText(code(I2))).toHaveLength(1);
    expect(screen.getByText(/3 shown/)).toBeTruthy();
  });
  test("a refused list shows the shared words and the request id, never an empty list", async () => {
    listRead.mockResolvedValue(refused(403));
    mount(PATH);
    expect(await screen.findByText(/do not have permission/)).toBeTruthy();
    expect(screen.getByText("req-5")).toBeTruthy();
    expect(screen.queryByText("Nothing to review")).toBeNull();
  });
});

describe("inspect, link, dismiss and reopen", () => {
  test("a row opens the inspector with one item read; Escape closes it", async () => {
    mount(PATH);
    fireEvent.click(await screen.findByRole("link", { name: code(I1) }));
    await screen.findByRole("button", { name: "Link to a product" });
    expect(inspectRead).toHaveBeenCalledWith(I1);
    expect(where()).toContain(`item=${I1}`);
    fireEvent.keyDown(screen.getByRole("complementary"), { key: "Escape" });
    await waitFor(() => expect(where()).not.toContain("item="));
  });
  test("an item id the API would refuse reads as not available, with no request", async () => {
    mount(`${PATH}?item=nope`);
    expect(await screen.findByText("This item is not available.")).toBeTruthy();
    expect(inspectRead).not.toHaveBeenCalled();
  });
  test("link: the product comes from the picker; one link command", async () => {
    linkWrite.mockResolvedValue(ok(item(I1, { resolution_status: "resolved" })));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Link to a product" }));
    const sheet = await screen.findByRole("dialog");
    const confirm = within(sheet).getByRole("button", { name: "Link" });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.click(await within(sheet).findByRole("radio", { name: /Olive oil 1L/ }));
    fireEvent.click(confirm);
    await waitFor(() => expect(linkWrite).toHaveBeenCalledTimes(1));
    expect(linkWrite).toHaveBeenCalledWith(I1, P1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  test.each([
    ["alias_conflict", /already linked to another product/],
    ["target_unavailable", /no longer available/],
  ])("link refused (%s): shared words, sheet stays open, no product named", async (c, words) => {
    linkWrite.mockResolvedValue(refused(409, c));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Link to a product" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("radio", { name: /Olive oil 1L/ }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Link" }));
    expect(await within(sheet).findByText(words)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    // The refusal line names no product (the other product's name is never served or shown).
    const line = within(sheet).getByRole("alert");
    expect(line.textContent).not.toContain("Olive oil");
  });
  test("link refused 403 origin_rejected and 400 have their own words", async () => {
    linkWrite
      .mockResolvedValueOnce(refused(403, "origin_rejected"))
      .mockResolvedValueOnce(refused(400));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Link to a product" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("radio", { name: /Olive oil 1L/ }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Link" }));
    expect(await within(sheet).findByText(/refused a change from this page/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Link" }));
    expect(await within(sheet).findByText(/could not be linked with this product/)).toBeTruthy();
    expect(linkWrite).toHaveBeenCalledTimes(2);
  });
  test("link: resolved meanwhile closes the sheet and says so", async () => {
    linkWrite.mockResolvedValue(refused(409, "already_reconciled"));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Link to a product" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("radio", { name: /Olive oil 1L/ }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Link" }));
    expect(await screen.findByText(/handled meanwhile/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("dismiss asks first, states the consequence, then sends one command", async () => {
    dismissWrite.mockImplementation(async (id: string) => {
      dismissedIds.add(id);
      return ok(item(id, { resolution_status: "dismissed" }));
    });
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText(/new sale of the same code opens a fresh entry/)).toBeTruthy();
    expect(dismissWrite).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissWrite).toHaveBeenCalledTimes(1));
    expect(dismissWrite).toHaveBeenCalledWith(I1);
    expect(await screen.findByText("Code dismissed.")).toBeTruthy();
    // The item is read again: the inspector shows Dismissed and offers Reopen, not Dismiss.
    await waitFor(() => expect(inspectRead).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
  test("reopen is keyed and the inspector follows the returned entry", async () => {
    inspectRead.mockImplementation(async (id: string) =>
      ok(
        item(
          id,
          id === I1 ? { resolution_status: "dismissed", resolution_action: "dismissed" } : {},
        ),
      ),
    );
    reopenWrite.mockResolvedValue(ok(item(I3), 201));
    mount(`${PATH}?status=dismissed&item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenWrite).toHaveBeenCalledTimes(1));
    expect(reopenWrite.mock.calls[0]?.[0]).toBe(I1);
    expect(typeof reopenWrite.mock.calls[0]?.[1]).toBe("string");
    await waitFor(() => expect(where()).toContain(`item=${I3}`));
    expect(where()).toContain("status=dismissed");
    expect(await screen.findByText("A new entry to review was opened.")).toBeTruthy();
  });
  test("reopen refused at store scope: the tenant-wide words and the switch hint", async () => {
    activeStore = { id: STORE, name: "Nasr City" };
    inspectRead.mockResolvedValue(ok(item(I1, { resolution_status: "dismissed" })));
    reopenWrite.mockResolvedValue(refused(403, "forbidden"));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    expect(await screen.findByText(/needs tenant-wide authority/)).toBeTruthy();
    expect(screen.getByText(/switch to All stores/)).toBeTruthy();
  });
  test("reopen with an uncertain answer keeps the key for the manual retry", async () => {
    inspectRead.mockResolvedValue(ok(item(I1, { resolution_status: "dismissed" })));
    reopenWrite.mockResolvedValueOnce(refused(503)).mockResolvedValueOnce(ok(item(I3), 201));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenWrite).toHaveBeenCalledTimes(1));
    await screen.findByText("req-5");
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenWrite).toHaveBeenCalledTimes(2));
    expect(reopenWrite.mock.calls[1]?.[1]).toBe(reopenWrite.mock.calls[0]?.[1]);
  });
  test("nothing is sent during the shared rate-limit window", async () => {
    rateActive = true;
    mount(`${PATH}?item=${I1}`);
    expect(await screen.findByRole("button", { name: "Dismiss" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Link to a product" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

describe("bulk dismiss", () => {
  test("a keyed command for the selection, with each outcome shown", async () => {
    bulkWrite.mockResolvedValue(
      ok({
        outcomes: [
          { id: I1, outcome: "dismissed" },
          { id: I2, outcome: "already_reconciled" },
        ],
      }),
    );
    mount(PATH);
    await screen.findByText(code(I1));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${code(I2)}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${code(I1)}` }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss selected" }));
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(bulkWrite).toHaveBeenCalledTimes(1));
    expect(bulkWrite.mock.calls[0]?.[0]).toEqual([I1, I2].sort());
    expect(typeof bulkWrite.mock.calls[0]?.[1]).toBe("string");
    expect((await screen.findAllByText("1 dismissed · 1 already handled")).length).toBeGreaterThan(
      0,
    );
  });
  test("over 200 selected: never sent, never clamped", async () => {
    const many = Array.from({ length: 201 }, (_, i) =>
      item(`0190f000-0000-7000-8000-${String(i).padStart(12, "0")}`),
    );
    listRead.mockResolvedValue(queue(many));
    mount(PATH);
    await screen.findByText("201 shown");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every shown code" }));
    expect(screen.getByText("201 selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss selected" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText(/at most 200 codes/)).toBeTruthy();
    expect(bulkWrite).not.toHaveBeenCalled();
  });
  test("the selection empties when a filter changes", async () => {
    mount(PATH);
    await screen.findByText(code(I1));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${code(I1)}` }));
    expect(screen.getByText("1 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Oldest first" }));
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    await screen.findByText(code(I1));
    expect(screen.queryByText("1 selected")).toBeNull();
  });
  test("no selection outside To review", async () => {
    mount(`${PATH}?status=resolved`);
    await screen.findByText(code(I1));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("RT-1742 review follow-ups", () => {
  test("a dismiss 409 reads the item again and shows its current state", async () => {
    dismissWrite.mockImplementation(async (id: string) => {
      dismissedIds.add(id);
      return refused(409, "already_reconciled");
    });
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Dismiss" }),
    );
    expect(await screen.findByText(/already been resolved/)).toBeTruthy();
    await waitFor(() => expect(inspectRead).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Reopen" })).toBeTruthy();
  });
  test("a reopen 409 (resolved meanwhile) reads the item again", async () => {
    let resolved = false;
    inspectRead.mockImplementation(async (id: string) =>
      ok(item(id, { resolution_status: resolved ? "resolved" : "dismissed" })),
    );
    reopenWrite.mockImplementation(async () => {
      resolved = true;
      return refused(409, "already_reconciled");
    });
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    expect(await screen.findByText(/only a dismissed item can be reopened/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull());
  });
  test("an uncertain reopen keeps its key after the inspector closes and reopens", async () => {
    inspectRead.mockResolvedValue(ok(item(I1, { resolution_status: "dismissed" })));
    reopenWrite.mockResolvedValueOnce(refused(503)).mockResolvedValueOnce(ok(item(I3), 201));
    mount(`${PATH}?status=dismissed&item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await screen.findByText("req-5");
    fireEvent.keyDown(screen.getByRole("complementary"), { key: "Escape" });
    await waitFor(() => expect(where()).not.toContain("item="));
    fireEvent.click(await screen.findByRole("link", { name: code(I1) }));
    fireEvent.click(await screen.findByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenWrite).toHaveBeenCalledTimes(2));
    expect(reopenWrite.mock.calls[1]?.[1]).toBe(reopenWrite.mock.calls[0]?.[1]);
  });
  test("an uncertain bulk dismiss keeps its key for the same selection", async () => {
    bulkWrite
      .mockResolvedValueOnce(refused(503))
      .mockResolvedValueOnce(ok({ outcomes: [{ id: I1, outcome: "dismissed" }] }));
    mount(PATH);
    await screen.findByText(code(I1));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${code(I1)}` }));
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss selected" }));
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Dismiss" }),
      );
      await waitFor(() => expect(bulkWrite).toHaveBeenCalledTimes(i + 1));
    }
    expect(bulkWrite.mock.calls[1]?.[1]).toBe(bulkWrite.mock.calls[0]?.[1]);
  });
  test("a write reads the Today unmatched count again", async () => {
    const qc = createQueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    dismissWrite.mockResolvedValue(ok(item(I1, { resolution_status: "dismissed" })));
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`${PATH}?item=${I1}`]}>
          <ShellProvider
            value={{ adapter: adapter(ALL_PATHS), workspaces: [], pickScope: async () => true }}
          >
            <OverlayRootProvider value={document.body}>
              <Routes>
                <Route path="/next/products/:view?/:item?" element={<ProductsPage />} />
              </Routes>
            </OverlayRootProvider>
          </ShellProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Dismiss" }),
    );
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ queryKey: ["overview", "today-unknown"] }),
    );
  });
  test("closing the inspector returns focus to the row that opened it", async () => {
    mount(PATH);
    const rowLink = await screen.findByRole("link", { name: code(I1) });
    fireEvent.click(rowLink);
    await screen.findByRole("button", { name: "Link to a product" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("link", { name: code(I1) })),
    );
  });
  test("link: target unavailable clears the choice", async () => {
    linkWrite.mockResolvedValue(refused(409, "target_unavailable"));
    mount(`${PATH}?item=${I1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Link to a product" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("radio", { name: /Olive oil 1L/ }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Link" }));
    await within(sheet).findByText(/no longer available/);
    expect(within(sheet).getByRole("button", { name: "Link" })).toHaveProperty("disabled", true);
  });
});
