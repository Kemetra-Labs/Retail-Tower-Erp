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
import { page as catalogPage, product } from "./catalog-fixtures";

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

function mount(path: string) {
  const client = createQueryClient();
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
      screen.getByRole("link", { name: "Open transfers on the current console" }),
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
    expect(await within(dialog()).findByText(/No answer came back/)).toBeTruthy();
    fireEvent.change(within(dialog()).getByLabelText(/^Reason for the transfer/), {
      target: { value: "restock" },
    });
    expect(within(dialog()).getByText(/No answer came back/)).toBeTruthy();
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
