import { setLocale } from "@/i18n/locale";
import { resetRateLimit } from "@/lib/rate-limit";
import { WRITE_OFFS_KEY } from "@/stock-core/useWriteOffs";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page as catalogPage, product } from "./catalog-fixtures";
import {
  ALEX,
  BATCH_A,
  CAIRO,
  LOC_MAIN,
  ME,
  MILK,
  MOVE,
  OIL,
  R1,
  R_NEW,
  listOf,
  requestLine,
  writeOff,
} from "./write-off-fixtures";
import { LIST, STORES, mount, where } from "./write-off-harness";

/**
 * RTV-30 "Record a write-off": the form, what it sends, a lost answer held until the server says
 * what happened, and sending an old request again.
 */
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
const clients = vi.hoisted(() => [] as import("@tanstack/react-query").QueryClient[]);
vi.mock("@/lib/query", async (orig) => {
  const real = await orig<typeof import("@/lib/query")>();
  return {
    ...real,
    createQueryClient: () => {
      const client = real.createQueryClient();
      clients.push(client);
      return client;
    },
  };
});
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map() }));

const api = vi.hoisted(() => ({
  listWriteOffRequests: vi.fn(),
  getWriteOffRequest: vi.fn(),
  createWriteOffRequest: vi.fn(),
  listWriteOffBatches: vi.fn(),
}));
vi.mock("@/lib/write-off-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/write-off-queries")>()),
  ...api,
}));
const stock = vi.hoisted(() => ({
  getOnHand: vi.fn(),
  listStockLocations: vi.fn(),
  listTrackingIdentities: vi.fn(),
}));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  ...stock,
}));
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: async () => ({ status: 200, data: STORES }),
}));
const catalog = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: (...a: unknown[]) => catalog.list(...a),
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const refused = (status: number, code: string, details?: unknown) => ({
  status,
  error: { error: { code, message: "server words", request_id: "req-1", details } },
});
const NEW = `${LIST}?panel=writeoff-new`;
const LOC_BACK = "0190f000-0000-7000-8000-0000000007d2";
const BATCH_B = "0190f000-0000-7000-8000-0000000007f2";
const balance = (inventoryStatus: string, quantity: string, stockLocationId = LOC_MAIN) => ({
  stockLocationId,
  inventoryStatus,
  quantity,
});
const storeBatch = (over: Record<string, unknown> = {}) => ({
  trackingIdentityId: BATCH_A,
  code: "LOT-A",
  expiryDate: "2027-03-01",
  positions: [balance("sellable", "4.0000")],
  ...over,
});
const batchPage = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor });
const dialog = () => screen.getByRole("dialog");
const inDialog = () => within(dialog());
const field = (label: string) => inDialog().getByLabelText(new RegExp(`^${label}`));
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const record = () => fireEvent.click(inDialog().getByRole("button", { name: /^Record$/ }));
const sent = (n = 0) => api.createWriteOffRequest.mock.calls[n] as unknown[];

async function mountForm(path = NEW) {
  const router = mount(path);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  await screen.findByRole("dialog", { name: "Record a write-off" });
  return router;
}

async function addProduct(name: string) {
  fireEvent.change(inDialog().getByRole("searchbox", { name: /Add a product/ }), {
    target: { value: name },
  });
  fireEvent.click(inDialog().getByRole("button", { name: "Search" }));
  fireEvent.click(await inDialog().findByRole("button", { name: `Add ${name}` }));
}

/** A store, a reason, a time of loss and 2 kg of olive oil. */
async function fillReady() {
  type("Store", CAIRO);
  type("Reason", "Broken bottles");
  fireEvent.click(inDialog().getByRole("button", { name: "Now" }));
  await addProduct("Olive oil");
  await inDialog().findByText("On hand · Sellable");
  type("Quantity", "2");
}

beforeEach(() => {
  setLocale("en");
  resetRateLimit();
  role = "owner";
  for (const fn of [...Object.values(api), ...Object.values(stock), catalog.list]) fn.mockReset();
  api.listWriteOffRequests.mockResolvedValue(ok(listOf([])));
  api.getWriteOffRequest.mockResolvedValue(ok(writeOff()));
  api.createWriteOffRequest.mockResolvedValue(ok(writeOff({ id: R_NEW }), 201));
  stock.getOnHand.mockImplementation(async (storeId: string, productId: string) =>
    ok({
      storeId,
      productId,
      quantity: "10.0000",
      stockingUnit: "kg",
      negativeBalance: false,
      sellableQuantity: "8.0000",
      statusQuantities: [{ inventoryStatus: "sellable", quantity: "8.0000" }],
    }),
  );
  stock.listStockLocations.mockResolvedValue(
    ok({
      items: [
        {
          id: LOC_MAIN,
          storeId: CAIRO,
          code: "MAIN",
          name: "Main",
          kind: "primary",
          isActive: true,
        },
      ],
    }),
  );
  stock.listTrackingIdentities.mockResolvedValue(
    ok({
      items: [{ id: BATCH_A, productId: MILK, kind: "batch", code: "LOT-A", expiryDate: null }],
      nextCursor: null,
    }),
  );
  api.listWriteOffBatches.mockResolvedValue(ok(batchPage([storeBatch()])));
  catalog.list.mockImplementation(async () =>
    catalogPage([
      product({ productId: OIL, name: "Olive oil", trackingMode: "none" }),
      product({ productId: MILK, name: "Fresh milk", trackingMode: "batch" }),
      product({ productId: R1, name: "Phone", trackingMode: "serial" }),
    ]),
  );
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the record form", () => {
  test("sends the line with one key and opens the new request", async () => {
    await mountForm();
    await fillReady();
    record();
    await waitFor(() => expect(where()).toBe(`${LIST}/${CAIRO}/${R_NEW}`));
    expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1);
    expect(sent()[0]).toBe(CAIRO);
    expect(sent()[1]).toMatchObject({
      lines: [
        {
          kind: "event",
          tenantProductRef: OIL,
          quantity: "2",
          stockingUnit: "kg",
          reason: "Broken bottles",
          inventoryStatus: "sellable",
        },
      ],
    });
    expect(sent()[2]).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("says what is missing and sends nothing", async () => {
    await mountForm();
    record();
    expect(await inDialog().findByText("Add at least one product.")).toBeTruthy();
    expect(inDialog().getByText("Choose a store.")).toBeTruthy();
    expect(api.createWriteOffRequest).not.toHaveBeenCalled();
  });

  test("the time of loss has no default", async () => {
    await mountForm();
    expect((field("Time of loss") as HTMLInputElement).value).toBe("");
    type("Store", CAIRO);
    type("Reason", "Broken");
    await addProduct("Olive oil");
    await inDialog().findByText("On hand · Sellable");
    type("Quantity", "1");
    record();
    expect(await inDialog().findByText("Enter when the goods were lost.")).toBeTruthy();
    expect(api.createWriteOffRequest).not.toHaveBeenCalled();
  });

  test("more than on hand is warned, not stopped; a serial product is refused", async () => {
    await mountForm();
    await fillReady();
    type("Quantity", "9");
    expect(inDialog().getByText("This is more than what is on hand.")).toBeTruthy();
    await addProduct("Phone");
    expect(inDialog().getByText(/serial number cannot be written off/)).toBeTruthy();
  });

  test("a refusal of a line is said on the line, and counting is offered", async () => {
    api.createWriteOffRequest.mockResolvedValue(
      refused(409, "counted_shortage_needs_count_session", { lineNo: 1 }),
    );
    await mountForm();
    await fillReady();
    record();
    expect(await inDialog().findByText(/with a stock count instead/)).toBeTruthy();
    expect(inDialog().getByRole("link", { name: "Open counts" })).toBeTruthy();
    expect(where()).toContain("panel=writeoff-new");
  });

  test("a lost answer freezes the request; sending again reuses the key and body", async () => {
    api.createWriteOffRequest.mockRejectedValueOnce(new Error("offline"));
    await mountForm();
    await fillReady();
    record();
    expect(await screen.findByText(/It cannot be changed/)).toBeTruthy();
    expect(inDialog().queryByLabelText(/^Reason/)).toBeNull();
    fireEvent.click(inDialog().getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(where()).toBe(`${LIST}/${CAIRO}/${R_NEW}`));
    expect(sent(1)[2]).toBe(sent(0)[2]);
    expect(sent(1)[1]).toEqual(sent(0)[1]);
  });

  test("closed while unknown: the list says so; discarding it asks first", async () => {
    api.createWriteOffRequest.mockRejectedValue(new Error("offline"));
    await mountForm();
    await fillReady();
    record();
    await screen.findByText(/It cannot be changed/);
    fireEvent.click(inDialog().getByRole("button", { name: "Check the list" }));
    expect(await screen.findByText(/we do not know if it was saved/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard it" }));
    const confirm = screen.getByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Discard it" }));
    await waitFor(() => expect(screen.queryByText(/we do not know if it was saved/)).toBeNull());
  });

  test("record again copies the old lines and replaces nothing", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(writeOff({ state: "rejected", createdBy: ME, lines: [requestLine()] })),
    );
    await mountForm(`${NEW}&copy=${CAIRO}:${R1}`);
    await inDialog().findByText("On hand · Sellable");
    expect((field("Quantity") as HTMLInputElement).value).toBe("2.5");
    record();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(sent()[1]).not.toHaveProperty("replacesRequestId");
    expect(sent()[1]).toMatchObject({
      lines: [{ occurredAt: "2026-12-20T09:00:00Z", reason: "Broken bottles" }],
    });
  });

  test("sending an expired one again names it", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(writeOff({ state: "expired", createdBy: ME, lines: [requestLine()] })),
    );
    await mountForm(`${NEW}&replaces=${CAIRO}:${R1}`);
    await inDialog().findByText("On hand · Sellable");
    record();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(sent()[1]).toMatchObject({ replacesRequestId: R1 });
  });
});

describe("an answer that is missing or comes late", () => {
  const frozen = () => screen.findByText(/It cannot be changed/);
  const resend = () => fireEvent.click(inDialog().getByRole("button", { name: "Send again" }));
  const leaving = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  async function lose(then?: unknown) {
    api.createWriteOffRequest.mockRejectedValueOnce(new Error("offline"));
    if (then) api.createWriteOffRequest.mockResolvedValueOnce(then);
    await mountForm();
    await fillReady();
    record();
    await frozen();
  }

  test("leaving the page asks first while the frozen form is open, until it is answered", async () => {
    await lose();
    expect(leaving()).toBe(true);
    resend();
    await waitFor(() => expect(where()).toBe(`${LIST}/${CAIRO}/${R_NEW}`));
    expect(leaving()).toBe(false);
  });

  test("a refused resend opens the form as it was sent and says why", async () => {
    await lose(refused(409, "tracking_identity_held", { lineNo: 1 }));
    resend();
    expect(await screen.findByText(/This batch is on hold/)).toBeTruthy();
    expect((field("Quantity") as HTMLInputElement).value).toBe("2");
    expect((field("Reason") as HTMLInputElement).value).toBe("Broken bottles");
    expect(leaving()).toBe(false);
  });

  test("a 404 on a resend says nothing about the first try: still frozen", async () => {
    await lose(refused(404, "not_found"));
    resend();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(2));
    expect(await frozen()).toBeTruthy();
    expect(leaving()).toBe(true);
    fireEvent.click(inDialog().getByRole("button", { name: "Check the list" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard it" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Discard it" }),
    );
    await waitFor(() => expect(leaving()).toBe(false));
  });

  test("closed and opened again, it is still the same request", async () => {
    await lose();
    fireEvent.click(inDialog().getByRole("button", { name: "Check the list" }));
    expect(await screen.findByText(/A write-off for Cairo Festival was sent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await frozen();
    resend();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(2));
    expect(sent(1)[2]).toBe(sent(0)[2]);
  });

  test("a 425 is held off and keeps the request", async () => {
    api.createWriteOffRequest.mockResolvedValueOnce(refused(425, "idempotency_in_flight"));
    await mountForm();
    await fillReady();
    record();
    expect(await screen.findByText(/It cannot be changed/, {}, { timeout: 5000 })).toBeTruthy();
  });

  test("a double click records once", async () => {
    await mountForm();
    await fillReady();
    record();
    record();
    await waitFor(() => expect(where()).toBe(`${LIST}/${CAIRO}/${R_NEW}`));
    expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1);
  });
});

describe("what the form says about stock and places", () => {
  test("a failed on-hand read is said as such, not as a product without a unit", async () => {
    stock.getOnHand.mockResolvedValue(refused(503, "unavailable"));
    await mountForm();
    type("Store", CAIRO);
    type("Reason", "Broken");
    fireEvent.click(inDialog().getByRole("button", { name: "Now" }));
    await addProduct("Olive oil");
    await inDialog().findByText("On hand could not be read.");
    type("Quantity", "1");
    record();
    expect(inDialog().queryByText(/never had stock at this store/)).toBeNull();
    expect(api.createWriteOffRequest).not.toHaveBeenCalled();
  });

  test("a copied location that is no longer used is shown, to be changed", async () => {
    const gone = "0190f000-0000-7000-8000-0000000007d9";
    api.getWriteOffRequest.mockResolvedValue(
      ok(
        writeOff({
          state: "rejected",
          createdBy: ME,
          lines: [requestLine({ stockLocationId: gone })],
        }),
      ),
    );
    await mountForm(`${NEW}&copy=${CAIRO}:${R1}`);
    expect(await inDialog().findByRole("option", { name: /no longer used/ })).toBeTruthy();
  });

  test("a copied primary location is sent as none chosen", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(writeOff({ state: "rejected", createdBy: ME, lines: [requestLine()] })),
    );
    stock.listStockLocations.mockResolvedValue(
      ok({
        items: [
          {
            id: LOC_MAIN,
            storeId: CAIRO,
            code: "MAIN",
            name: "Main",
            kind: "primary",
            isActive: true,
          },
          {
            id: MILK,
            storeId: CAIRO,
            code: "BACK",
            name: "Back room",
            kind: "secondary",
            isActive: true,
          },
        ],
      }),
    );
    await mountForm(`${NEW}&copy=${CAIRO}:${R1}`);
    await inDialog().findByLabelText(/^Location/);
    await inDialog().findByText("On hand · Sellable");
    record();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1));
    const lines = (sent()[1] as { lines: Record<string, unknown>[] }).lines;
    expect(lines[0]).not.toHaveProperty("stockLocationId");
  });
});

describe("what an old request leaves behind", () => {
  test("a closed pasted copy link does not fill the next blank form", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(writeOff({ state: "rejected", createdBy: ME, lines: [requestLine()] })),
    );
    await mountForm(`${NEW}&copy=${CAIRO}:${R1}`);
    await inDialog().findByText("On hand · Sellable");
    fireEvent.click(inDialog().getByRole("button", { name: "Cancel" }));
    const discard = screen.queryByRole("alertdialog");
    if (discard) fireEvent.click(within(discard).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Record a write-off" }));
    await screen.findByRole("dialog", { name: "Record a write-off" });
    expect(inDialog().getByText("No products yet.")).toBeTruthy();
    expect(where()).not.toContain("copy=");
  });

  test("a copied batch that is no longer found is shown as chosen, not hidden", async () => {
    role = "store_manager";
    api.getWriteOffRequest.mockResolvedValue(
      ok(
        writeOff({
          state: "rejected",
          createdBy: ME,
          lines: [
            requestLine({
              tenantProductRef: MILK,
              productName: "Fresh milk",
              trackingIdentityId: MOVE,
              trackingCode: "LOT-OLD",
            }),
          ],
        }),
      ),
    );
    await mountForm(`${NEW}&copy=${CAIRO}:${R1}`);
    const kept = await inDialog().findByRole("radio", { name: /not in this list/ });
    expect((kept as HTMLInputElement).checked).toBe(true);
    expect((inDialog().getByRole("radio", { name: /LOT-A/ }) as HTMLInputElement).checked).toBe(
      false,
    );
  });

  test("a lost request is not resent after the server has stopped replaying its key", async () => {
    api.createWriteOffRequest.mockRejectedValueOnce(new Error("offline"));
    await mountForm();
    await fillReady();
    record();
    await screen.findByText(/It cannot be changed/);
    const later = Date.now() + 71 * 3_600_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    fireEvent.click(inDialog().getByRole("button", { name: "Send again" }));
    expect(await inDialog().findByText(/too long ago to send again/)).toBeTruthy();
    expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1);
    clock.mockRestore();
  });
});

/** RTV-71: a store manager names any batch their store has a record of. */
describe("a store manager's batch list", () => {
  beforeEach(() => {
    role = "store_manager";
  });

  async function withMilk() {
    await mountForm();
    type("Store", CAIRO);
    type("Reason", "Broken");
    fireEvent.click(inDialog().getByRole("button", { name: "Now" }));
    await addProduct("Fresh milk");
    await inDialog().findByText("On hand · Sellable");
  }
  const radio = (code: string) => inDialog().getByRole("radio", { name: new RegExp(code) });
  const NONE_HERE = "None recorded in this status and location";
  const MORE = "This is more than this batch has in this status and location.";

  test("lists the store's batches with expiry and balance, and sends the chosen one", async () => {
    api.listWriteOffBatches.mockResolvedValue(
      ok(
        batchPage([
          storeBatch(),
          storeBatch({
            trackingIdentityId: BATCH_B,
            code: "LOT-D",
            positions: [balance("damaged", "-1.0000")],
          }),
        ]),
      ),
    );
    await withMilk();
    fireEvent.click(await inDialog().findByRole("radio", { name: /LOT-A/ }));
    expect(api.listWriteOffBatches).toHaveBeenCalledWith(CAIRO, MILK, undefined);
    expect(radio("LOT-A").closest("label")?.textContent).toMatch(/2027-03-01.*Sellable 4/);
    expect(inDialog().getByText(/can be incomplete/)).toBeTruthy();
    expect(stock.listTrackingIdentities).not.toHaveBeenCalled();
    // The form's "no location chosen" is the primary location: only the other batch has nothing there.
    await waitFor(() => expect(inDialog().getAllByText(NONE_HERE)).toHaveLength(1));
    expect(radio("LOT-D").closest("label")?.textContent).toMatch(/Damaged -1/);
    type("Quantity", "1");
    record();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(sent()[1]).toMatchObject({ lines: [{ trackingIdentityId: BATCH_A }] });
  });

  test("marks a batch with nothing in the chosen status, and offers where it is", async () => {
    api.listWriteOffBatches.mockResolvedValue(
      ok(batchPage([storeBatch({ positions: [balance("damaged", "2.0000")] })])),
    );
    await withMilk();
    expect(await inDialog().findByText(NONE_HERE)).toBeTruthy();
    fireEvent.click(radio("LOT-A"));
    type("Quantity", "1");
    // Nothing here at all is said once, not also as "more than".
    expect(inDialog().queryByText(MORE)).toBeNull();
    fireEvent.click(inDialog().getByRole("button", { name: /^Use Damaged.*LOT-A/ }));
    expect((field("Stock status") as HTMLSelectElement).value).toBe("damaged");
    expect(inDialog().queryByText(NONE_HERE)).toBeNull();
    expect(inDialog().queryByText(MORE)).toBeNull();
    expect(inDialog().queryByRole("button", { name: /^Use / })).toBeNull();
    expect(document.activeElement).toBe(radio("LOT-A"));
    type("Quantity", "3");
    expect(inDialog().getByText(MORE)).toBeTruthy();
  });

  test("offers no single place for a batch held in two, and names another location", async () => {
    stock.listStockLocations.mockResolvedValue(
      ok({
        items: [
          {
            id: LOC_MAIN,
            storeId: CAIRO,
            code: "MAIN",
            name: "Main",
            kind: "primary",
            isActive: true,
          },
          {
            id: LOC_BACK,
            storeId: CAIRO,
            code: "BACK",
            name: "Back room",
            kind: "other",
            isActive: true,
          },
        ],
      }),
    );
    api.listWriteOffBatches.mockResolvedValue(
      ok(
        batchPage([
          storeBatch({
            positions: [balance("sellable", "1.0000", LOC_BACK), balance("expired", "2.0000")],
          }),
        ]),
      ),
    );
    await withMilk();
    fireEvent.click(await inDialog().findByRole("radio", { name: /LOT-A/ }));
    await waitFor(() => expect(radio("LOT-A").closest("label")?.textContent).toMatch(/Back room/));
    expect(inDialog().queryByRole("button", { name: /^Use / })).toBeNull();
  });

  test("reads further pages without repeating a batch", async () => {
    api.listWriteOffBatches.mockImplementation(async (_s: string, _p: string, cursor?: string) =>
      ok(
        cursor
          ? batchPage([storeBatch(), storeBatch({ trackingIdentityId: BATCH_B, code: "LOT-B" })])
          : batchPage([storeBatch()], "next-1"),
      ),
    );
    await withMilk();
    fireEvent.click(await inDialog().findByRole("button", { name: "Load more" }));
    await inDialog().findByRole("radio", { name: /LOT-B/ });
    expect(inDialog().getAllByRole("radio", { name: /LOT-A/ })).toHaveLength(1);
    expect(api.listWriteOffBatches).toHaveBeenLastCalledWith(CAIRO, MILK, "next-1");
    expect(inDialog().queryByRole("button", { name: "Load more" })).toBeNull();
  });

  test("says when the store has no batch, and offers a retry after a failed read", async () => {
    api.listWriteOffBatches.mockResolvedValueOnce(refused(500, "internal_error"));
    api.listWriteOffBatches.mockResolvedValue(ok(batchPage([])));
    await withMilk();
    fireEvent.click(await inDialog().findByRole("button", { name: "Read again" }));
    expect(
      await inDialog().findByText("No batch of this product has a record at this store."),
    ).toBeTruthy();
    expect(inDialog().getByText(/ask an owner or admin/)).toBeTruthy();
  });

  test("does not say a copied batch is missing while more pages remain", async () => {
    api.listWriteOffBatches.mockResolvedValue(ok(batchPage([storeBatch()], "next-1")));
    api.getWriteOffRequest.mockResolvedValue(
      ok(
        writeOff({
          state: "rejected",
          createdBy: ME,
          lines: [
            requestLine({
              tenantProductRef: MILK,
              productName: "Fresh milk",
              trackingIdentityId: MOVE,
              trackingCode: "LOT-OLD",
            }),
          ],
        }),
      ),
    );
    await mountForm(`${NEW}&copy=${CAIRO}:${R1}`);
    const kept = await inDialog().findByRole("radio", {
      name: "The batch chosen before",
    });
    expect((kept as HTMLInputElement).checked).toBe(true);
  });

  const places = (isActive: boolean) =>
    ok({
      items: [
        {
          id: LOC_MAIN,
          storeId: CAIRO,
          code: "MAIN",
          name: "Main",
          kind: "primary",
          isActive: true,
        },
        { id: LOC_BACK, storeId: CAIRO, code: "BACK", name: "Back room", kind: "other", isActive },
      ],
    });
  const inTheBack = () =>
    api.listWriteOffBatches.mockResolvedValue(
      ok(batchPage([storeBatch({ positions: [balance("sellable", "4.0000", LOC_BACK)] })])),
    );

  test("offers the other location a batch is in, and sends it", async () => {
    stock.listStockLocations.mockResolvedValue(places(true));
    inTheBack();
    await withMilk();
    fireEvent.click(await inDialog().findByRole("radio", { name: /LOT-A/ }));
    fireEvent.click(await inDialog().findByRole("button", { name: /^Use Sellable.*Back room/ }));
    type("Quantity", "1");
    record();
    await waitFor(() => expect(api.createWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(sent()[1]).toMatchObject({
      lines: [{ trackingIdentityId: BATCH_A, stockLocationId: LOC_BACK }],
    });
  });

  test("names an inactive location a batch is in, and does not offer it", async () => {
    stock.listStockLocations.mockResolvedValue(places(false));
    inTheBack();
    await withMilk();
    fireEvent.click(await inDialog().findByRole("radio", { name: /LOT-A/ }));
    await waitFor(() => expect(radio("LOT-A").closest("label")?.textContent).toMatch(/Back room/));
    expect(inDialog().queryByRole("button", { name: /^Use / })).toBeNull();
  });

  test("marks nothing while the store's locations are unknown", async () => {
    stock.listStockLocations.mockResolvedValue(refused(500, "internal_error"));
    api.listWriteOffBatches.mockResolvedValue(
      ok(batchPage([storeBatch({ positions: [balance("damaged", "2.0000")] })])),
    );
    await withMilk();
    fireEvent.click(await inDialog().findByRole("radio", { name: /LOT-A/ }));
    type("Quantity", "9");
    expect(inDialog().queryByText(NONE_HERE)).toBeNull();
    expect(inDialog().queryByText(MORE)).toBeNull();
    expect(inDialog().queryByRole("button", { name: /^Use / })).toBeNull();
  });

  test("retries a failed next page, keeping the rows", async () => {
    let fail = true;
    api.listWriteOffBatches.mockImplementation(async (_s: string, _p: string, cursor?: string) => {
      if (!cursor) return ok(batchPage([storeBatch()], "next-1"));
      if (fail) return refused(500, "internal_error");
      return ok(batchPage([storeBatch({ trackingIdentityId: BATCH_B, code: "LOT-B" })]));
    });
    await withMilk();
    fireEvent.click(await inDialog().findByRole("button", { name: "Load more" }));
    expect(await inDialog().findByText("The batches could not be read.")).toBeTruthy();
    expect(radio("LOT-A")).toBeTruthy();
    fail = false;
    fireEvent.click(inDialog().getByRole("button", { name: "Read again" }));
    expect(await inDialog().findByRole("radio", { name: /LOT-B/ })).toBeTruthy();
  });

  test("reads a complete list again after a failed re-read", async () => {
    await withMilk();
    await inDialog().findByRole("radio", { name: /LOT-A/ });
    api.listWriteOffBatches.mockResolvedValue(refused(500, "internal_error"));
    const client = clients.at(-1);
    await act(async () => {
      await client?.invalidateQueries({ queryKey: [WRITE_OFFS_KEY, "batches"] });
    });
    expect(await inDialog().findByText("The batches could not be read.")).toBeTruthy();
    api.listWriteOffBatches.mockClear();
    fireEvent.click(inDialog().getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(api.listWriteOffBatches).toHaveBeenCalledTimes(1));
  });

  test("changing the store clears the chosen batch and reads the other store", async () => {
    await withMilk();
    fireEvent.click(await inDialog().findByRole("radio", { name: /LOT-A/ }));
    type("Store", ALEX);
    await waitFor(() =>
      expect(api.listWriteOffBatches).toHaveBeenLastCalledWith(ALEX, MILK, undefined),
    );
    const again = await inDialog().findByRole("radio", { name: /LOT-A/ });
    expect((again as HTMLInputElement).checked).toBe(false);
  });

  test("speaks Arabic", async () => {
    await withMilk();
    await inDialog().findByRole("radio", { name: /LOT-A/ });
    await act(async () => setLocale("ar"));
    expect(screen.getByRole("dialog").textContent).toContain("أرقام التشغيلات");
    expect(screen.getByRole("dialog").textContent).toContain("تنتهي في");
  });
});
