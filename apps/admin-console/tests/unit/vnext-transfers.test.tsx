import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import { type TransferProposal, proposalFrom, proposalState } from "@/next/stock/transferProposal";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { navigatorNav } from "@/shell/nav-model";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page as catalogPage, product } from "./catalog-fixtures";
import { R1, writeOff } from "./write-off-fixtures";

/**
 * RT-1755 (W3a) Stock > Transfers in VNext: the tenant's Transfers with a state filter, one
 * Transfer's record page, and "New transfer" in the side sheet. The create is keyed and a retry
 * after no answer (also after Back) reuses the key; a store-limited caller may send to any ACTIVE
 * store of the tenant. Refusals read by code from the classic catalog. Data router, so Back is real.
 */

const CAIRO = "0190f000-0000-7000-8000-0000000007a1";
const ALEX = "0190f000-0000-7000-8000-0000000007a2";
const GIZA = "0190f000-0000-7000-8000-0000000007a3";
const CLOSED_STORE = "0190f000-0000-7000-8000-0000000007a4";
const T1 = "0190f000-0000-7000-8000-00000000a001";
const T_NEW = "0190f000-0000-7000-8000-00000000a0ff";
const LINE = "0190f000-0000-7000-8000-00000000b001";
const OIL = "0190f000-0000-7000-8000-0000000007c1";
const MILK = "0190f000-0000-7000-8000-0000000007c2";
const BATCH_A = "0190f000-0000-7000-8000-0000000007f1";
const ME = "0190f000-0000-7000-8000-0000000000a1";
const LOC_MAIN = "0190f000-0000-7000-8000-0000000007d1";
const LOC_BACK = "0190f000-0000-7000-8000-0000000007d2";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";
const KEY_SHAPE = /^[\x21-\x7E]{16,128}$/;

let role = "owner";
let activeStore: { id: string; name: string } | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const api = vi.hoisted(() => ({
  listShipmentTransfers: vi.fn(),
  getShipmentTransfer: vi.fn(),
  createShipmentTransfer: vi.fn(),
  getOnHand: vi.fn(),
  listTrackingIdentities: vi.fn(),
  listStockLocations: vi.fn(),
  approveShipmentTransfer: vi.fn(),
  cancelShipmentTransfer: vi.fn(),
  dispatchShipmentTransfer: vi.fn(),
  recordShipmentTransferReceipt: vi.fn(),
  closeShipmentTransfer: vi.fn(),
  requestTransferShortClose: vi.fn(),
}));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  ...api,
}));
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
}));
const catalog = { list: vi.fn(), get: vi.fn() };
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => catalog.list(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => catalog.get(...a),
}));

const levelsApi = vi.hoisted(() => ({ consoleGetProductStockLevels: vi.fn() }));
vi.mock("@/lib/stock-level-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/stock-level-queries")>()),
  ...levelsApi,
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });
const refused = (status: number, code: string) => ({
  status,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});

function transfer(over: Record<string, unknown> = {}) {
  return {
    id: T1,
    sourceStoreId: CAIRO,
    destinationStoreId: ALEX,
    state: "draft",
    lines: [
      {
        id: LINE,
        lineSeq: 1,
        tenantProductRef: OIL,
        stockingUnit: "kg",
        trackingIdentityId: null,
        quantity: "10.0000",
        dispatchedQuantity: "0.0000",
        receivedQuantity: "0.0000",
        shortClosedQuantity: "0.0000",
        inTransitQuantity: "0.0000",
        dispatchMovementId: null,
      },
    ],
    reason: "Weekend restock",
    createdBy: ME,
    createdAt: "2026-11-20T08:00:00Z",
    approval: null,
    reservation: null,
    dispatch: null,
    dispatchIntegrationState: null,
    shortClose: null,
    closure: null,
    cancellation: null,
    receiptCount: 0,
    updatedAt: "2026-11-20T08:00:00Z",
    ...over,
  };
}

/** The tenant's stores: Giza is not one of the caller's stores; one store is closed. */
const STORES = [
  { id: CAIRO, code: "CAI", name: "Cairo Festival", timezone: "Africa/Cairo", is_active: true },
  { id: ALEX, code: "ALX", name: "Alexandria", timezone: "Africa/Cairo", is_active: true },
  { id: GIZA, code: "GIZ", name: "Giza", timezone: "Africa/Cairo", is_active: true },
  { id: CLOSED_STORE, code: "OLD", name: "Old Branch", timezone: "Africa/Cairo", is_active: false },
];

let allowed = ["/inventory"];
/** The caller's own stores, as the shell lists them (a store manager's grant). */
let mine = [
  { id: CAIRO, name: "Cairo Festival" },
  { id: ALEX, name: "Alexandria" },
];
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
    useStores: () => ({ rows: mine, state: "ready", retry: () => {} }),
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

function splitPath(path: string): { pathname: string; search: string } {
  const [pathname = "", search = ""] = path.split("?");
  return { pathname, search: search ? `?${search}` : "" };
}

let lastClient: ReturnType<typeof createQueryClient> | null = null;

function mount(path: string, state?: unknown) {
  const client = createQueryClient();
  lastClient = client;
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
    { initialEntries: [state === undefined ? path : { ...splitPath(path), state }] },
  );
  render(
    <QueryClientProvider client={client}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const LIST = "/next/stock/transfers";

async function mountSheet() {
  const router = mount(`${LIST}?panel=transfer-new`);
  // A linked panel rewrites its history entry once it shows (RT-1744): let that settle first.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  await screen.findByRole("dialog", { name: "New transfer" });
  return router;
}
const NEW = `${LIST}?panel=transfer-new`;
const where = () => screen.getByTestId("where").textContent ?? "";
const dialog = () => screen.getByRole("dialog");
const sendButton = () =>
  within(dialog()).getByRole("button", { name: /Save transfer draft|Send the same request again/ });

const storeField = (label: string) => within(dialog()).getByLabelText(new RegExp(`^${label}`));

async function chooseStore(label: string, id: string, name: string) {
  const select = storeField(label);
  await within(select).findByRole("option", { name });
  fireEvent.change(select, { target: { value: id } });
}

async function addProduct(name: string) {
  fireEvent.change(within(dialog()).getByLabelText(/^Add a product/), { target: { value: name } });
  fireEvent.click(within(dialog()).getByRole("button", { name: "Search" }));
  fireEvent.click(await within(dialog()).findByRole("button", { name: `Add ${name}` }));
}

/** A source, a destination and one untracked product with a quantity, ready to send. */
async function fillReady(destination: readonly [string, string] = [ALEX, "Alexandria"]) {
  await chooseStore("Source store", CAIRO, "Cairo Festival");
  await chooseStore("Destination store", destination[0], destination[1]);
  await addProduct("Olive oil");
  await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
  fireEvent.change(within(dialog()).getByLabelText(/^Quantity/), { target: { value: "2.5" } });
}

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
  activeStore = null;
  allowed = ["/inventory"];
  mine = [
    { id: CAIRO, name: "Cairo Festival" },
    { id: ALEX, name: "Alexandria" },
  ];
  for (const fn of [...Object.values(api), listStores, catalog.list, catalog.get]) fn.mockReset();
  levelsApi.consoleGetProductStockLevels.mockReset();
  levelsApi.consoleGetProductStockLevels.mockImplementation(async (productId: string) =>
    ok({ productId, tenantLevel: null, storeLevels: [] }),
  );
  listStores.mockResolvedValue({ status: 200, data: STORES });
  api.listShipmentTransfers.mockResolvedValue(page([transfer()]));
  api.getShipmentTransfer.mockResolvedValue(ok(transfer()));
  api.createShipmentTransfer.mockResolvedValue({ status: 201, data: transfer({ id: T_NEW }) });
  api.getOnHand.mockImplementation(async (storeId: string, productId: string) =>
    ok({
      storeId,
      productId,
      quantity: "10.0000",
      stockingUnit: "kg",
      negativeBalance: false,
      sellableQuantity: "8.0000",
      statusQuantities: [],
    }),
  );
  api.listTrackingIdentities.mockResolvedValue(
    page([{ id: BATCH_A, productId: MILK, kind: "batch", code: "LOT-A", expiryDate: null }]),
  );
  catalog.list.mockImplementation(async () =>
    catalogPage([
      product({ productId: OIL, name: "Olive oil", trackingMode: "none", primarySku: "OIL-1" }),
      product({ productId: MILK, name: "Fresh milk", trackingMode: "batch", primarySku: null }),
    ]),
  );
  api.listStockLocations.mockResolvedValue(
    ok({
      items: [
        {
          id: LOC_MAIN,
          storeId: ALEX,
          code: "MAIN",
          name: "Main",
          kind: "primary",
          isActive: true,
        },
      ],
    }),
  );
  catalog.get.mockImplementation(async (id: string) =>
    ok({ summary: { productId: id, name: id === OIL ? "Olive oil" : "Fresh milk" } }),
  );
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the tenant's Transfers (RT-1755)", () => {
  test("lists each Transfer with its route by store name, state and lines, linked to its page", async () => {
    mount(LIST);
    const table = await screen.findByRole("table");
    expect(await within(table).findByText("Cairo Festival")).toBeTruthy();
    expect(within(table).getByText("Alexandria")).toBeTruthy();
    expect(within(table).getByText("Draft")).toBeTruthy();
    const link = within(table).getAllByRole("link")[0];
    expect(link.getAttribute("href")).toBe(`${LIST}/${T1}`);
    expect(screen.getByRole("link", { name: "Transfers" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  test("the state filter asks the server for that state and keeps it in the URL", async () => {
    mount(LIST);
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "in_transit" } });
    await waitFor(() =>
      expect(api.listShipmentTransfers).toHaveBeenLastCalledWith(
        { state: "in_transit" },
        expect.anything(),
      ),
    );
    expect(where()).toBe(`${LIST}?state=in_transit`);
  });

  test("the API's 404 reads as not available, never as an empty list", async () => {
    api.listShipmentTransfers.mockResolvedValue({ status: 404, error: {} });
    mount(LIST);
    expect(
      await screen.findByText("Stock transfers are not available for this organization."),
    ).toBeTruthy();
    expect(screen.queryByText("There are no stock transfers yet.")).toBeNull();
  });

  test("a Transfer's page shows its route, state, reason and lines as the server sent them", async () => {
    mount(`${LIST}/${T1}`);
    const line = await screen.findByTestId("transfer-line");
    expect(await within(line).findByText("Olive oil")).toBeTruthy();
    expect(screen.getByText("Weekend restock")).toBeTruthy();
    expect(screen.getAllByText("Draft").length).toBeGreaterThan(0);
    expect(api.getShipmentTransfer).toHaveBeenCalledWith(T1);
    expect(
      screen.getByRole("link", { name: "Open transfers on the classic console" }),
    ).toBeTruthy();
  });

  test("a malformed id is never sent and reads as not found", async () => {
    mount(`${LIST}/not-a-uuid`);
    expect(await screen.findByText("This transfer is not available.")).toBeTruthy();
    expect(api.getShipmentTransfer).not.toHaveBeenCalled();
  });
});

describe("roles, as the shell grants them (RT-1755, RT-1745 AC a)", () => {
  const grant = (r: string) =>
    navigatorNav(r, { storeAccess: "specific" }).flatMap((g) => g.entries.map((e) => e.to));

  test.each(["tenant_admin", "store_manager"])(
    "a %s lists and may open New transfer",
    async (r) => {
      role = r;
      allowed = grant(r);
      mount(LIST);
      expect(await screen.findByRole("table")).toBeTruthy();
      expect(screen.getByRole("button", { name: "New transfer" })).toBeTruthy();
    },
  );

  test("a store-limited caller may send to any active store of the tenant (W3a-2)", async () => {
    role = "store_manager";
    allowed = grant("store_manager");
    await mountSheet();
    await chooseStore("Source store", CAIRO, "Cairo Festival");
    const source = storeField("Source store");
    // The source lists only the caller's stores.
    expect(within(source).queryByRole("option", { name: "Giza" })).toBeNull();
    const destination = storeField("Destination store");
    expect(await within(destination).findByRole("option", { name: "Giza" })).toBeTruthy();
    expect(within(destination).getByRole("option", { name: "Alexandria" })).toBeTruthy();
    expect(within(destination).queryByRole("option", { name: "Cairo Festival" })).toBeNull();
    expect(within(destination).queryByRole("option", { name: "Old Branch" })).toBeNull();
  });

  test("a role without the inventory screens (cashier) gets no Transfers and reads nothing", async () => {
    role = "cashier";
    allowed = grant("cashier");
    expect(allowed).not.toContain("/inventory");
    mount(LIST);
    expect(await screen.findByText("Not part of your access")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Transfers" })).toBeNull();
    expect(api.listShipmentTransfers).not.toHaveBeenCalled();
  });
});

describe("New transfer from a Reorder suggestion (RTV-65)", () => {
  const PROPOSAL: TransferProposal = {
    storeId: ALEX,
    storeName: "Alexandria",
    productId: OIL,
    productName: "Olive oil",
    quantity: "14.0000",
    unit: "kg",
  };

  async function mountProposal(over: Partial<TransferProposal> = {}) {
    const router = mount(NEW, proposalState({ ...PROPOSAL, ...over }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await screen.findByRole("dialog", { name: "New transfer" });
    return router;
  }
  const quantity = () => within(dialog()).getByLabelText(/^Quantity/) as HTMLInputElement;
  const OTHER_UNIT = /^This quantity was entered in another unit/;

  test("opens filled in; the person chooses the source, and only their submit sends a draft", async () => {
    await mountProposal();
    const destination = storeField("Destination store") as HTMLSelectElement;
    await waitFor(() => expect(destination.value).toBe(ALEX));
    expect((storeField("Source store") as HTMLSelectElement).value).toBe("");
    expect(quantity().value).toBe("14");
    expect(within(dialog()).getByText("Filled in from a reorder suggestion")).toBeTruthy();
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText("Choose the source store.")).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();

    await chooseStore("Source store", CAIRO, "Cairo Festival");
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    fireEvent.click(sendButton());
    await waitFor(() => expect(where()).toBe(`${LIST}/${T_NEW}`));
    expect(api.createShipmentTransfer).toHaveBeenCalledTimes(1);
    expect(api.createShipmentTransfer.mock.calls[0][0]).toEqual({
      sourceStoreId: CAIRO,
      destinationStoreId: ALEX,
      lines: [
        { tenantProductRef: OIL, quantity: "14", stockingUnit: "kg", trackingIdentityId: null },
      ],
      reason: null,
    });
    expect(api.approveShipmentTransfer).not.toHaveBeenCalled();
    expect(api.dispatchShipmentTransfer).not.toHaveBeenCalled();
  });

  test("a source that counts in another unit needs a quantity typed in its own unit", async () => {
    await mountProposal({ unit: "bottle" });
    await chooseStore("Source store", CAIRO, "Cairo Festival");
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText(OTHER_UNIT)).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
    fireEvent.change(quantity(), { target: { value: "3" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(1));
    expect(api.createShipmentTransfer.mock.calls[0][0].lines[0]).toMatchObject({
      quantity: "3",
      stockingUnit: "kg",
    });
  });

  test("a quantity typed before the source is known keeps the suggestion's unit", async () => {
    await mountProposal({ unit: "bottle" });
    fireEvent.change(quantity(), { target: { value: "30" } });
    await chooseStore("Source store", CAIRO, "Cairo Festival");
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText(OTHER_UNIT)).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
  });

  test("a quantity typed in one source's unit is not sent in another source's", async () => {
    mine = [...mine, { id: GIZA, name: "Giza" }];
    const kg = api.getOnHand.getMockImplementation();
    api.getOnHand.mockImplementation(async (storeId: string, ...rest: unknown[]) => {
      const found = await kg?.(storeId, ...rest);
      return storeId === GIZA ? { ...found, data: { ...found.data, stockingUnit: "box" } } : found;
    });
    await mountProposal();
    await chooseStore("Source store", CAIRO, "Cairo Festival");
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    fireEvent.change(quantity(), { target: { value: "13" } });
    await chooseStore("Source store", GIZA, "Giza");
    await within(dialog()).findByLabelText(/^Quantity \(box\)/);
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText(OTHER_UNIT)).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
    fireEvent.change(quantity(), { target: { value: "2" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(1));
    expect(api.createShipmentTransfer.mock.calls[0][0].lines[0]).toMatchObject({
      quantity: "2",
      stockingUnit: "box",
    });
  });

  test("the suggestion stays on its own panel: the page under it does not carry it", async () => {
    const router = await mountProposal();
    expect(proposalFrom(router.state.location.state)).toEqual(PROPOSAL);
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(proposalFrom(router.state.location.state)).toBeNull();
  });

  test("a lost answer, then Back: the same key and body, so no second draft", async () => {
    // One own store: the source is chosen for the person, so nothing on the sheet was changed.
    mine = [{ id: CAIRO, name: "Cairo Festival" }];
    api.createShipmentTransfer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const router = await mountProposal();
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    fireEvent.click(sendButton());
    await within(dialog()).findByRole("button", { name: "Send the same request again" });
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    fireEvent.click(
      await within(dialog()).findByRole("button", { name: "Send the same request again" }),
    );
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(2));
    expect(api.createShipmentTransfer.mock.calls[1]).toEqual(
      api.createShipmentTransfer.mock.calls[0].map((x: unknown) =>
        x instanceof AbortSignal ? expect.anything() : x,
      ),
    );
  });

  test("untouched, it closes without a question; the page's own button then starts empty", async () => {
    const router = await mountProposal();
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(where()).toBe(LIST);
    fireEvent.click(screen.getByRole("button", { name: "New transfer" }));
    await screen.findByRole("dialog", { name: "New transfer" });
    expect(within(dialog()).getByText("No products added yet.")).toBeTruthy();
    expect(within(dialog()).queryByText("Filled in from a reorder suggestion")).toBeNull();
  });

  test("a history state that is not a whole proposal is ignored", () => {
    expect(proposalFrom(proposalState(PROPOSAL))).toEqual(PROPOSAL);
    for (const state of [
      null,
      "x",
      {},
      { vnextPanelData: null },
      proposalState({ ...PROPOSAL, quantity: "-4" }),
      proposalState({ ...PROPOSAL, quantity: "0.0000" }),
      proposalState({ ...PROPOSAL, storeId: "" }),
    ]) {
      expect(proposalFrom(state)).toBeNull();
    }
  });
});

describe("New transfer (RT-1755)", () => {
  test("sends one keyed request and opens the new Transfer in place of the sheet (W3a-1)", async () => {
    const router = mount(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "New transfer" }));
    expect(where()).toBe(NEW);
    await fillReady([GIZA, "Giza"]);
    fireEvent.change(within(dialog()).getByLabelText(/^Reason for the transfer/), {
      target: { value: "  Weekend restock " },
    });
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    await waitFor(() => expect(where()).toBe(`${LIST}/${T_NEW}`));
    expect(api.createShipmentTransfer).toHaveBeenCalledTimes(1);
    const [command, key] = api.createShipmentTransfer.mock.calls[0];
    expect(command).toEqual({
      sourceStoreId: CAIRO,
      destinationStoreId: GIZA,
      lines: [
        { tenantProductRef: OIL, quantity: "2.5", stockingUnit: "kg", trackingIdentityId: null },
      ],
      reason: "Weekend restock",
    });
    expect(key).toMatch(KEY_SHAPE);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The sheet's entry was replaced: Back goes to the list, not to the sheet.
    await act(async () => {
      await router.navigate(-1);
    });
    expect(where()).toBe(LIST);
  });

  test("a request whose answer was lost keeps its key, also after Back and the restored draft", async () => {
    api.createShipmentTransfer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const router = mount(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "New transfer" }));
    await fillReady();
    fireEvent.click(sendButton());
    expect(
      await within(dialog()).findByRole("button", { name: "Send the same request again" }),
    ).toBeTruthy();
    await act(async () => {
      await router.navigate(-1);
    });
    // Back asks before dropping the draft; keeping it brings the same request back.
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    expect(
      within(dialog()).getByRole("button", { name: "Send the same request again" }),
    ).toBeTruthy();
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(2));
    expect(api.createShipmentTransfer.mock.calls[1][1]).toBe(
      api.createShipmentTransfer.mock.calls[0][1],
    );
    expect(api.createShipmentTransfer.mock.calls[1][0]).toEqual(
      api.createShipmentTransfer.mock.calls[0][0],
    );
  });

  test("a refusal reads by its code, never the server's words; an edit takes a new key", async () => {
    api.createShipmentTransfer.mockResolvedValueOnce(refused(409, "cross_legal_entity_transfer"));
    await mountSheet();
    await fillReady();
    fireEvent.click(sendButton());
    const refusal = await within(dialog()).findByTestId("transfer-write-refusal");
    expect(refusal.textContent).toMatch(/legal entit/i);
    expect(refusal.textContent).toContain(REQUEST_ID);
    expect(refusal.textContent).not.toContain("server words");
    fireEvent.change(within(dialog()).getByLabelText(/^Quantity/), { target: { value: "3" } });
    await waitFor(() =>
      expect(within(dialog()).queryByTestId("transfer-write-refusal")).toBeNull(),
    );
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(2));
    expect(api.createShipmentTransfer.mock.calls[1][1]).not.toBe(
      api.createShipmentTransfer.mock.calls[0][1],
    );
  });

  test("a sheet with nothing chosen is refused before any request", async () => {
    mine = [
      { id: CAIRO, name: "Cairo Festival" },
      { id: ALEX, name: "Alexandria" },
    ];
    await mountSheet();
    await within(dialog()).findByLabelText(/^Source store/);
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText("Choose the source store.")).toBeTruthy();
    expect(within(dialog()).getByText("Choose the destination store.")).toBeTruthy();
    expect(within(dialog()).getByText("Add at least one product.")).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
  });

  test("a batch product needs its batch before any request", async () => {
    await mountSheet();
    await chooseStore("Source store", CAIRO, "Cairo Festival");
    await chooseStore("Destination store", ALEX, "Alexandria");
    await addProduct("Fresh milk");
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    fireEvent.change(within(dialog()).getByLabelText(/^Quantity/), { target: { value: "1" } });
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText("Choose a batch for this product.")).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
    fireEvent.click(await within(dialog()).findByLabelText("LOT-A"));
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(1));
    expect(api.createShipmentTransfer.mock.calls[0][0].lines[0].trackingIdentityId).toBe(BATCH_A);
  });

  test("the same product twice is refused as it is added", async () => {
    await mountSheet();
    await addProduct("Olive oil");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Add Olive oil" }));
    expect(
      await within(dialog()).findByText("This product is already added. One line per product."),
    ).toBeTruthy();
    expect(within(dialog()).getAllByTestId("transfer-create-line")).toHaveLength(1);
  });

  test("with an active store, it is the one source and is chosen for the operator", async () => {
    activeStore = { id: ALEX, name: "Alexandria" };
    await mountSheet();
    const source = storeField("Source store") as HTMLSelectElement;
    await waitFor(() => expect(source.value).toBe(ALEX));
    const names = within(source)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(names).toEqual(["Choose a store", "Alexandria"]);
    const destination = storeField("Destination store");
    expect(await within(destination).findByRole("option", { name: "Cairo Festival" })).toBeTruthy();
  });

  test("a lost answer stays shown after an edit, as classic", async () => {
    api.createShipmentTransfer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await mountSheet();
    await fillReady();
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText(/No confirmation arrived/)).toBeTruthy();
    fireEvent.change(within(dialog()).getByLabelText(/^Reason for the transfer/), {
      target: { value: "restock" },
    });
    // Now another request: the warning says the first may be recorded, and where to look.
    expect(within(dialog()).getByText(/look for it in the transfers list/)).toBeTruthy();
  });

  test("the same request again needs no new stock read (the held command is resent)", async () => {
    api.createShipmentTransfer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await mountSheet();
    await fillReady();
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText(/No confirmation arrived/)).toBeTruthy();
    // The source's stock can no longer be read: the line's unit is unknown again.
    api.getOnHand.mockResolvedValue({ status: 503, error: {} });
    await act(async () => {
      await lastClient?.resetQueries({ queryKey: ["inventory"] });
    });
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(2));
    const [first, second] = api.createShipmentTransfer.mock.calls;
    expect(second[1]).toBe(first[1]);
    expect(second[0]).toEqual(first[0]);
  });

  test("a destination that is no longer offered is refused before any request", async () => {
    await mountSheet();
    await fillReady([GIZA, "Giza"]);
    listStores.mockResolvedValue({
      status: 200,
      data: STORES.map((st) => (st.id === GIZA ? { ...st, is_active: false } : st)),
    });
    await act(async () => {
      await lastClient?.refetchQueries();
    });
    await waitFor(() =>
      expect(
        within(storeField("Destination store")).queryByRole("option", { name: "Giza" }),
      ).toBeNull(),
    );
    fireEvent.click(sendButton());
    expect(await within(dialog()).findByText("Choose the destination store.")).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
  });

  test("a refusal is not shown again on a fresh sheet", async () => {
    api.createShipmentTransfer.mockResolvedValueOnce(refused(409, "cross_legal_entity_transfer"));
    mount(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "New transfer" }));
    await fillReady();
    fireEvent.click(sendButton());
    await within(dialog()).findByTestId("transfer-write-refusal");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "New transfer" }));
    await screen.findByRole("dialog");
    expect(within(dialog()).queryByTestId("transfer-write-refusal")).toBeNull();
  });

  test("a request still in doubt is named again on a fresh sheet, before a second one", async () => {
    api.createShipmentTransfer.mockResolvedValueOnce(refused(503, "internal_error"));
    mount(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "New transfer" }));
    await fillReady();
    fireEvent.click(sendButton());
    await within(dialog()).findByTestId("transfer-write-unknown");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "New transfer" }));
    await screen.findByRole("dialog");
    expect(within(dialog()).getByTestId("transfer-write-unknown").textContent).toContain(
      "look for it in the transfers list",
    );
  });

  test("a failed product search offers Try again, and says when more products exist", async () => {
    catalog.list.mockResolvedValueOnce({ status: 503, error: {} });
    await mountSheet();
    fireEvent.change(within(dialog()).getByLabelText(/^Add a product/), {
      target: { value: "oil" },
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Search" }));
    catalog.list.mockImplementationOnce(async () =>
      catalogPage([product({ productId: OIL, name: "Olive oil", trackingMode: "none" })], "next"),
    );
    fireEvent.click(await within(dialog()).findByRole("button", { name: "Try again" }));
    expect(await within(dialog()).findByRole("button", { name: "Add Olive oil" })).toBeTruthy();
    expect(within(dialog()).getByText(/Only the first products are shown/)).toBeTruthy();
  });

  test("Arabic: the sheet and its refusals read from the Arabic copy", async () => {
    setLocale("ar");
    mount(NEW);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const sheet = await screen.findByRole("dialog", { name: "تحويل جديد" });
    fireEvent.click(within(sheet).getByRole("button", { name: "حفظ مسودة التحويل" }));
    expect(await within(sheet).findByText("اختر المتجر المصدر.")).toBeTruthy();
    expect(api.createShipmentTransfer).not.toHaveBeenCalled();
  });
});

// --- W3b: lifecycle actions on the record page (RT-1756) ---------------------------------------

const RECORD = `${LIST}/${T1}`;
const inTransit = (over: Record<string, unknown> = {}) =>
  transfer({
    state: "in_transit",
    approval: { by: ME, at: "2026-11-20T09:00:00Z" },
    dispatch: { by: ME, at: "2026-11-20T10:00:00Z" },
    lines: [
      {
        ...transfer().lines[0],
        dispatchedQuantity: "10.0000",
        receivedQuantity: "4.0000",
        inTransitQuantity: "6.0000",
      },
    ],
    ...over,
  });

/** Opens the record page on `state` and the action's sheet from its button. */
/** What asking for a short-close answers: the request, recorded at once or waiting (RTV-46). */
const shortCloseRequest = (state: string) =>
  writeOff({ kind: "transfer_short_close", storeId: ALEX, state });

async function openAction(row: ReturnType<typeof transfer>, button: string) {
  api.getShipmentTransfer.mockResolvedValue(ok(row));
  const router = mount(RECORD);
  fireEvent.click(await screen.findByRole("button", { name: button }));
  const sheet = await screen.findByRole("dialog");
  return { router, sheet };
}

const submitIn = (sheet: HTMLElement, name: RegExp | string) =>
  fireEvent.click(within(sheet).getByRole("button", { name }));

/** An on-hand read with Available To Sell, as Backend-Core sends it. */
function onHand(storeId: string, productId: string, sellable: string, available: string) {
  return ok({
    storeId,
    productId,
    quantity: sellable,
    stockingUnit: "kg",
    negativeBalance: false,
    sellableQuantity: sellable,
    statusQuantities: [{ inventoryStatus: "sellable", quantity: sellable }],
    availability: {
      primaryLocationId: LOC_MAIN,
      primarySellable: sellable,
      expiredTrackedSellable: "0.0000",
      activeReserved: "0.0000",
      safetyProtection: "0.0000",
      availableToSell: available,
      inTransitInbound: "0.0000",
      inTransitOutbound: "0.0000",
      onOrder: null,
    },
  });
}

const level = (reorderLevel: string, criticalLevel: string | null) => ({
  reorderLevel,
  criticalLevel,
  updatedAt: "2026-12-01T00:00:00Z",
});

describe("RT-1806 D2: approving says what it leaves at the source store, never blocks", () => {
  const hint = (sheet: HTMLElement) =>
    within(sheet).findByRole("heading", { name: "Stock at Cairo Festival after approving" });

  test("short: asks more than is available to sell, and the approve still sends", async () => {
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "12", "6"));
    api.approveShipmentTransfer.mockResolvedValue(ok(transfer({ state: "approved" })));
    const { sheet } = await openAction(transfer(), "Approve transfer");
    await hint(sheet);
    expect(
      await within(sheet).findByText("Olive oil: 10 asked, only 6 available to sell."),
    ).toBeTruthy();
    expect(within(sheet).getByText(/You can still approve/)).toBeTruthy();
    submitIn(sheet, "Approve");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve" }),
    );
    await waitFor(() => expect(api.approveShipmentTransfer).toHaveBeenCalledTimes(1));
  });

  test("low: what is left is below the store's reorder level (the store level wins as a pair)", async () => {
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "14", "14"));
    levelsApi.consoleGetProductStockLevels.mockImplementation(async (productId: string) =>
      ok({
        productId,
        tenantLevel: level("2", "1"),
        storeLevels: [{ storeId: CAIRO, ...level("5", null) }],
      }),
    );
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(
      await within(sheet).findByText("Olive oil: leaves 4, below the reorder level (5)."),
    ).toBeTruthy();
  });

  test("critical: below the critical level when the level has one", async () => {
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "11", "11"));
    levelsApi.consoleGetProductStockLevels.mockImplementation(async (productId: string) =>
      ok({ productId, tenantLevel: level("5", "2"), storeLevels: [] }),
    );
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(
      await within(sheet).findByText("Olive oil: leaves 1, below the critical level (2)."),
    ).toBeTruthy();
  });

  test("fine: nothing falls below a level; exactly at the level is not below", async () => {
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "15", "15"));
    levelsApi.consoleGetProductStockLevels.mockImplementation(async (productId: string) =>
      ok({ productId, tenantLevel: level("5", null), storeLevels: [] }),
    );
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(
      await within(sheet).findByText("Every product stays at or above its levels."),
    ).toBeTruthy();
  });

  test("not known: a failed read is never read as zero", async () => {
    api.getOnHand.mockResolvedValue(refused(500, "internal"));
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(
      await within(sheet).findByText("Olive oil: stock at this store is not known."),
    ).toBeTruthy();
  });

  test("a store manager with another store active: levels are not checked, said as not known", async () => {
    role = "store_manager";
    activeStore = { id: ALEX, name: "Alexandria" };
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "15", "15"));
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(
      await within(sheet).findByText("Olive oil: stock at this store is not known."),
    ).toBeTruthy();
    expect(levelsApi.consoleGetProductStockLevels).not.toHaveBeenCalled();
  });

  test("an approved Transfer reads nothing for the hint", async () => {
    api.approveShipmentTransfer.mockResolvedValue(ok(transfer({ state: "approved" })));
    const { sheet } = await openAction(transfer(), "Approve transfer");
    await within(sheet).findByRole("heading", { name: "Stock at Cairo Festival after approving" });
    cleanup();
    api.getOnHand.mockClear();
    levelsApi.consoleGetProductStockLevels.mockClear();
    api.getShipmentTransfer.mockResolvedValue(ok(transfer({ state: "approved" })));
    mount(RECORD);
    await screen.findByRole("button", { name: "Dispatch transfer" });
    expect(screen.queryByText(/after approving/)).toBeNull();
    expect(levelsApi.consoleGetProductStockLevels).not.toHaveBeenCalled();
  });

  test("a store manager of the source store sees the same hint", async () => {
    role = "store_manager";
    activeStore = { id: CAIRO, name: "Cairo Festival" };
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "12", "6"));
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(
      await within(sheet).findByText("Olive oil: 10 asked, only 6 available to sell."),
    ).toBeTruthy();
    expect(api.getOnHand).toHaveBeenCalledWith(CAIRO, OIL);
  });

  test("Arabic", async () => {
    setLocale("ar");
    api.getOnHand.mockImplementation(async (s: string, p: string) => onHand(s, p, "12", "6"));
    const { sheet } = await openAction(transfer(), "اعتماد التحويل");
    expect(await within(sheet).findByText(/المطلوب 10، والمتاح للبيع 6 فقط\./)).toBeTruthy();
  });
});

describe("Transfer lifecycle actions (RT-1756)", () => {
  test("a draft offers approve and cancel; approve asks first naming stores and quantities, then sends once with a key", async () => {
    api.approveShipmentTransfer.mockResolvedValue(ok(transfer({ state: "approved" })));
    const { sheet } = await openAction(transfer(), "Approve transfer");
    expect(screen.getByRole("button", { name: "Cancel transfer" })).toBeTruthy();
    expect(where()).toBe(`${RECORD}?panel=transfer-approve`);
    submitIn(sheet, "Approve");
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("Cairo Festival");
    expect(ask.textContent).toContain("Alexandria");
    const lines = within(ask).getByTestId("transfer-confirm-lines");
    expect(await within(lines).findByText("Olive oil")).toBeTruthy();
    expect(lines.textContent).toContain("Olive oil: 10 kg");
    expect(api.approveShipmentTransfer).not.toHaveBeenCalled();
    const confirm = within(ask).getByRole("button", { name: "Approve" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.approveShipmentTransfer).toHaveBeenCalledTimes(1);
    const [id, command, key] = api.approveShipmentTransfer.mock.calls[0];
    expect(id).toBe(T1);
    expect(command.reservationExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(key).toMatch(KEY_SHAPE);
    expect(await screen.findByText("Recorded. The transfer shows its current state.")).toBeTruthy();
  });

  test("cancel needs a reason and sends it trimmed, without a second ask", async () => {
    api.cancelShipmentTransfer.mockResolvedValue(ok(transfer({ state: "cancelled" })));
    const { sheet } = await openAction(transfer(), "Cancel transfer");
    submitIn(sheet, "Confirm cancellation");
    expect(
      await within(sheet).findByText("Enter a reason for cancelling, 1 to 500 characters."),
    ).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for cancelling/), {
      target: { value: "  wrong store " },
    });
    submitIn(sheet, "Confirm cancellation");
    await waitFor(() => expect(api.cancelShipmentTransfer).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.cancelShipmentTransfer.mock.calls[0][1]).toEqual({ reason: "wrong store" });
  });

  test("dispatch asks first; a lost answer keeps its key for the same request again", async () => {
    api.dispatchShipmentTransfer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.dispatchShipmentTransfer.mockResolvedValue(ok(inTransit()));
    const { sheet } = await openAction(transfer({ state: "approved" }), "Dispatch transfer");
    submitIn(sheet, "Confirm dispatch");
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("These quantities leave the source store now:");
    fireEvent.click(within(ask).getByRole("button", { name: "Confirm dispatch" }));
    expect(await within(sheet).findByText(/No confirmation arrived/)).toBeTruthy();
    // The same request again was already confirmed: it resends without a second ask.
    submitIn(sheet, "Send the same request again");
    await waitFor(() => expect(api.dispatchShipmentTransfer).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const [first, second] = api.dispatchShipmentTransfer.mock.calls;
    expect(second[2]).toBe(first[2]);
    expect(second[1]).toEqual({ note: null });
  });

  test("receive takes a quantity per line in transit, refuses more than is in transit, and confirms what arrives", async () => {
    api.recordShipmentTransferReceipt.mockResolvedValue(ok(inTransit({ state: "received" })));
    const { sheet } = await openAction(inTransit(), "Receive goods");
    const quantity = await within(sheet).findByLabelText(/^Quantity received, line 1/);
    fireEvent.change(quantity, { target: { value: "7" } });
    submitIn(sheet, "Record receipt");
    expect(await within(sheet).findByText(/more than/i)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.change(quantity, { target: { value: "6" } });
    fireEvent.change(within(sheet).getByLabelText(/^Stock status on receipt, line 1/), {
      target: { value: "damaged" },
    });
    submitIn(sheet, "Record receipt");
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByTestId("transfer-confirm-lines").textContent).toMatch(/6.*kg.*Damaged/);
    fireEvent.click(within(ask).getByRole("button", { name: "Record receipt" }));
    await waitFor(() => expect(api.recordShipmentTransferReceipt).toHaveBeenCalledTimes(1));
    expect(api.recordShipmentTransferReceipt.mock.calls[0][1]).toEqual({
      lines: [
        { transferLineId: LINE, quantity: "6", disposition: "damaged", stockLocationId: null },
      ],
      note: null,
    });
  });

  test("an unanswered receipt replays its held command and key after a re-read moved the balance", async () => {
    api.recordShipmentTransferReceipt.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.recordShipmentTransferReceipt.mockResolvedValue(ok(inTransit({ state: "received" })));
    const { sheet } = await openAction(inTransit(), "Receive goods");
    fireEvent.change(await within(sheet).findByLabelText(/^Quantity received, line 1/), {
      target: { value: "4" },
    });
    submitIn(sheet, "Record receipt");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Record receipt",
      }),
    );
    expect(await within(sheet).findByText(/No confirmation arrived/)).toBeTruthy();
    // The server did record it: a re-read shows only 2 still in transit.
    const moved = inTransit();
    moved.lines[0] = { ...moved.lines[0], receivedQuantity: "8.0000", inTransitQuantity: "2.0000" };
    api.getShipmentTransfer.mockResolvedValue(ok(moved));
    await act(async () => {
      await lastClient?.invalidateQueries({ queryKey: ["transfers"] });
    });
    submitIn(sheet, "Send the same request again");
    await waitFor(() => expect(api.recordShipmentTransferReceipt).toHaveBeenCalledTimes(2));
    expect(within(sheet).queryByText(/more than/i)).toBeNull();
    const [first, second] = api.recordShipmentTransferReceipt.mock.calls;
    expect(second[2]).toBe(first[2]);
    expect(second[1]).toEqual(first[1]);
  });

  test("receive offers a location only when the destination has more than one active location", async () => {
    api.listStockLocations.mockResolvedValue(
      ok({
        items: [
          {
            id: LOC_MAIN,
            storeId: ALEX,
            code: "MAIN",
            name: "Main",
            kind: "primary",
            isActive: true,
          },
          {
            id: LOC_BACK,
            storeId: ALEX,
            code: "BK",
            name: "Back room",
            kind: "backroom",
            isActive: true,
          },
        ],
      }),
    );
    const { sheet } = await openAction(inTransit(), "Receive goods");
    expect(await within(sheet).findByLabelText("Location")).toBeTruthy();
    expect(api.listStockLocations).toHaveBeenCalledWith(ALEX);
  });

  test("short-close (owner) lists what is written off, needs a reason, and asks first", async () => {
    api.requestTransferShortClose.mockResolvedValue(ok(shortCloseRequest("recorded")));
    const { sheet } = await openAction(inTransit(), "Short-close");
    const remaining = await within(sheet).findByTestId("transfer-short-close-line");
    expect(remaining.textContent).toContain("Olive oil: 6 kg");
    submitIn(sheet, "Confirm short-close");
    expect(
      await within(sheet).findByText("Enter a reason for the short-close, 1 to 500 characters."),
    ).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for the short-close/), {
      target: { value: "lost on the road" },
    });
    submitIn(sheet, "Confirm short-close");
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("written off");
    fireEvent.click(within(ask).getByRole("button", { name: "Confirm short-close" }));
    await waitFor(() => expect(api.requestTransferShortClose).toHaveBeenCalledTimes(1));
    expect(api.requestTransferShortClose.mock.calls[0][1]).toEqual({ reason: "lost on the road" });
    expect(api.closeShipmentTransfer).not.toHaveBeenCalled();
    // Recorded at once: the sheet closes here, on the transfer.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(RECORD);
  });

  test("a short-close that waits opens its request, and is not called recorded", async () => {
    api.requestTransferShortClose.mockResolvedValue(ok(shortCloseRequest("pending"), 201));
    const { sheet } = await openAction(inTransit(), "Short-close");
    expect(within(sheet).getByText(/may ask for a second person/)).toBeTruthy();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for the short-close/), {
      target: { value: "lost on the road" },
    });
    submitIn(sheet, "Confirm short-close");
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("nothing changes until a second person approves");
    fireEvent.click(within(ask).getByRole("button", { name: "Confirm short-close" }));
    await waitFor(() => expect(where()).toBe(`/next/stock/writeoffs/${ALEX}/${R1}`));
  });

  test("a waiting short-close without the destination store is not blamed on the role", async () => {
    api.requestTransferShortClose.mockResolvedValue({
      status: 403,
      error: { error: { code: "short_close_needs_destination", message: "server words" } },
    });
    const { sheet } = await openAction(inTransit(), "Short-close");
    fireEvent.change(within(sheet).getByLabelText(/^Reason for the short-close/), {
      target: { value: "lost" },
    });
    submitIn(sheet, "Confirm short-close");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm short-close",
      }),
    );
    expect(await within(dialog()).findByText(/access to the destination store/)).toBeTruthy();
    expect(within(dialog()).queryByText(/Your role does not allow/)).toBeNull();
  });

  test("one already waiting is said, and the sheet stays", async () => {
    api.requestTransferShortClose.mockResolvedValue({
      status: 409,
      error: { error: { code: "short_close_already_requested", message: "server words" } },
    });
    const { sheet } = await openAction(inTransit(), "Short-close");
    fireEvent.change(within(sheet).getByLabelText(/^Reason for the short-close/), {
      target: { value: "lost" },
    });
    submitIn(sheet, "Confirm short-close");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm short-close",
      }),
    );
    expect(await within(dialog()).findByText(/is already waiting\. Find it under/)).toBeTruthy();
  });

  test("a store manager of the destination may ask for a short-close", async () => {
    role = "store_manager";
    allowed = navigatorNav("store_manager", { storeAccess: "specific" }).flatMap((g) =>
      g.entries.map((e) => e.to),
    );
    api.getShipmentTransfer.mockResolvedValue(ok(inTransit()));
    mount(RECORD);
    expect(await screen.findByRole("button", { name: "Short-close" })).toBeTruthy();
  });

  test("a store manager of the source only can receive but is not offered short-close", async () => {
    role = "store_manager";
    mine = [{ id: CAIRO, name: "Cairo Festival" }];
    allowed = navigatorNav("store_manager", { storeAccess: "specific" }).flatMap((g) =>
      g.entries.map((e) => e.to),
    );
    api.getShipmentTransfer.mockResolvedValue(ok(inTransit()));
    mount(RECORD);
    expect(await screen.findByRole("button", { name: "Receive goods" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Short-close" })).toBeNull();
  });

  test("close of a received transfer sends no reason and needs no second ask", async () => {
    api.closeShipmentTransfer.mockResolvedValue(ok(transfer({ state: "closed" })));
    const { sheet } = await openAction(transfer({ state: "received" }), "Close transfer");
    submitIn(sheet, "Confirm close");
    await waitFor(() => expect(api.closeShipmentTransfer).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.closeShipmentTransfer.mock.calls[0][1]).toEqual({ shortCloseReason: null });
  });

  test("a sheet whose transfer moved on shows the conflict and the current state, and sends nothing", async () => {
    api.getShipmentTransfer.mockResolvedValue(ok(inTransit()));
    mount(`${RECORD}?panel=transfer-dispatch`);
    const conflict = await screen.findByTestId("transfer-conflict");
    expect(conflict.textContent).toContain("In transit");
    submitIn(dialog(), "Confirm dispatch");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.dispatchShipmentTransfer).not.toHaveBeenCalled();
  });

  test("a confirm left open while the transfer moves on closes and sends nothing", async () => {
    const { sheet } = await openAction(transfer({ state: "approved" }), "Dispatch transfer");
    submitIn(sheet, "Confirm dispatch");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    api.getShipmentTransfer.mockResolvedValue(ok(inTransit()));
    await act(async () => {
      await lastClient?.invalidateQueries({ queryKey: ["transfers"] });
    });
    expect(await within(sheet).findByTestId("transfer-conflict")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.dispatchShipmentTransfer).not.toHaveBeenCalled();
  });

  test("a not-in-state refusal reads by its code and re-reads the transfer, which shows the conflict", async () => {
    api.dispatchShipmentTransfer.mockResolvedValue(refused(409, "shipment_transfer_not_in_state"));
    const { sheet } = await openAction(transfer({ state: "approved" }), "Dispatch transfer");
    api.getShipmentTransfer.mockResolvedValue(ok(inTransit()));
    submitIn(sheet, "Confirm dispatch");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm dispatch",
      }),
    );
    expect(await within(sheet).findByText(/state has changed/)).toBeTruthy();
    expect(await within(sheet).findByTestId("transfer-conflict")).toBeTruthy();
    expect(within(sheet).queryByText(/server words/)).toBeNull();
  });

  test("Arabic: the confirm reads from the Arabic copy", async () => {
    setLocale("ar");
    const { sheet } = await openAction(transfer({ state: "approved" }), "شحن التحويل");
    fireEvent.click(within(sheet).getByRole("button", { name: "تأكيد الشحن" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("تخرج هذه الكميات من المتجر المصدر الآن:");
  });
});

describe("a server failure: the result is unknown (RTV-137)", () => {
  const down = {
    status: 503,
    error: {
      error: { code: "internal_error", message: "server words", request_id: REQUEST_ID },
    },
  };
  const type = (label: RegExp, value: string) => (sheet: HTMLElement) =>
    fireEvent.change(within(sheet).getByLabelText(label), { target: { value } });

  /** Sends, answering the confirm step when the action asks first. */
  async function send(sheet: HTMLElement, submit: string, asks: boolean): Promise<void> {
    submitIn(sheet, submit);
    if (!asks) return;
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: submit }));
  }

  test.each([
    {
      name: "approve",
      call: api.approveShipmentTransfer,
      row: () => transfer(),
      open: "Approve transfer",
      submit: "Approve",
      asks: true,
      edit: type(/^Reservation window/, "7"),
    },
    {
      name: "cancel",
      call: api.cancelShipmentTransfer,
      row: () => transfer(),
      open: "Cancel transfer",
      fill: type(/^Reason for cancelling/, "wrong store"),
      submit: "Confirm cancellation",
      asks: false,
      edit: type(/^Reason for cancelling/, "closed"),
    },
    {
      name: "dispatch",
      call: api.dispatchShipmentTransfer,
      row: () => transfer({ state: "approved" }),
      open: "Dispatch transfer",
      submit: "Confirm dispatch",
      asks: true,
      edit: type(/^Dispatch note/, "two pallets"),
    },
    {
      name: "receive",
      call: api.recordShipmentTransferReceipt,
      row: () => inTransit(),
      open: "Receive goods",
      fill: type(/^Quantity received, line 1/, "2"),
      submit: "Record receipt",
      asks: true,
      edit: type(/^Quantity received, line 1/, "3"),
    },
    {
      name: "short-close",
      call: api.requestTransferShortClose,
      row: () => inTransit(),
      open: "Short-close",
      fill: type(/^Reason for the short-close/, "lost"),
      submit: "Confirm short-close",
      asks: true,
      edit: type(/^Reason for the short-close/, "stolen"),
    },
    {
      name: "close",
      call: api.closeShipmentTransfer,
      row: () => transfer({ state: "received" }),
      open: "Close transfer",
      submit: "Confirm close",
      asks: false,
    },
  ])("$name", async ({ call, row, open, fill, submit, asks, edit }) => {
    call.mockResolvedValue(down);
    const { sheet } = await openAction(row(), open);
    fill?.(sheet);
    await send(sheet, submit, asks);
    const line = await within(sheet).findByTestId("transfer-write-unknown");
    expect(line.textContent).toMatch(/unknown whether the request was recorded/);
    expect(line.textContent).toContain(REQUEST_ID);
    expect(within(sheet).queryByTestId("transfer-write-refusal")).toBeNull();
    submitIn(sheet, "Send the same request again");
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    const [first, second] = call.mock.calls;
    expect(second[2]).toBe(first[2]);
    expect(second[1]).toEqual(first[1]);
    if (!edit) return;
    await within(sheet).findByRole("button", { name: "Send the same request again" });
    edit(sheet);
    const warned = within(sheet).getByTestId("transfer-write-unknown");
    expect(warned.textContent).toMatch(/check this transfer's current state and receipts/);
    expect(warned.textContent).toContain(REQUEST_ID);
  });

  test("create", async () => {
    api.createShipmentTransfer.mockResolvedValue(down);
    await mountSheet();
    await fillReady();
    fireEvent.click(sendButton());
    const line = await within(dialog()).findByTestId("transfer-write-unknown");
    expect(line.textContent).toContain(REQUEST_ID);
    fireEvent.click(sendButton());
    await waitFor(() => expect(api.createShipmentTransfer).toHaveBeenCalledTimes(2));
    const [first, second] = api.createShipmentTransfer.mock.calls;
    expect(second[1]).toBe(first[1]);
  });

  test("receive: another receipt recorded, the one still unknown stays on the page", async () => {
    api.recordShipmentTransferReceipt
      .mockResolvedValueOnce(down)
      .mockResolvedValue({ status: 201, data: inTransit() });
    const { sheet } = await openAction(inTransit(), "Receive goods");
    type(/^Quantity received, line 1/, "2")(sheet);
    await send(sheet, "Record receipt", true);
    await within(sheet).findByTestId("transfer-write-unknown");
    type(/^Quantity received, line 1/, "3")(sheet);
    await send(sheet, "Record receipt", true);
    const line = await screen.findByTestId("transfer-still-in-doubt");
    expect(line.textContent).toMatch(/An earlier request on this transfer may already be recorded/);
    expect(line.textContent).toContain(REQUEST_ID);
  });

  test("a dispatch that was recorded after all: the conflict shows it, not «send again»", async () => {
    api.dispatchShipmentTransfer.mockImplementation(async () => {
      api.getShipmentTransfer.mockResolvedValue(ok(inTransit()));
      return down;
    });
    const { sheet } = await openAction(transfer({ state: "approved" }), "Dispatch transfer");
    await send(sheet, "Confirm dispatch", true);
    expect(await within(sheet).findByTestId("transfer-conflict")).toBeTruthy();
    // The person's own request may be why it moved on: said, with its reference.
    const line = within(sheet).getByTestId("transfer-write-unknown");
    expect(line.textContent).toMatch(/An earlier request on this transfer may already be recorded/);
    expect(line.textContent).toContain(REQUEST_ID);
    expect(within(sheet).queryByText(/Send the same request again/)).toBeNull();
  });

  test("create: a restored draft that is then edited warns, and the list is read again", async () => {
    api.createShipmentTransfer.mockResolvedValue(down);
    const router = mount(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "New transfer" }));
    await fillReady();
    const reads = api.listShipmentTransfers.mock.calls.length;
    fireEvent.click(sendButton());
    await within(dialog()).findByTestId("transfer-write-unknown");
    await waitFor(() => expect(api.listShipmentTransfers.mock.calls.length).toBeGreaterThan(reads));
    await act(async () => {
      await router.navigate(-1);
    });
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep editing" }),
    );
    await within(dialog()).findByLabelText(/^Quantity \(kg\)/);
    type(/^Quantity \(kg\)/, "3")(dialog());
    expect(within(dialog()).getByTestId("transfer-write-unknown").textContent).toMatch(
      /look for it in the transfers list/,
    );
  });
});
