import { useReadinessPanel } from "@/attention/useOverviewPanels";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/** RT-1733 AC1, AC2, AC5: one store's differences, the snapshot request, refused reads; the Today readiness read gate. */
const STORE = "22222222-2222-4222-8222-222222222222";
let role = "owner";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const itemsRead = vi.fn();
const trigger = vi.fn();
vi.mock("@/lib/stock-discrepancy-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/stock-discrepancy-queries")>()),
  listErpnextNegativeOnHand: (...a: unknown[]) => itemsRead(...a),
  triggerReconciliationRun: (...a: unknown[]) => trigger(...a),
}));
const countsRead = vi.fn();
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  getCountSessionsSetting: (...a: unknown[]) => countsRead(...a),
}));

const snap = (over: Record<string, unknown> = {}) => ({
  status: "fresh",
  readAt: "2026-12-06T10:00:00Z",
  recordedAt: "2026-12-06T10:00:05Z",
  runId: "run-1",
  erpnextWarehouseRef: "Maadi - X",
  reportedEntryCount: 120,
  staleAfterSeconds: 86400,
  pendingRequest: null,
  ...over,
});
const page = (snapshot: Record<string, unknown>, items: unknown[] = []) => ({
  status: 200,
  data: { storeId: STORE, snapshot, items, nextCursor: null },
});
const item = {
  discrepancyKind: "erpnext_negative_on_hand",
  erpnextItemRef: { name: "ITEM-1" },
  mappingStatus: "mapped",
  tenantProduct: { id: "p1", name: "Olive oil 1L" },
  erpnextWarehouseRef: "Maadi - X",
  quantity: "-3.000",
  stockUom: "Nos",
};

const adapter: VNextAdapter = {
  userId: "u1",
  userName: "S",
  userInitial: "S",
  roleLabel: "",
  tenantName: "Delta",
  scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
  allowedPaths: new Set(),
  destinations: [],
  useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
  changeScope: async () => true,
  signOut: async () => {},
  supportBar: null,
  banners: null,
  renderSurface: (s) => s,
  salesAsk: null,
};

function wrap(client = createQueryClient()) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
function mount(path = `/next/stock/diff/${STORE}`) {
  const W = wrap();
  return render(
    <W>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider value={{ adapter, workspaces: [], pickScope: async () => true }}>
          <Routes>
            <Route path="/next/stock/:view?/:item?" element={<StockPage />} />
          </Routes>
        </ShellProvider>
      </MemoryRouter>
    </W>,
  );
}

beforeEach(() => {
  role = "owner";
  itemsRead.mockReset().mockResolvedValue(page(snap(), [item]));
  trigger.mockReset().mockResolvedValue({ status: 201 });
  countsRead.mockReset().mockResolvedValue({ status: 200, data: { enabled: false } });
});
afterEach(cleanup);

describe("a store's differences", () => {
  test("shows the snapshot and the items below zero exactly as served", async () => {
    mount();
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(screen.getByText("-3.000")).toBeTruthy();
    expect(screen.getByText("Maadi - X", { selector: "dd bdi" })).toBeTruthy();
  });
  test("no snapshot: no 'nothing below zero' claim, the stock is unknown, Request is disabled without a mapping", async () => {
    itemsRead.mockResolvedValue(
      page(
        snap({
          status: "no_warehouse_mapping",
          readAt: null,
          recordedAt: null,
          erpnextWarehouseRef: null,
          reportedEntryCount: null,
        }),
      ),
    );
    mount();
    expect(await screen.findByText(/no ERPNext warehouse mapping/)).toBeTruthy();
    expect(screen.queryByText("No item is below zero in this snapshot.")).toBeNull();
    const button = screen.getByRole("button", { name: "Request fresh snapshot" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(trigger).not.toHaveBeenCalled();
  });
  test("an unmapped item stays named by its ERP item at every width", async () => {
    itemsRead.mockResolvedValue(
      page(snap(), [
        {
          ...item,
          mappingStatus: "unmapped",
          tenantProduct: null,
          erpnextItemRef: { name: "ITEM-UNMAPPED" },
        },
      ]),
    );
    mount();
    expect(await screen.findByText("Not linked to a product")).toBeTruthy();
    // the product cell carries it besides the ERP column that a phone hides
    expect(screen.getAllByText("ITEM-UNMAPPED").length).toBeGreaterThanOrEqual(2);
  });
  test("more items load with an items label, not the stores one", async () => {
    itemsRead.mockResolvedValue({
      status: 200,
      data: { storeId: STORE, snapshot: snap(), items: [item], nextCursor: "c2" },
    });
    mount();
    expect(await screen.findByRole("button", { name: "Load more items" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more stores" })).toBeNull();
  });
  test("a snapshot with no items says so", async () => {
    itemsRead.mockResolvedValue(page(snap()));
    mount();
    expect(await screen.findByText("No item is below zero in this snapshot.")).toBeTruthy();
  });
  test("a pending request disables Request and says so", async () => {
    itemsRead.mockResolvedValue(
      page(snap({ pendingRequest: { requestedAt: "2026-12-06T10:05:00Z" } }), [item]),
    );
    mount();
    await screen.findByText("Olive oil 1L");
    expect(
      screen.getByRole("button", { name: "Request fresh snapshot" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.getByText("A snapshot is already requested for this store.")).toBeTruthy();
  });
  test("Request fresh snapshot makes the one existing write, with an idempotency key", async () => {
    mount();
    await screen.findByText("Olive oil 1L");
    fireEvent.click(screen.getByRole("button", { name: "Request fresh snapshot" }));
    await waitFor(() => expect(trigger).toHaveBeenCalledTimes(1));
    expect(trigger.mock.calls[0]?.[0]).toBe(STORE);
    expect(String(trigger.mock.calls[0]?.[1]).length).toBeGreaterThanOrEqual(16);
  });
  test("a failed request says so without hiding the page", async () => {
    trigger.mockResolvedValue({ status: 500, error: {} });
    mount();
    await screen.findByText("Olive oil 1L");
    fireEvent.click(screen.getByRole("button", { name: "Request fresh snapshot" }));
    expect(await screen.findByText("The request failed. Try again in a moment.")).toBeTruthy();
    expect(screen.getByText("Olive oil 1L")).toBeTruthy();
  });
  test("a tenant admin may request; a store manager never reaches the page", async () => {
    role = "tenant_admin";
    mount();
    await screen.findByText("Olive oil 1L");
    expect(screen.getByRole("button", { name: "Request fresh snapshot" })).toBeTruthy();
    cleanup();
    role = "store_manager";
    itemsRead.mockClear();
    mount();
    expect(screen.queryByRole("button", { name: "Request fresh snapshot" })).toBeNull();
    expect(itemsRead).not.toHaveBeenCalled();
  });
  test("a refused store (404) is 'Store not found', and a malformed id reads no store", async () => {
    itemsRead.mockResolvedValue({ status: 404, error: {} });
    mount();
    expect(await screen.findByText("Store not found")).toBeTruthy();
    cleanup();
    itemsRead.mockClear();
    mount("/next/stock/diff/not-a-uuid");
    expect(screen.getByText("Store not found")).toBeTruthy();
    expect(itemsRead).not.toHaveBeenCalled();
  });
});

describe("Today's readiness read follows the audience (D4)", () => {
  const session = { tenantId: "t1", activeStoreId: null, role: "owner" };
  test("is not made for a caller without all-store authority", async () => {
    const { result } = renderHook(() => useReadinessPanel(session, false), { wrapper: wrap() });
    expect(result.current.status).toBe("hidden");
    expect(countsRead).not.toHaveBeenCalled();
  });
  test("is made for the legacy Overview, unchanged", async () => {
    renderHook(() => useReadinessPanel(session), { wrapper: wrap() });
    await waitFor(() => expect(countsRead).toHaveBeenCalledTimes(1));
  });
});
