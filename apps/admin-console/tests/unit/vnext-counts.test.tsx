import { translate } from "@/i18n";
import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { navigatorNav } from "@/shell/nav-model";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1753 (W1) Counts capture in VNext: a store's sessions, the open-count sheet (product picker,
 * keyed create), blind capture, and cut, submit and cancel, each confirmed first. Refusals read by
 * code from the classic catalog; an unclear answer keeps the Idempotency-Key. Data router, so Back
 * is real.
 */

const STORE = "0190f000-0000-7000-8000-0000000007a1";
const OTHER_STORE = "0190f000-0000-7000-8000-0000000007a2";
const SESSION = "0190f000-0000-7000-8000-0000000008a1";
const NEW_SESSION = "0190f000-0000-7000-8000-0000000008a2";
const P1 = "0190f000-0000-7000-8000-0000000009a1";
const AR_SUBMIT = "إرسال الجرد للمراجعة";
const P2 = "0190f000-0000-7000-8000-0000000009a2";
const P3 = "0190f000-0000-7000-8000-0000000009a3";
const LOC = "0190f000-0000-7000-8000-0000000007d1";
const ME = "0190f000-0000-7000-8000-0000000000a1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

let role = "owner";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const count = vi.hoisted(() => ({
  listCountSessions: vi.fn(),
  getCountSession: vi.fn(),
  createCountSession: vi.fn(),
  recordCountObservations: vi.fn(),
  takeCountCut: vi.fn(),
  submitCountSession: vi.fn(),
  cancelCountSession: vi.fn(),
  getCountSessionsSetting: vi.fn(),
  listCountVarianceLines: vi.fn(),
  approveCountSession: vi.fn(),
  requestCountRecount: vi.fn(),
}));
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  ...count,
}));
const locations = vi.fn();
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  listStockLocations: (...a: unknown[]) => locations(...a),
}));
const catalog = { list: vi.fn(), get: vi.fn() };
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => catalog.list(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => catalog.get(...a),
}));
const people = vi.fn();
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: (...a: unknown[]) => people(...a),
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });
const conflict = (code: string) => ({
  status: 409,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});

function session(over: Record<string, unknown> = {}) {
  return {
    id: SESSION,
    storeId: STORE,
    state: "open",
    scope: { kind: "products", productIds: [P1, P2] },
    note: null,
    cut: null,
    openedBy: ME,
    openedAt: "2026-11-16T08:00:00Z",
    counterIds: [],
    submittedBy: null,
    submittedAt: null,
    approval: null,
    cancellation: null,
    lateEventFindingCount: 0,
    updatedAt: "2026-11-16T08:00:00Z",
    ...over,
  };
}
const CUT = { watermark: "wm-0001", cutAt: "2026-11-16T08:15:00Z", takenBy: ME };

let allowed = ["/inventory"];
let storesState: "loading" | "ready" | "error" = "ready";
const storesRetry = vi.fn();
function adapter(): VNextAdapter {
  return {
    userId: ME,
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({
      rows: storesState === "ready" ? [{ id: STORE, name: "Nasr City" }] : [],
      state: storesState,
      retry: storesRetry,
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

let lastClient: ReturnType<typeof createQueryClient> | null = null;
/** The query client of the last mount, to make a read run again as the server would. */
const queryClient = () => {
  if (!lastClient) throw new Error("mount first");
  return lastClient;
};

function mount(path: string) {
  lastClient = createQueryClient();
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
    <QueryClientProvider client={lastClient}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const STORE_PATH = `/next/stock/counts/${STORE}`;
const SESSION_PATH = `${STORE_PATH}/${SESSION}`;
const where = () => screen.getByTestId("where").textContent ?? "";
const dialog = () => screen.getByRole("dialog");
const alertDialog = () => screen.getByRole("alertdialog");

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  setLocale("en");
  resetRateLimit();
  role = "owner";
  allowed = ["/inventory"];
  storesState = "ready";
  storesRetry.mockReset();
  for (const fn of Object.values(count)) fn.mockReset();
  for (const fn of [locations, catalog.list, catalog.get, people]) fn.mockReset();
  people.mockResolvedValue(ok({ items: [{ user_id: ME, display_name: "Amal Saleh" }] }));
  locations.mockResolvedValue(
    ok({
      items: [
        {
          id: LOC,
          storeId: STORE,
          code: "MAIN",
          name: "Main shelf",
          kind: "primary",
          isActive: true,
        },
      ],
    }),
  );
  catalog.get.mockImplementation(async (id: string) =>
    ok({ summary: { productId: id, name: id === P1 ? "Olive oil" : id === P2 ? "Rice" : "Tea" } }),
  );
  catalog.list.mockResolvedValue(
    ok({
      items: [
        { productId: P1, name: "Olive oil", primarySku: "OIL-1", trackingMode: "none" },
        { productId: P3, name: "Tea", primarySku: null, trackingMode: "batch" },
      ],
      nextCursor: null,
    }),
  );
  count.listCountSessions.mockResolvedValue(page([session()]));
  count.getCountSession.mockResolvedValue(ok(session()));
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("a store's count sessions (RT-1753)", () => {
  test("lists the store's sessions with status, product count and who opened it, linked to each", async () => {
    mount(STORE_PATH);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Open")).toBeTruthy();
    expect(within(table).getByText("2 products")).toBeTruthy();
    expect(await within(table).findByText("Amal Saleh")).toBeTruthy();
    const link = within(table).getAllByRole("link")[0];
    expect(link.getAttribute("href")).toBe(SESSION_PATH);
    expect(count.listCountSessions).toHaveBeenCalledWith(STORE, {});
  });

  test("the status filter asks the server for that state", async () => {
    mount(STORE_PATH);
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "submitted" } });
    await waitFor(() =>
      expect(count.listCountSessions).toHaveBeenLastCalledWith(STORE, { state: "submitted" }),
    );
  });

  test("a store outside the caller's scope, or a malformed id, is not available and reads nothing", async () => {
    mount(`/next/stock/counts/${OTHER_STORE}`);
    expect(await screen.findByText("Not available")).toBeTruthy();
    cleanup();
    mount("/next/stock/counts/not-a-uuid/also-not");
    expect(await screen.findByText("Not available")).toBeTruthy();
    expect(count.listCountSessions).not.toHaveBeenCalled();
    expect(count.getCountSession).not.toHaveBeenCalled();
  });

  test("nothing is read or offered until the caller's store list confirms the store", async () => {
    storesState = "loading";
    mount(SESSION_PATH);
    expect(screen.queryByRole("button", { name: "Take the Count Cut" })).toBeNull();
    cleanup();
    storesState = "error";
    mount(SESSION_PATH);
    const alert = await screen.findByRole("alert");
    expect(count.getCountSession).not.toHaveBeenCalled();
    fireEvent.click(within(alert).getByRole("button"));
    expect(storesRetry).toHaveBeenCalled();
  });

  test("without the inventory screens the count pages are not offered", async () => {
    allowed = [];
    mount(STORE_PATH);
    expect(await screen.findByText("Count sessions are not available")).toBeTruthy();
    expect(count.listCountSessions).not.toHaveBeenCalled();
  });
});

describe("roles and stores, as the shell grants them (RT-1753, RT-1745 AC a)", () => {
  const grant = (r: string) =>
    navigatorNav(r, { storeAccess: "specific" }).flatMap((g) => g.entries.map((e) => e.to));

  test.each(["tenant_admin", "store_manager"])(
    "a %s can list, open and capture in a store of theirs",
    async (r) => {
      role = r;
      allowed = grant(r);
      mount(STORE_PATH);
      expect(await screen.findByRole("table")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Open a count session" })).toBeTruthy();
      cleanup();
      mount(SESSION_PATH);
      expect(await screen.findByRole("button", { name: "Take the Count Cut" })).toBeTruthy();
      cleanup();
      count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
      mount(SESSION_PATH);
      expect(await screen.findByRole("button", { name: "Record count" })).toBeTruthy();
      cleanup();
      // The caller's store list (the shell's, by their access) holds only Nasr City.
      mount(`/next/stock/counts/${OTHER_STORE}`);
      expect(await screen.findByText("Not available")).toBeTruthy();
      expect(count.listCountSessions).toHaveBeenCalledTimes(1);
    },
  );

  test("a role without the inventory screens (cashier) gets no count page and reads nothing", async () => {
    role = "cashier";
    allowed = grant("cashier");
    expect(allowed).not.toContain("/inventory");
    mount(SESSION_PATH);
    expect(await screen.findByText("Not part of your access")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record count" })).toBeNull();
    expect(count.getCountSession).not.toHaveBeenCalled();
  });
});

describe("open a count session (RT-1753)", () => {
  test("finds products with the picker, opens with one key, and goes to the new session", async () => {
    count.createCountSession.mockResolvedValue({ status: 201, data: session({ id: NEW_SESSION }) });
    mount(STORE_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Open a count session" }));
    expect(where()).toBe(`${STORE_PATH}?panel=count-new`);
    fireEvent.click(await within(dialog()).findByLabelText("Olive oil"));
    expect(within(dialog()).getByText("Batch or serial")).toBeTruthy();
    fireEvent.change(within(dialog()).getByLabelText(/^Note/), { target: { value: " Aisle 3 " } });
    const submit = within(dialog()).getByRole("button", { name: "Open count session" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(where()).toBe(`${STORE_PATH}/${NEW_SESSION}`));
    expect(count.createCountSession).toHaveBeenCalledTimes(1);
    const [storeId, body, key] = count.createCountSession.mock.calls[0];
    expect(storeId).toBe(STORE);
    expect(body).toEqual({ scope: { kind: "products", productIds: [P1] }, note: "Aisle 3" });
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("a Reorder row's product comes already chosen (RTV-86)", async () => {
    count.createCountSession.mockResolvedValue({ status: 201, data: session({ id: NEW_SESSION }) });
    const router = mount(STORE_PATH);
    await act(() =>
      router.navigate(`${STORE_PATH}?panel=count-new`, {
        state: { vnextPanelData: { productId: P1, name: "Olive oil" } },
      }),
    );
    await screen.findByLabelText("Olive oil");
    expect(count.createCountSession).not.toHaveBeenCalled();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Open count session" }));
    await waitFor(() => expect(count.createCountSession).toHaveBeenCalledTimes(1));
    expect(count.createCountSession.mock.calls[0][1]).toEqual({
      scope: { kind: "products", productIds: [P1] },
    });
  });

  test("opening with no product is refused before any request", async () => {
    mount(`${STORE_PATH}?panel=count-new`);
    await screen.findByLabelText("Olive oil");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Open count session" }));
    expect(await within(dialog()).findByText("Choose at least one product.")).toBeTruthy();
    expect(count.createCountSession).not.toHaveBeenCalled();
  });

  test("a tracked product's refusal is the classic message with its code; the key is new next time", async () => {
    count.createCountSession.mockResolvedValue(conflict("count_tracked_product_refused"));
    mount(`${STORE_PATH}?panel=count-new`);
    fireEvent.click(await screen.findByLabelText("Tea"));
    const submit = within(dialog()).getByRole("button", { name: "Open count session" });
    fireEvent.click(submit);
    expect(
      await within(dialog()).findByText(/batch or serial product cannot be counted yet/),
    ).toBeTruthy();
    expect(within(dialog()).getByText("count_tracked_product_refused")).toBeTruthy();
    expect(within(dialog()).queryByText(/server words/)).toBeNull();
    fireEvent.click(submit);
    await waitFor(() => expect(count.createCountSession).toHaveBeenCalledTimes(2));
    expect(count.createCountSession.mock.calls[0][2]).not.toBe(
      count.createCountSession.mock.calls[1][2],
    );
  });

  test("closing a sheet with a chosen product asks before dropping it", async () => {
    mount(STORE_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Open a count session" }));
    fireEvent.click(await within(dialog()).findByLabelText("Olive oil"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    fireEvent.click(within(alertDialog()).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(where()).toBe(STORE_PATH));
  });
});

describe("blind capture (RT-1753)", () => {
  // Counting starts after the cut (RTV-37).
  beforeEach(() => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
  });

  test("before the cut there is no count form, only the step to take the cut", async () => {
    count.getCountSession.mockResolvedValue(ok(session()));
    mount(SESSION_PATH);
    expect(await screen.findByRole("button", { name: "Take the Count Cut" })).toBeTruthy();
    expect(screen.getByText(/Take it first, then count/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record count" })).toBeNull();
  });

  const record = async (qty: string) => {
    await screen.findByRole("option", { name: /Main shelf/ });
    fireEvent.change(screen.getByLabelText(/^Product/), { target: { value: P1 } });
    fireEvent.change(screen.getByLabelText(/^Stock location/), { target: { value: LOC } });
    fireEvent.change(screen.getByLabelText(/^Counted quantity/), { target: { value: qty } });
    fireEvent.change(screen.getByLabelText(/^Counted unit/), { target: { value: "kg" } });
    fireEvent.click(screen.getByRole("button", { name: "Record count" }));
  };

  test("records a position with a key; the same position again replaces its line", async () => {
    count.recordCountObservations.mockImplementation(
      async (_s: string, _id: string, obs: unknown[]) => ok({ observations: obs }),
    );
    mount(SESSION_PATH);
    await record("7");
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(1));
    const [storeId, sessionId, obs, key] = count.recordCountObservations.mock.calls[0];
    expect([storeId, sessionId]).toEqual([STORE, SESSION]);
    expect(obs).toEqual([
      {
        productId: P1,
        locationId: LOC,
        inventoryStatus: "sellable",
        countedQuantity: "7",
        stockingUnit: "kg",
      },
    ]);
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(await screen.findByText("Count recorded.")).toBeTruthy();
    await record("8");
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(within(screen.getByTestId("count-recorded")).getAllByRole("listitem")).toHaveLength(1),
    );
    expect(within(screen.getByTestId("count-recorded")).getByText("8 kg")).toBeTruthy();
  });

  test("finds a product of this count by name, SKU or a scanned barcode", async () => {
    count.recordCountObservations.mockImplementation(
      async (_s: string, _id: string, obs: unknown[]) => ok({ observations: obs }),
    );
    catalog.list.mockResolvedValue(
      ok({
        items: [{ productId: P2, name: "Rice", primarySku: "RICE-5", trackingMode: "none" }],
        nextCursor: null,
      }),
    );
    mount(SESSION_PATH);
    await screen.findByRole("option", { name: /Main shelf/ });
    const find = screen.getByLabelText(/^Find a product/);
    fireEvent.change(find, { target: { value: "6221000000011" } });
    fireEvent.keyDown(find, { key: "Enter" });
    expect(await screen.findByText("Chosen: Rice")).toBeTruthy();
    expect(catalog.list.mock.calls.at(-1)?.[0]).toMatchObject({ q: "6221000000011" });
    expect((screen.getByRole("combobox", { name: /^Product/ }) as HTMLSelectElement).value).toBe(
      P2,
    );
    fireEvent.change(screen.getByLabelText(/^Stock location/), { target: { value: LOC } });
    fireEvent.change(screen.getByLabelText(/^Counted quantity/), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText(/^Counted unit/), { target: { value: "bag" } });
    fireEvent.click(screen.getByRole("button", { name: "Record count" }));
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(1));
    expect(count.recordCountObservations.mock.calls[0][2][0]).toMatchObject({ productId: P2 });
  });

  test("a hand-picked product stays after a record; the same scan again picks again, from an empty field", async () => {
    count.recordCountObservations.mockImplementation(
      async (_s: string, _id: string, obs: unknown[]) => ok({ observations: obs }),
    );
    catalog.list.mockResolvedValue(
      ok({
        items: [{ productId: P2, name: "Rice", primarySku: "RICE-5", trackingMode: "none" }],
        nextCursor: null,
      }),
    );
    mount(SESSION_PATH);
    await screen.findByRole("option", { name: /Main shelf/ });
    const find = screen.getByLabelText(/^Find a product/) as HTMLInputElement;
    const product = () => screen.getByRole("combobox", { name: /^Product/ }) as HTMLSelectElement;
    fireEvent.change(find, { target: { value: "6221000000011" } });
    fireEvent.keyDown(find, { key: "Enter" });
    await waitFor(() => expect(product().value).toBe(P2));
    expect(find.value).toBe("");
    fireEvent.change(product(), { target: { value: P1 } });
    expect(screen.queryByText("Chosen: Rice")).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Stock location/), { target: { value: LOC } });
    fireEvent.change(screen.getByLabelText(/^Counted quantity/), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText(/^Counted unit/), { target: { value: "kg" } });
    fireEvent.click(screen.getByRole("button", { name: "Record count" }));
    expect(await screen.findByText("Count recorded.")).toBeTruthy();
    expect(count.recordCountObservations.mock.calls[0][2][0]).toMatchObject({ productId: P1 });
    expect(product().value).toBe(P1);
    fireEvent.change(find, { target: { value: "6221000000011" } });
    fireEvent.keyDown(find, { key: "Enter" });
    await waitFor(() => expect(product().value).toBe(P2));
  });

  test("a match outside this count is never chosen; several matches are offered", async () => {
    catalog.list.mockResolvedValue(
      ok({
        items: [{ productId: P3, name: "Tea", primarySku: null, trackingMode: "none" }],
        nextCursor: null,
      }),
    );
    mount(SESSION_PATH);
    await screen.findByRole("option", { name: /Main shelf/ });
    const find = screen.getByLabelText(/^Find a product/);
    fireEvent.change(find, { target: { value: "tea" } });
    fireEvent.keyDown(find, { key: "Enter" });
    expect(await screen.findByText(/No product in this count matches/)).toBeTruthy();
    expect((screen.getByRole("combobox", { name: /^Product/ }) as HTMLSelectElement).value).toBe(
      "",
    );
    catalog.list.mockResolvedValue(
      ok({
        items: [
          { productId: P1, name: "Olive oil", primarySku: "OIL-1", trackingMode: "none" },
          { productId: P2, name: "Rice", primarySku: "RICE-5", trackingMode: "none" },
        ],
        nextCursor: null,
      }),
    );
    fireEvent.change(find, { target: { value: "o" } });
    fireEvent.keyDown(find, { key: "Enter" });
    const list = await screen.findByRole("list", { name: "Products in this count that match" });
    fireEvent.click(within(list).getByRole("button", { name: "Rice" }));
    expect((screen.getByRole("combobox", { name: /^Product/ }) as HTMLSelectElement).value).toBe(
      P2,
    );
  });

  test("a refused line shows the classic message by its code, never the server's words", async () => {
    count.recordCountObservations.mockResolvedValue(conflict("count_session_not_in_state"));
    mount(SESSION_PATH);
    await record("7");
    expect(await screen.findByText(/not available in the session's current status/)).toBeTruthy();
    expect(screen.getByText("count_session_not_in_state")).toBeTruthy();
    expect(screen.queryByText(/server words/)).toBeNull();
    expect(screen.queryByText("Count recorded.")).toBeNull();
  });

  test("a double click while a line is in flight sends one request", async () => {
    let answer: (v: unknown) => void = () => {};
    count.recordCountObservations.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    mount(SESSION_PATH);
    await record("7");
    fireEvent.click(screen.getByRole("button", { name: "Record count" }));
    await waitFor(() => expect(count.recordCountObservations).toHaveBeenCalledTimes(1));
    answer(ok({ observations: [] }));
    expect(await screen.findByText("Count recorded.")).toBeTruthy();
    expect(count.recordCountObservations).toHaveBeenCalledTimes(1);
  });

  test("an invalid quantity is refused before any request, and focus goes to that field", async () => {
    mount(SESSION_PATH);
    await record("-1");
    expect(await screen.findByText(/Enter a quantity of zero or more/)).toBeTruthy();
    expect(count.recordCountObservations).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText(/^Counted quantity/)),
    );
  });
});

describe("cut, submit and cancel (RT-1753)", () => {
  test("the cut asks first, naming the store and the products; Keep sends nothing", async () => {
    count.takeCountCut.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Take the Count Cut" }));
    const ask = alertDialog();
    expect(within(ask).getByText(/Nasr City, 2 products/)).toBeTruthy();
    expect(within(ask).getByText(/This cannot be undone/)).toBeTruthy();
    expect(within(ask).getByText(/cannot be undone/)).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep the session" }));
    expect(count.takeCountCut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Take the Count Cut" }));
    const confirm = within(alertDialog()).getByRole("button", { name: "Take the Count Cut" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(count.takeCountCut).toHaveBeenCalledTimes(1));
    expect(count.takeCountCut.mock.calls[0].slice(0, 2)).toEqual([STORE, SESSION]);
  });

  const UTC_ZONES = { storeTimezone: "UTC", siteTimezone: "Africa/Cairo", retryAt: null };
  test.each([
    [
      "en",
      { ...UTC_ZONES, reason: "zones_differ" },
      ["Store: UTC. ERPNext: Africa/Cairo.", "Set the store's time zone", "cancel it"],
    ],
    [
      "ar",
      { ...UTC_ZONES, reason: "zones_differ" },
      ["المتجر: UTC. ERPNext: Africa/Cairo.", "اضبط المنطقة الزمنية للمتجر", "فألغه"],
    ],
    [
      "en",
      { ...UTC_ZONES, storeTimezone: "Asia/Dubai", reason: "zones_differ" },
      ["Correct the one that is wrong"],
    ],
    [
      "en",
      {
        reason: "zone_changed",
        storeTimezone: "Africa/Cairo",
        siteTimezone: "Africa/Cairo",
        retryAt: "2026-12-25T10:00:00.000Z",
      },
      [
        "less than 26 hours before the count, or after it",
        "Counting is possible again after Dec 25, 2026, 12:00",
      ],
    ],
    [
      "en",
      { ...UTC_ZONES, siteTimezone: null, reason: "site_zone_unreported" },
      ["Check that the Connector runs"],
    ],
    [
      "en",
      { ...UTC_ZONES, siteTimezone: "Cairo Time", reason: "site_zone_unrecognised" },
      ["ERPNext: Cairo Time.", "Choose an Area/City name"],
    ],
    [
      "en",
      { ...UTC_ZONES, storeTimezone: "Africa/Cairo", reason: "clock_change_hour" },
      ["this hour occurs twice"],
    ],
  ] as const)(
    "a cut the time zones refuse says why and what to do (RTV-44): %s %o",
    async (locale, details, texts) => {
      setLocale(locale);
      count.takeCountCut.mockResolvedValue({
        status: 409,
        error: { error: { code: "count_timezone_not_ready", message: "server words", details } },
      });
      mount(SESSION_PATH);
      const name = translate(locale, "counts.cut.action");
      fireEvent.click(await screen.findByRole("button", { name }));
      fireEvent.click(within(alertDialog()).getByRole("button", { name }));
      const hint = await screen.findByTestId("count-timezone");
      for (const text of texts) expect(hint.textContent).toContain(text);
      expect(screen.getByTestId("count-outcome").textContent).not.toContain("server words");
    },
  );

  test("after a cut, focus moves to the count form that just appeared, not past it", async () => {
    count.takeCountCut.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Take the Count Cut" }));
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    fireEvent.click(within(alertDialog()).getByRole("button", { name: "Take the Count Cut" }));
    await screen.findByRole("button", { name: "Submit for review" });
    await waitFor(() => expect(document.activeElement?.id).toBe("d-count-capture-h"));
  });

  test.each([
    ["en", "owner", "must be recorded or closed first", "Open sales the till could not send"],
    [
      "en",
      "tenant_admin",
      "must be recorded or closed first",
      "Open sales the till could not send",
    ],
    ["en", "store_manager", "Ask an owner or a tenant admin", null],
    ["ar", "owner", "تسجيل البيع الذي تعذّر إرساله", "افتح المبيعات التي تعذّر إرسالها من الجهاز"],
    [
      "ar",
      "tenant_admin",
      "تسجيل البيع الذي تعذّر إرساله",
      "افتح المبيعات التي تعذّر إرسالها من الجهاز",
    ],
    ["ar", "store_manager", "اطلب ذلك من المالك أو مدير المؤسسة", null],
  ] as const)(
    "a refused sale says what to do (RTV-38): %s, %s",
    async (locale, who, text, link) => {
      setLocale(locale);
      role = who;
      count.submitCountSession.mockResolvedValue({
        status: 409,
        error: {
          error: {
            code: "count_cut_barrier_not_met",
            message: "server words",
            request_id: REQUEST_ID,
            details: { devices: [{ deviceId: STORE, reason: "queue_pending" }], warehouses: [] },
          },
        },
      });
      count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
      mount(SESSION_PATH);
      const name = locale === "en" ? "Submit for review" : AR_SUBMIT;
      fireEvent.click(await screen.findByRole("button", { name }));
      fireEvent.click(within(alertDialog()).getByRole("button", { name }));
      const hint = await screen.findByTestId("count-refused-sales");
      expect(hint.textContent).toContain(text);
      const anchor = within(hint).queryByRole("link");
      expect(anchor?.textContent ?? null).toBe(link);
      expect(anchor?.getAttribute("href") ?? null).toBe(link && "/next/books/refused");
    },
  );

  test("a submit that is not ready lists the blockers the server named", async () => {
    count.submitCountSession.mockResolvedValue({
      status: 409,
      error: {
        error: {
          code: "count_cut_barrier_not_met",
          message: "server words",
          request_id: REQUEST_ID,
          details: {
            devices: [
              { deviceId: "0190f000-0000-7000-8000-00000000d001", reason: "queue_pending" },
            ],
            warehouses: [],
          },
        },
      },
    });
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
    fireEvent.click(within(alertDialog()).getByRole("button", { name: "Submit for review" }));
    const blockers = await screen.findByTestId("count-blockers");
    expect(within(blockers).getByText(/is not settled yet/)).toBeTruthy();
    expect(within(blockers).getByText(/a sale it could not send is still open/)).toBeTruthy();
    expect(screen.getByText(/Your counts are kept/)).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
  });

  test("an unclear submit keeps its key; a terminal answer takes a new one", async () => {
    count.getCountSession.mockResolvedValue(ok(session({ state: "cut_taken", cut: CUT })));
    count.submitCountSession.mockRejectedValueOnce(new Error("network"));
    count.submitCountSession.mockResolvedValueOnce(conflict("count_session_not_in_state"));
    count.submitCountSession.mockResolvedValue(ok(session({ state: "submitted", cut: CUT })));
    mount(SESSION_PATH);
    const submit = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Submit for review" }));
      fireEvent.click(within(alertDialog()).getByRole("button", { name: "Submit for review" }));
    };
    await submit();
    expect(await screen.findByText(/not known whether the request was applied/)).toBeTruthy();
    await submit();
    await waitFor(() => expect(count.submitCountSession).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/not available in the session's current status/)).toBeTruthy();
    await submit();
    await waitFor(() => expect(count.submitCountSession).toHaveBeenCalledTimes(3));
    const keys = count.submitCountSession.mock.calls.map((c) => c[2]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  test("a double click on the cancel sheet while it is in flight sends one cancel", async () => {
    let answer: (v: unknown) => void = () => {};
    count.cancelCountSession.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    mount(`${SESSION_PATH}?panel=count-cancel`);
    const reason = await screen.findByLabelText(/Reason for cancelling/);
    fireEvent.change(reason, { target: { value: "wrong shelf" } });
    const send = screen.getByRole("button", { name: "Confirm cancel" });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(count.cancelCountSession).toHaveBeenCalledTimes(1));
    answer(ok(session({ state: "cancelled" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(count.cancelCountSession).toHaveBeenCalledTimes(1);
  });

  test("a cancel whose answer was lost keeps its key across Back and the restored draft", async () => {
    count.cancelCountSession.mockResolvedValueOnce({ status: 503, error: {} });
    count.cancelCountSession.mockResolvedValue(ok(session({ state: "cancelled" })));
    const router = mount(SESSION_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel this count session" }));
    fireEvent.change(within(dialog()).getByLabelText(/Reason for cancelling/), {
      target: { value: "wrong shelf" },
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Confirm cancel" }));
    await waitFor(() => expect(count.cancelCountSession).toHaveBeenCalledTimes(1));
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = screen.queryByRole("alertdialog");
    if (ask) fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    if (!screen.queryByRole("dialog")) {
      fireEvent.click(screen.getByRole("button", { name: "Cancel this count session" }));
    }
    const reason = within(dialog()).getByLabelText(/Reason for cancelling/) as HTMLTextAreaElement;
    expect(reason.value).toBe("wrong shelf");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Confirm cancel" }));
    await waitFor(() => expect(count.cancelCountSession).toHaveBeenCalledTimes(2));
    expect(count.cancelCountSession.mock.calls[1][3]).toBe(
      count.cancelCountSession.mock.calls[0][3],
    );
  });

  test("cancel needs a reason, names the store and products, and sends the trimmed reason", async () => {
    count.cancelCountSession.mockResolvedValue(ok(session({ state: "cancelled" })));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel this count session" }));
    expect(where()).toBe(`${SESSION_PATH}?panel=count-cancel`);
    const sheet = dialog();
    expect(within(sheet).getByText(/Nasr City, 2 products. This cannot be undone./)).toBeTruthy();
    const send = within(sheet).getByRole("button", { name: "Confirm cancel" });
    fireEvent.click(send);
    expect(await within(sheet).findByText("Write the reason for cancelling.")).toBeTruthy();
    expect(count.cancelCountSession).not.toHaveBeenCalled();
    fireEvent.change(within(sheet).getByLabelText(/Reason for cancelling/), {
      target: { value: "  wrong shelf " },
    });
    fireEvent.click(send);
    await waitFor(() => expect(count.cancelCountSession).toHaveBeenCalledTimes(1));
    expect(count.cancelCountSession.mock.calls[0].slice(0, 3)).toEqual([
      STORE,
      SESSION,
      "wrong shelf",
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("Arabic product counts follow the plural rules, 100 and up included", async () => {
    setLocale("ar");
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `0190f000-0000-7000-8000-${String(i).padStart(12, "0")}`);
    count.listCountSessions.mockResolvedValue(
      page([
        session({ id: SESSION, scope: { kind: "products", productIds: ids(13) } }),
        session({ id: NEW_SESSION, scope: { kind: "products", productIds: ids(100) } }),
      ]),
    );
    mount(STORE_PATH);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("13 منتجًا")).toBeTruthy();
    expect(within(table).getByText("100 منتج")).toBeTruthy();
  });

  test("Arabic: the confirm and the refusals read from the Arabic copy", async () => {
    setLocale("ar");
    count.takeCountCut.mockResolvedValue(conflict("count_session_not_in_state"));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "قطع الجرد" }));
    expect(within(alertDialog()).getByText(/منتجان/)).toBeTruthy();
    expect(within(alertDialog()).getByText(/لا يمكن التراجع/)).toBeTruthy();
    fireEvent.click(within(alertDialog()).getByRole("button", { name: "قطع الجرد" }));
    expect(await screen.findByText("count_session_not_in_state")).toBeTruthy();
  });
});

describe("variance review, recount and approve (RT-1754)", () => {
  const OTHER = "0190f000-0000-7000-8000-0000000000b2";
  const submitted = (over: Record<string, unknown> = {}) =>
    session({
      state: "submitted",
      cut: CUT,
      submittedBy: OTHER,
      submittedAt: "2026-11-16T09:00:00Z",
      ...over,
    });
  const line = (productId: string, over: Record<string, unknown> = {}) => ({
    productId,
    lineVersion: `v1-${productId.slice(-2)}`,
    stockingUnit: "kg",
    expectedQuantity: "10",
    countedQuantity: "7",
    varianceQuantity: "-3",
    flags: [],
    acknowledgementRequired: false,
    acknowledgement: null,
    refusal: null,
    erpChange: null,
    observations: [
      { locationId: LOC, inventoryStatus: "sellable", countedQuantity: "7", stockingUnit: "kg" },
    ],
    ...over,
  });
  const flagged = (productId: string, version = "v1") =>
    line(productId, {
      lineVersion: version,
      flags: ["divergence"],
      acknowledgementRequired: true,
    });
  const approveButton = () => screen.getByRole("button", { name: "Approve the count" });

  beforeEach(() => {
    count.getCountSession.mockResolvedValue(ok(submitted()));
    count.listCountVarianceLines.mockResolvedValue(page([flagged(P1), line(P2)]));
  });

  test.each([
    ["en", "a shortage alone does not mean goods are missing"],
    ["ar", "النقص وحده لا يعني أن بضاعة مفقودة"],
  ] as const)("a first count is not proof of missing goods (RTV-38): %s", async (locale, text) => {
    setLocale(locale);
    count.getCountSession.mockResolvedValue(ok(session({ state: "submitted", cut: CUT })));
    count.listCountVarianceLines.mockResolvedValue(page([line(P1)]));
    mount(SESSION_PATH);
    expect(await screen.findByText(new RegExp(text))).toBeTruthy();
  });

  test("shows each line as the server sent it; approve waits for every flagged line's review", async () => {
    mount(SESSION_PATH);
    const rows = await screen.findAllByTestId("count-line");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("10 kg")).toBeTruthy();
    expect(within(rows[0]).getByText("-3")).toBeTruthy();
    expect(within(rows[0]).getByText("Differs from ERPNext")).toBeTruthy();
    expect(screen.getByText("1 flagged line is not reviewed yet.")).toBeTruthy();
    expect(approveButton()).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("Confirm review of Olive oil"));
    expect(screen.getByText("Every flagged line is reviewed. You can approve.")).toBeTruthy();
    expect(approveButton()).toHaveProperty("disabled", false);
    expect(screen.queryByRole("button", { name: "Record count" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel this count session" })).toBeTruthy();
  });

  const handChange = () =>
    line(P2, {
      varianceQuantity: "0",
      erpChange: { quantity: "2", reasons: ["hand_movements"] },
    });

  test.each([
    ["en", "approving raises ERPNext's stock by", "do not include|does not include"],
    ["ar", "الاعتماد سيزيد رصيد ERPNext بمقدار", "لا يشمل"],
  ] as const)(
    "a line that agrees but changes ERPNext says so: %s (RTV-41)",
    async (l, text, note) => {
      setLocale(l);
      count.listCountVarianceLines.mockResolvedValue(page([line(P1), handChange()]));
      mount(SESSION_PATH);
      const notice = await screen.findByTestId("count-erp-change");
      expect(notice.textContent).toContain(text);
      expect(notice.textContent).toContain("2 kg");
      expect(screen.getAllByTestId("count-erp-change")).toHaveLength(1);
      expect(screen.getByText(new RegExp(note))).toBeTruthy();
    },
  );

  test("a change ERPNext's side cannot size is said, never left to the variance (RTV-41)", async () => {
    count.listCountVarianceLines.mockResolvedValue(
      page([line(P1, { erpChange: { quantity: null, reasons: ["variance"] } })]),
    );
    mount(SESSION_PATH);
    expect((await screen.findByTestId("count-erp-change")).textContent).toContain(
      "How much that changes it is not known.",
    );
  });

  test("the confirmation counts the lines that change ERPNext beyond the variance (RTV-41)", async () => {
    count.listCountVarianceLines.mockResolvedValue(page([flagged(P1), handChange()]));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Confirm review of Olive oil"));
    fireEvent.click(approveButton());
    expect(
      within(alertDialog()).getByText(/1 line may change ERPNext's stock by something other than/),
    ).toBeTruthy();
  });

  test("a count refused because ERPNext's time zone changed says to count again, in both languages (RTV-70)", async () => {
    const postingRefusal = { code: "site_timezone_changed" };
    count.getCountSession.mockResolvedValue(
      ok(submitted({ state: "needs_attention", postingRefusal })),
    );
    mount(SESSION_PATH);
    const note = await screen.findByTestId("count-zone-refused");
    expect(note.textContent).toMatch(/then start a new count/);
    act(() => setLocale("ar"));
    expect((await screen.findByTestId("count-zone-refused")).textContent).toMatch(
      /ابدأ جردًا جديدًا/,
    );
  });

  test("approve stays disabled until every page of lines has loaded", async () => {
    let release: (v: unknown) => void = () => {};
    count.listCountVarianceLines
      .mockResolvedValueOnce(page([flagged(P1)], "c2"))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }),
      );
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Confirm review of Olive oil"));
    expect(screen.getByText("Loading every line before approval…")).toBeTruthy();
    expect(approveButton()).toHaveProperty("disabled", true);
    release(page([flagged(P2, "v9")]));
    expect(await screen.findByText("1 flagged line is not reviewed yet.")).toBeTruthy();
    expect(approveButton()).toHaveProperty("disabled", true);
  });

  test("approve asks first naming the store and lines, then sends the acknowledgements once with a key", async () => {
    count.approveCountSession.mockResolvedValue(ok(submitted({ state: "approved" })));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Confirm review of Olive oil"));
    fireEvent.click(approveButton());
    const ask = alertDialog();
    expect(within(ask).getByText(/Nasr City, 2 lines, 1 flagged line reviewed/)).toBeTruthy();
    expect(within(ask).getByText(/cannot be undone/)).toBeTruthy();
    const go = within(ask).getByRole("button", { name: "Approve the count" });
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(count.approveCountSession).toHaveBeenCalledTimes(1));
    const [storeId, sessionId, body, key] = count.approveCountSession.mock.calls[0];
    expect([storeId, sessionId]).toEqual([STORE, SESSION]);
    expect(body).toEqual({ acknowledgements: [{ productId: P1, lineVersion: "v1" }] });
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(await screen.findByText("Count approved.")).toBeTruthy();
  });

  test("a stale line refuses with the classic message and code, and the lines are read again", async () => {
    count.approveCountSession.mockResolvedValue(conflict("count_line_version_stale"));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Confirm review of Olive oil"));
    const reads = count.listCountVarianceLines.mock.calls.length;
    count.listCountVarianceLines.mockResolvedValue(page([flagged(P1, "v2"), line(P2)]));
    fireEvent.click(approveButton());
    fireEvent.click(within(alertDialog()).getByRole("button", { name: "Approve the count" }));
    expect(await screen.findByText(/A line changed after you reviewed it/)).toBeTruthy();
    expect(screen.getByText("count_line_version_stale")).toBeTruthy();
    await waitFor(() =>
      expect(count.listCountVarianceLines.mock.calls.length).toBeGreaterThan(reads),
    );
    // The acknowledgement was for v1: the line is v2 now, so it needs review again.
    expect(await screen.findByText("1 flagged line is not reviewed yet.")).toBeTruthy();
    expect(screen.queryByText("server words")).toBeNull();
  });

  test.each([
    ["count_approver_conflict", /Whoever took part in counting or submitting cannot approve/],
    ["count_self_approval_owner_only", /Only the owner of the business can change/],
  ])("a self-approval refusal (%s) shows the classic message with its code", async (code, text) => {
    count.approveCountSession.mockResolvedValue({
      status: 403,
      error: { error: { code, message: "server words", request_id: REQUEST_ID } },
    });
    count.listCountVarianceLines.mockResolvedValue(page([line(P1), line(P2)]));
    mount(SESSION_PATH);
    await screen.findAllByTestId("count-line");
    fireEvent.click(approveButton());
    fireEvent.click(within(alertDialog()).getByRole("button", { name: "Approve the count" }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText(code)).toBeTruthy();
    expect(screen.queryByText("server words")).toBeNull();
  });

  test("an approval whose answer was lost keeps its key for the next confirm", async () => {
    count.approveCountSession
      .mockResolvedValueOnce({ status: 503, error: {} })
      .mockResolvedValueOnce(ok(submitted({ state: "approved" })));
    count.listCountVarianceLines.mockResolvedValue(page([line(P1)]));
    mount(SESSION_PATH);
    await screen.findAllByTestId("count-line");
    for (const _ of [1, 2]) {
      fireEvent.click(approveButton());
      fireEvent.click(within(alertDialog()).getByRole("button", { name: "Approve the count" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }
    await waitFor(() => expect(count.approveCountSession).toHaveBeenCalledTimes(2));
    expect(count.approveCountSession.mock.calls[1][3]).toBe(
      count.approveCountSession.mock.calls[0][3],
    );
  });

  test("the viewer who submitted is told they took part (the server decides)", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted({ submittedBy: ME })));
    mount(SESSION_PATH);
    expect(await screen.findByTestId("count-took-part")).toBeTruthy();
  });

  test("recount sends the chosen products and the trimmed reason with a key, then clears the choice", async () => {
    count.requestCountRecount.mockResolvedValue(ok(submitted({ state: "cut_taken" })));
    mount(SESSION_PATH);
    const recount = await screen.findByRole("button", { name: "Send back for a recount" });
    expect(recount).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("Recount Rice"));
    fireEvent.click(screen.getByRole("button", { name: "Recount 1 product" }));
    expect(where()).toBe(`${SESSION_PATH}?panel=count-recount`);
    const sheet = dialog();
    expect(within(sheet).getByText("Rice")).toBeTruthy();
    expect(within(sheet).getByText(/Nasr City, 1 product: these go back to counting/)).toBeTruthy();
    const send = within(sheet).getByRole("button", { name: "Recount 1 product" });
    fireEvent.click(send);
    expect(await within(sheet).findByText("Write the reason for the recount.")).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText(/Reason for the recount/), {
      target: { value: " shelf moved " },
    });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(count.requestCountRecount).toHaveBeenCalledTimes(1));
    const [storeId, sessionId, body, key] = count.requestCountRecount.mock.calls[0];
    expect([storeId, sessionId]).toEqual([STORE, SESSION]);
    expect(body).toEqual({ productIds: [P2], reason: "shelf moved" });
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Sent back for a recount.")).toBeTruthy();
    // The opener is disabled now (nothing chosen): focus goes to the review heading instead.
    await waitFor(() => expect(document.activeElement?.id).toBe("d-count-variance-h"));
  });

  test("after a recount the session reads as cut taken and focus lands on the count form", async () => {
    count.requestCountRecount.mockImplementation(async () => {
      count.getCountSession.mockResolvedValue(ok(submitted({ state: "cut_taken" })));
      return ok(submitted({ state: "cut_taken" }));
    });
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Recount Rice"));
    fireEvent.click(screen.getByRole("button", { name: "Recount 1 product" }));
    fireEvent.change(within(dialog()).getByLabelText(/Reason for the recount/), {
      target: { value: "shelf moved" },
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Recount 1 product" }));
    await waitFor(() => expect(screen.queryByTestId("count-line")).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("d-count-capture-h"));
  });

  test("the approve confirm closes when the lines are read again while it is open", async () => {
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Confirm review of Olive oil"));
    fireEvent.click(approveButton());
    expect(alertDialog()).toBeTruthy();
    let release: (v: unknown) => void = () => {};
    count.listCountVarianceLines.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    act(() => {
      void queryClient().invalidateQueries({ queryKey: ["counts"] });
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(approveButton()).toHaveProperty("disabled", true);
    await act(async () => {
      release(page([flagged(P1), line(P2)]));
    });
    await waitFor(() => expect(approveButton()).toHaveProperty("disabled", false));
    expect(count.approveCountSession).not.toHaveBeenCalled();
  });

  test("a recount whose answer was lost keeps its key across Back and the restored draft", async () => {
    count.requestCountRecount.mockResolvedValueOnce({ status: 503, error: {} });
    count.requestCountRecount.mockResolvedValue(ok(submitted({ state: "cut_taken" })));
    const router = mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Recount Rice"));
    fireEvent.click(screen.getByRole("button", { name: "Recount 1 product" }));
    fireEvent.change(within(dialog()).getByLabelText(/Reason for the recount/), {
      target: { value: "shelf moved" },
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Recount 1 product" }));
    await waitFor(() => expect(count.requestCountRecount).toHaveBeenCalledTimes(1));
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = screen.queryByRole("alertdialog");
    if (ask) fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    if (!screen.queryByRole("dialog")) {
      fireEvent.click(screen.getByRole("button", { name: "Recount 1 product" }));
    }
    fireEvent.click(within(dialog()).getByRole("button", { name: "Recount 1 product" }));
    await waitFor(() => expect(count.requestCountRecount).toHaveBeenCalledTimes(2));
    expect(count.requestCountRecount.mock.calls[1][3]).toBe(
      count.requestCountRecount.mock.calls[0][3],
    );
  });

  test("recount ticks drop when the session's state changes", async () => {
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Recount Rice"));
    expect(screen.getByRole("button", { name: "Recount 1 product" })).toBeTruthy();
    // A recount done elsewhere, then a new submit: the old ticks must not come back.
    count.getCountSession.mockResolvedValue(ok(submitted({ state: "cut_taken" })));
    await act(async () => {
      await queryClient().invalidateQueries();
    });
    await waitFor(() => expect(screen.queryByTestId("count-line")).toBeNull());
    count.getCountSession.mockResolvedValue(ok(submitted()));
    await act(async () => {
      await queryClient().invalidateQueries();
    });
    await screen.findAllByTestId("count-line");
    expect(screen.getByRole("button", { name: "Send back for a recount" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("an approved session names its approver and policy, and warns when self-approved", async () => {
    count.getCountSession.mockResolvedValue(
      ok(
        submitted({
          state: "approved",
          approval: {
            approvedBy: OTHER,
            approvedAt: "2026-11-16T10:00:00Z",
            policy: "small_merchant_exception",
            selfApproved: true,
          },
        }),
      ),
    );
    mount(SESSION_PATH);
    expect(await screen.findByText("Small-shop exception", { exact: false })).toBeTruthy();
    expect(screen.getByTestId("count-self-approved")).toBeTruthy();
    expect(screen.getByText("Self-approved")).toBeTruthy();
  });

  test("a strict approval shows no self-approval warning", async () => {
    count.getCountSession.mockResolvedValue(
      ok(
        submitted({
          state: "approved",
          approval: {
            approvedBy: OTHER,
            approvedAt: "2026-11-16T10:00:00Z",
            policy: "strict_separation",
            selfApproved: false,
          },
        }),
      ),
    );
    mount(SESSION_PATH);
    await screen.findAllByTestId("count-line");
    expect(screen.queryByTestId("count-self-approved")).toBeNull();
  });

  test("a refused recount shows the classic message by its code", async () => {
    count.requestCountRecount.mockResolvedValue(conflict("count_session_not_in_state"));
    mount(SESSION_PATH);
    fireEvent.click(await screen.findByLabelText("Recount Rice"));
    fireEvent.click(screen.getByRole("button", { name: "Recount 1 product" }));
    fireEvent.change(within(dialog()).getByLabelText(/Reason for the recount/), {
      target: { value: "shelf moved" },
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Recount 1 product" }));
    expect(await within(dialog()).findByText("count_session_not_in_state")).toBeTruthy();
    expect(within(dialog()).getByText(/The recount was not sent/)).toBeTruthy();
  });

  test.each([
    ["submitted", /Count it again; if it is skipped again/],
    ["approved", /start a new count for this product once its waiting sales are processed/],
  ])(
    "a skipped product is counted at the top and says why and what to do (%s)",
    async (state, next) => {
      count.getCountSession.mockResolvedValue(ok(submitted({ state })));
      count.listCountVarianceLines.mockResolvedValue(
        page([line(P1, { refusal: { code: "count_line_movement_unclear" } }), line(P2)]),
      );
      mount(SESSION_PATH);
      expect((await screen.findByTestId("count-skipped")).textContent).toContain(
        "1 product is skipped: this count does not change its stock.",
      );
      const [skipped] = screen.getAllByTestId("count-line");
      expect(within(skipped).getByText(next)).toBeTruthy();
      expect(within(skipped).getByText("Will not post")).toBeTruthy();
    },
  );

  test("a skipped product also says to check the till clocks (RTV-43)", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted({ state: "submitted" })));
    count.listCountVarianceLines.mockResolvedValue(
      page([line(P1, { refusal: { code: "count_line_movement_unclear" } })]),
    );
    mount(SESSION_PATH);
    expect(await screen.findByText(/check the clocks of the tills/i)).toBeTruthy();
  });

  test("a line ERPNext refused says why on the review (RTV-43)", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted({ state: "needs_attention" })));
    count.listCountVarianceLines.mockResolvedValue(
      page([
        line(P1, {
          erpRefusal: { code: "uom_mismatch", message: "No valuation rate for OIL-1" },
        }),
      ]),
    );
    mount(SESSION_PATH);
    const note = await screen.findByTestId("count-erp-refusal");
    expect(note.textContent).toContain("ERPNext did not take this line.");
    expect(note.textContent).toContain("No valuation rate for OIL-1");
    expect(note.textContent).toContain("uom_mismatch");
  });

  test("an approved session shows its lines read-only, with reviewed and refused marks", async () => {
    count.getCountSession.mockResolvedValue(ok(submitted({ state: "approved" })));
    count.listCountVarianceLines.mockResolvedValue(
      page(
        [
          flagged(P1),
          line(P2, { refusal: { code: "count_line_unmapped" }, flags: ["unmapped"] }),
        ].map((l, i) => (i === 0 ? { ...l, acknowledgement: { lineVersion: "v1" } } : l)),
      ),
    );
    mount(SESSION_PATH);
    await screen.findAllByTestId("count-line");
    expect(screen.getByText("Reviewed")).toBeTruthy();
    expect(screen.getByText("Will not post")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve the count" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  test("a variance read that fails says so with Retry, and approve is not offered as ready", async () => {
    count.listCountVarianceLines.mockResolvedValue({ status: 500, error: {} });
    mount(SESSION_PATH);
    expect(await screen.findByText(/Variances could not be loaded/)).toBeTruthy();
    expect(approveButton()).toHaveProperty("disabled", true);
    expect(screen.queryByText("Loading every line before approval…")).toBeNull();
  });

  test("Arabic: the approve confirm reads from the Arabic copy, with the dual", async () => {
    setLocale("ar");
    count.listCountVarianceLines.mockResolvedValue(page([line(P1), line(P2)]));
    mount(SESSION_PATH);
    await screen.findAllByTestId("count-line");
    fireEvent.click(screen.getByRole("button", { name: "اعتماد الجرد" }));
    expect(within(alertDialog()).getByText(/سطران/)).toBeTruthy();
    expect(within(alertDialog()).getByText(/لا يمكن التراجع/)).toBeTruthy();
  });
});
