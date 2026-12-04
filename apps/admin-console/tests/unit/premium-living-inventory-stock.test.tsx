import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { availability, negativeAvailability } from "./availability-fixtures";

/**
 * RT-1708 phase 3 (Premium Living, Inventory; DESIGN.md §13.5, §13.7, §14.9): the inventory stores
 * list, one store's ledger, one product's on-hand and the shipment transfers list opt into the scoped
 * layer (`pl-scope pl-ops`) without changing a read, a gate, a label or a state. Pinned here, per
 * role (owner, tenant_admin, store_manager; store_staff has no Console read access): every state of
 * the page (no access, scope prompt, loading, error, not available, empty, loaded) renders on the
 * scoped surface, a refused role makes no data request, the physical, sellable and available-to-sell
 * quantities stay three labelled figures, unknown is never drawn as zero, and a negative balance is
 * shown negative. Each test awaits the state's own text before it judges the scope, because a loading
 * surface carries the class too.
 */
const api = {
  listStoreMovements: vi.fn(),
  listStockLocations: vi.fn(),
  getOnHand: vi.fn(),
  listTrackingIdentities: vi.fn(),
  listShipmentTransfers: vi.fn(),
  getShipmentTransfersSetting: vi.fn(),
};
vi.mock("@/lib/inventory-queries", () => ({
  listStoreMovements: (...a: unknown[]) => api.listStoreMovements(...a),
  listStockLocations: (...a: unknown[]) => api.listStockLocations(...a),
  getOnHand: (...a: unknown[]) => api.getOnHand(...a),
  listTrackingIdentities: (...a: unknown[]) => api.listTrackingIdentities(...a),
  listShipmentTransfers: (...a: unknown[]) => api.listShipmentTransfers(...a),
  getShipmentTransfersSetting: (...a: unknown[]) => api.getShipmentTransfersSetting(...a),
}));
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { InventoryProduct } from "@/inventory/InventoryProduct";
import { InventoryStore } from "@/inventory/InventoryStore";
import { InventoryStores } from "@/inventory/InventoryStores";
import { InventoryTransfers } from "@/inventory/transfers/InventoryTransfers";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";

const STORE = "0190f000-0000-7000-8000-0000000007a1";
const PRODUCT = "0190f000-0000-7000-8000-0000000007c1";
const LOCATION = "0190f000-0000-7000-8000-0000000007d1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

function ctx(role: string | null = "owner", tenant = true) {
  return {
    context: {
      user: { id: "u1", display_name: "Amal Saleh" },
      active_tenant: tenant ? { id: "t1", name: "Northstar Retail" } : null,
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role }],
    },
    switchTenant: () => {},
    switchStore: () => {},
    clearStore: () => {},
  };
}

const ok = <T,>(data: T) => ({ status: 200, data });
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });
const failure = (status: number) => ({
  status,
  error: { error: { code: "x", message: "x", request_id: REQUEST_ID } },
});

const locations = {
  items: [
    {
      id: LOCATION,
      storeId: STORE,
      code: "MAIN",
      name: "Main floor",
      kind: "primary",
      isActive: true,
    },
  ],
};
const onHand = {
  storeId: STORE,
  productId: PRODUCT,
  quantity: "11.0000",
  stockingUnit: "kg",
  negativeBalance: false,
  sellableQuantity: "10.0000",
  statusQuantities: [
    { inventoryStatus: "sellable", quantity: "10.0000" },
    { inventoryStatus: "damaged", quantity: "1.0000" },
  ],
  availability: availability(),
};
const movement = {
  id: "0190f000-0000-7000-8000-000000000f01",
  storeId: STORE,
  movementType: "outbound",
  quantity: "-2.5000",
  stockingUnit: "kg",
  tenantProductRef: PRODUCT,
  reason: null,
  occurredAt: "2026-10-18T09:00:00Z",
  receivedAt: "2026-10-18T09:00:01Z",
  createdBy: "0190f000-0000-7000-8000-000000000a01",
  origin: "retail",
  integrationState: "pending",
  erpConfirmedAt: null,
  stockLocationId: LOCATION,
  inventoryStatus: "sellable",
  positionInterpreted: false,
  trackingIdentityId: null,
};
const stores = [
  { id: STORE, code: "CAI", name: "Cairo Festival", timezone: "Africa/Cairo", is_active: true },
];

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/inventory" element={<InventoryStores />} />
          <Route path="/inventory/transfers" element={<InventoryTransfers />} />
          <Route path="/inventory/stores/:storeId" element={<InventoryStore />} />
          <Route
            path="/inventory/stores/:storeId/products/:productId"
            element={<InventoryProduct />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
/** Every page state renders on the pair; a surface carries it, and so does a wrapped no-access view. */
const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");

const READERS = ["owner", "tenant_admin", "store_manager"];
const PRODUCT_URL = `/inventory/stores/${STORE}/products/${PRODUCT}`;

beforeEach(() => {
  for (const fn of [...Object.values(api), listStores, activeContext]) fn.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  listStores.mockResolvedValue({ status: 200, data: stores });
  api.listStockLocations.mockResolvedValue(ok(locations));
  api.listStoreMovements.mockResolvedValue(page([movement]));
  api.getOnHand.mockResolvedValue(ok(onHand));
  api.listTrackingIdentities.mockResolvedValue(page([]));
  api.listShipmentTransfers.mockResolvedValue(page([]));
  api.getShipmentTransfersSetting.mockResolvedValue(
    ok({
      enabled: true,
      changedAt: "2026-11-20T08:00:00Z",
      changedBy: null,
      delayedTransferThresholdDays: 3,
      readinessMet: true,
      unmetReadiness: [],
    }),
  );
});
afterEach(cleanup);

const noRequests = () => {
  for (const fn of [...Object.values(api), listStores]) expect(fn).not.toHaveBeenCalled();
};

describe("RT-1708 Inventory: access and scope states are on the scoped layer", () => {
  test.each(["/inventory", "/inventory/transfers", `/inventory/stores/${STORE}`, PRODUCT_URL])(
    "store_staff has no Console read access at %s: the no-access view is on the pair, nothing is requested",
    async (url) => {
      activeContext.mockReturnValue(ctx("store_staff"));
      const c = renderAt(url);
      // The no-access heading, not a loading surface, is what is judged.
      expect(await screen.findByRole("heading", { level: 1 })).toBeDefined();
      expect(scoped(c)).not.toBeNull();
      expect(c.querySelector("table")).toBeNull();
      noRequests();
    },
  );

  test.each(["/inventory", "/inventory/transfers", `/inventory/stores/${STORE}`, PRODUCT_URL])(
    "no active tenant at %s: the scope prompt is on the scoped surface and nothing is requested",
    async (url) => {
      activeContext.mockReturnValue(ctx("owner", false));
      const c = renderAt(url);
      expect(await screen.findByText(/Choose a tenant/)).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      noRequests();
    },
  );

  test("a malformed store or product id is never sent and reads as not available, on the scoped surface", async () => {
    const a = renderAt("/inventory/stores/not-a-uuid");
    expect(await screen.findByText("This store is not available.")).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    const b = renderAt(`/inventory/stores/${STORE}/products/abc`);
    expect(await screen.findByText("This product is not available at this store.")).toBeDefined();
    expect(scopedSurface(b)).not.toBeNull();
    expect(api.getOnHand).not.toHaveBeenCalled();
    expect(api.listStoreMovements).not.toHaveBeenCalled();
  });
});

describe("RT-1708 Inventory stores, one store and the transfers list, per role", () => {
  test.each(READERS)("%s: the stores list renders on the scoped surface", async (role) => {
    activeContext.mockReturnValue(ctx(role));
    const c = renderAt("/inventory");
    expect(await screen.findByRole("link", { name: "Cairo Festival" })).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(c.querySelector(".list-band")).not.toBeNull();
  });

  test.each(READERS)(
    "%s: the ledger renders on the scoped surface with exact quantities",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt(`/inventory/stores/${STORE}`);
      const qty = await screen.findByTestId("movement-quantity");
      expect(qty.textContent).toBe("-2.5000 kg");
      expect(scopedSurface(c)).not.toBeNull();
    },
  );

  test.each(READERS)("%s: the transfers list renders on the scoped surface", async (role) => {
    activeContext.mockReturnValue(ctx(role));
    const c = renderAt("/inventory/transfers");
    // The empty list's own message, not the loading skeleton, is what is judged.
    expect(await screen.findByText("There are no stock transfers yet.")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("the ERPNext book note is system-audience only (D10): owner sees it, store_manager does not", async () => {
    const owner = renderAt(`/inventory/stores/${STORE}`);
    await screen.findByTestId("movement-quantity");
    const erpNote = /ERPNext/;
    expect(
      within(owner.querySelector(".inventory__strip") as HTMLElement).queryByText(erpNote),
    ).not.toBeNull();
    cleanup();
    activeContext.mockReturnValue(ctx("store_manager"));
    const manager = renderAt(`/inventory/stores/${STORE}`);
    await screen.findByTestId("movement-quantity");
    expect(
      within(manager.querySelector(".inventory__strip") as HTMLElement).queryByText(erpNote),
    ).toBeNull();
    expect(scopedSurface(manager)).not.toBeNull();
  });

  test("loading: the surface already carries the pair", () => {
    api.listStoreMovements.mockImplementation(() => new Promise(() => {}));
    api.listStockLocations.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt(`/inventory/stores/${STORE}`))).not.toBeNull();
  });

  test("a failed stores read is a stated error, an empty list an empty state, both scoped", async () => {
    listStores.mockResolvedValue({ status: 500, error: {} });
    const a = renderAt("/inventory");
    expect(await screen.findByText("Stores could not be loaded.")).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    listStores.mockResolvedValue({ status: 200, data: [] });
    const b = renderAt("/inventory");
    expect(await screen.findByText("No stores are available to you in this tenant.")).toBeDefined();
    expect(scopedSurface(b)).not.toBeNull();
  });

  test("an empty ledger is an empty state, not zero stock; a 404 reads as not available", async () => {
    api.listStoreMovements.mockResolvedValue(page([]));
    const a = renderAt(`/inventory/stores/${STORE}`);
    expect(await screen.findByText("No stock movements at this store yet.")).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    api.listStoreMovements.mockResolvedValue(failure(404));
    api.listStockLocations.mockResolvedValue(failure(404));
    const b = renderAt(`/inventory/stores/${STORE}`);
    expect((await screen.findAllByText("This store is not available.")).length).toBeGreaterThan(0);
    expect(scopedSurface(b)).not.toBeNull();
  });

  test("a failed ledger read is a stated error with its read kept apart from the locations", async () => {
    api.listStoreMovements.mockResolvedValue(failure(500));
    const c = renderAt(`/inventory/stores/${STORE}`);
    expect(await screen.findByText(new RegExp(REQUEST_ID))).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(screen.queryByText("No stock movements at this store yet.")).toBeNull();
  });

  test("a failed transfers read is not an empty list", async () => {
    api.listShipmentTransfers.mockResolvedValue(failure(500));
    const c = renderAt("/inventory/transfers");
    expect(await screen.findByText(/Could not load the transfers/)).toBeDefined();
    expect(screen.queryByText("There are no stock transfers yet.")).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });
});

describe("RT-1708 Inventory product: physical, sellable and available to sell stay distinct", () => {
  test.each(READERS)("%s: three labelled figures on the scoped surface", async (role) => {
    activeContext.mockReturnValue(ctx(role));
    const c = renderAt(PRODUCT_URL);
    const panel = await screen.findByRole("region", { name: "Stock quantities" });
    await screen.findByTestId("availability-ats");
    expect(scopedSurface(c)).not.toBeNull();
    expect(screen.getByTestId("availability-physical").textContent).toBe("11.0000 kg");
    expect(screen.getByTestId("availability-sellable").textContent).toBe("10.0000 kg");
    expect(screen.getByTestId("availability-ats").textContent).toBe("5.0000 kg");
    for (const label of ["Physical on-hand", "Sellable, all locations", "Available to sell"]) {
      expect(within(panel).getByText(label, { selector: "dt" })).toBeDefined();
    }
    // Never one generic "Stock" figure.
    expect(within(panel).queryByText("Stock", { selector: "dt" })).toBeNull();
  });

  test("a negative balance is shown negative, with its warning, never raised to zero", async () => {
    api.getOnHand.mockResolvedValue(
      ok({
        ...onHand,
        quantity: "-1.2500",
        negativeBalance: true,
        sellableQuantity: "-1.2500",
        availability: negativeAvailability(),
      }),
    );
    const c = renderAt(PRODUCT_URL);
    expect(await screen.findByTestId("on-hand-quantity")).toBeDefined();
    await screen.findByText(/On-hand is below zero/);
    expect(screen.getByTestId("on-hand-quantity").textContent).toBe("-1.2500 kg");
    expect(screen.getByTestId("availability-ats").textContent).toBe("-1.2500 kg");
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("unknown is not zero: a failed on-hand read draws Unknown and no number", async () => {
    api.getOnHand.mockResolvedValue(failure(500));
    const c = renderAt(PRODUCT_URL);
    expect(
      await screen.findByText("On-hand could not be loaded. The balance is unknown."),
    ).toBeDefined();
    const panel = screen.getByRole("region", { name: "Stock quantities" });
    expect(screen.getByTestId("on-hand-quantity").textContent).toContain("Unknown");
    expect(panel.textContent).not.toMatch(/\d\.\d{4}/);
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("partial: an answer without availability keeps the figures it sent and draws Unknown for the rest", async () => {
    api.getOnHand.mockResolvedValue(ok({ ...onHand, availability: undefined }));
    const c = renderAt(PRODUCT_URL);
    await screen.findByRole("region", { name: "Stock quantities" });
    expect((await screen.findByTestId("availability-ats")).textContent).toMatch(/Unknown/);
    expect(screen.getByTestId("availability-physical").textContent).toBe("11.0000 kg");
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("tracking identities are read for owner and tenant_admin only, never for store_manager", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    renderAt(PRODUCT_URL);
    await screen.findByTestId("on-hand-quantity");
    expect(screen.queryByText("Batches and serials")).toBeNull();
    expect(api.listTrackingIdentities).not.toHaveBeenCalled();
    cleanup();
    activeContext.mockReturnValue(ctx("tenant_admin"));
    const c = renderAt(PRODUCT_URL);
    expect(
      await screen.findByText("No batches or serials are recorded for this product."),
    ).toBeDefined();
    expect(api.listTrackingIdentities).toHaveBeenCalledWith(PRODUCT, {});
    expect(scopedSurface(c)).not.toBeNull();
  });

  test.each(READERS)(
    "%s: the status move (disposition) section is the shipped one, on the scoped surface",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt(PRODUCT_URL);
      await screen.findByTestId("on-hand-quantity");
      expect(
        await screen.findByRole("heading", { name: "Move stock between statuses" }),
      ).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
    },
  );
});
