import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1708 phase 3 (Premium Living, Inventory; DESIGN.md §13.5a D10b, §14.9): the stock differences
 * screens (the stores list and one store's negative items) opt into the scoped layer
 * (`pl-scope pl-ops`) without changing a read, a gate or a state. Pinned here: owner and
 * tenant_admin read, store_manager and store_staff get the shared no-access state on the pair and
 * make no data request (D10b), every page state (no tenant, loading, error, not found, loaded)
 * renders on the scoped surface, a missing snapshot is Unknown and never zero, and a stale snapshot
 * still lists its items. Each test awaits the state's own text before it judges the scope.
 */
const listErpnextNegativeOnHandStores = vi.fn();
const listErpnextNegativeOnHand = vi.fn();
vi.mock("@/lib/stock-discrepancy-queries", () => ({
  listErpnextNegativeOnHandStores: (...a: unknown[]) => listErpnextNegativeOnHandStores(...a),
  listErpnextNegativeOnHand: (...a: unknown[]) => listErpnextNegativeOnHand(...a),
  triggerReconciliationRun: vi.fn(),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { StockDiscrepancyStore } from "@/stock-discrepancies/StockDiscrepancyStore";
import { StockDiscrepancyStores } from "@/stock-discrepancies/StockDiscrepancyStores";

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const READ_AT = "2026-10-04T07:58:12.000Z";

function ctx(role: string, tenant = true) {
  return {
    context: {
      active_tenant: tenant ? { id: "t1", name: "Northstar Retail" } : null,
      active_store: null,
      active_role_code: role,
    },
  };
}
const snapshot = (over: Record<string, unknown> = {}) => ({
  status: "fresh",
  erpnextWarehouseRef: "Stores - NSR",
  runId: "0190f000-0000-7000-8000-0000000000r1",
  readAt: READ_AT,
  recordedAt: "2026-10-04T08:00:03.000Z",
  staleAfterSeconds: 86400,
  reportedEntryCount: 42,
  pendingRequest: null,
  ...over,
});
const none = { runId: null, readAt: null, recordedAt: null, reportedEntryCount: null };
const summary = (storeId: string, storeName: string, snap: unknown, negativeItemCount = 0) => ({
  storeId,
  storeName,
  snapshot: snap,
  negativeItemCount,
});
const item = () => ({
  discrepancyKind: "erpnext_negative_on_hand",
  erpnextItemRef: { doctype: "Item", name: "ITM-0001" },
  mappingStatus: "mapped",
  tenantProduct: { id: "0190f000-0000-7000-8000-0000000000p1", name: "Panadol 500mg" },
  erpnextWarehouseRef: "Stores - NSR",
  quantity: "-3.000000",
  stockUom: "Nos",
});

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/stock-discrepancies" element={<StockDiscrepancyStores />} />
          <Route path="/stock-discrepancies/:storeId" element={<StockDiscrepancyStore />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");

beforeEach(() => {
  for (const fn of [listErpnextNegativeOnHandStores, listErpnextNegativeOnHand, activeContext]) {
    fn.mockReset();
  }
  activeContext.mockReturnValue(ctx("owner"));
  listErpnextNegativeOnHandStores.mockResolvedValue({
    status: 200,
    data: {
      items: [
        summary(S1, "Cairo Festival City", snapshot(), 2),
        summary(S2, "Zamalek", snapshot({ status: "no_snapshot", ...none }), 0),
      ],
      nextCursor: null,
    },
  });
  listErpnextNegativeOnHand.mockResolvedValue({
    status: 200,
    data: { storeId: S1, snapshot: snapshot(), items: [item()], nextCursor: null },
  });
});
afterEach(cleanup);

describe("RT-1708 Stock differences: owner and tenant_admin read, on the scoped surface", () => {
  test.each(["owner", "tenant_admin"])(
    "%s: the stores list renders on the scoped surface",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt("/stock-discrepancies");
      expect(await screen.findByRole("link", { name: "Cairo Festival City" })).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      expect(c.querySelector(".list-band")).not.toBeNull();
    },
  );

  test("a store without a snapshot is Unknown, never zero, and a snapshot is never called live", async () => {
    const c = renderAt("/stock-discrepancies");
    const link = await screen.findByRole("link", { name: "Zamalek" });
    const row = link.closest("tr") as HTMLElement;
    expect(within(row).getByText("Unknown")).toBeDefined();
    expect(row.textContent).not.toMatch(/\b0\b/);
    expect(c.textContent ?? "").not.toMatch(/no discrepancies|\blive\b/i);
    expect(scopedSurface(c)).not.toBeNull();
  });

  test.each(["owner", "tenant_admin"])(
    "%s: one store lists its negative items exactly as sent",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt(`/stock-discrepancies/${S1}`);
      expect(await screen.findByText("Panadol 500mg")).toBeDefined();
      expect(screen.getByTestId("negative-quantity").textContent).toBe("-3.000000");
      expect(scopedSurface(c)).not.toBeNull();
      // The Desk steps panel and the snapshot panel are on the same scoped surface.
      expect(c.querySelector(".surface.pl-scope.pl-ops .desk-guidance")).not.toBeNull();
    },
  );

  test("a stale snapshot still lists its items, with its warning", async () => {
    listErpnextNegativeOnHand.mockResolvedValue({
      status: 200,
      data: {
        storeId: S1,
        snapshot: snapshot({ status: "stale" }),
        items: [item()],
        nextCursor: null,
      },
    });
    const c = renderAt(`/stock-discrepancies/${S1}`);
    expect(await screen.findByText(/older than 24 hours/i)).toBeDefined();
    expect(screen.getByText("ITM-0001")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("no snapshot is an explicit state, never 'no discrepancies'", async () => {
    listErpnextNegativeOnHand.mockResolvedValue({
      status: 200,
      data: {
        storeId: S1,
        snapshot: snapshot({ status: "no_snapshot", erpnextWarehouseRef: null, ...none }),
        items: [],
        nextCursor: null,
      },
    });
    const c = renderAt(`/stock-discrepancies/${S1}`);
    // The state says the stock is unknown; it never reads as a clean "no discrepancies" result.
    expect(await screen.findByText(/its ERPNext stock is unknown/)).toBeDefined();
    expect(screen.queryByTestId("negative-quantity")).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });
});

describe("RT-1708 Stock differences: D10b hides the screens from other roles; every state is scoped", () => {
  test.each(["store_manager", "store_staff"])(
    "%s: the shared no-access state is on the pair and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      for (const url of ["/stock-discrepancies", `/stock-discrepancies/${S1}`]) {
        const c = renderAt(url);
        expect(await screen.findByRole("heading", { name: /can't open this page/i })).toBeDefined();
        expect(scoped(c)).not.toBeNull();
        cleanup();
      }
      expect(listErpnextNegativeOnHandStores).not.toHaveBeenCalled();
      expect(listErpnextNegativeOnHand).not.toHaveBeenCalled();
    },
  );

  test.each(["/stock-discrepancies", `/stock-discrepancies/${S1}`])(
    "no active tenant at %s: the prompt is on the scoped surface and nothing is requested",
    async (url) => {
      activeContext.mockReturnValue(ctx("owner", false));
      const c = renderAt(url);
      expect(
        await screen.findByText("Select a tenant to view ERPNext stock discrepancies."),
      ).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      expect(listErpnextNegativeOnHandStores).not.toHaveBeenCalled();
      expect(listErpnextNegativeOnHand).not.toHaveBeenCalled();
    },
  );

  test("loading: the store page already carries the pair", () => {
    listErpnextNegativeOnHand.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt(`/stock-discrepancies/${S1}`))).not.toBeNull();
  });

  test("a failed store read is a stated error and a 404 reads as not found, both scoped", async () => {
    listErpnextNegativeOnHand.mockResolvedValue({ status: 500, error: {} });
    const a = renderAt(`/stock-discrepancies/${S1}`);
    expect(
      await screen.findByText("ERPNext stock discrepancies could not be loaded."),
    ).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    listErpnextNegativeOnHand.mockResolvedValue({ status: 404, error: {} });
    const b = renderAt(`/stock-discrepancies/${S1}`);
    expect(await screen.findByText(/does not exist or is not available to you/)).toBeDefined();
    expect(scopedSurface(b)).not.toBeNull();
  });

  test("a failed stores read is a stated error, not an empty list", async () => {
    listErpnextNegativeOnHandStores.mockResolvedValue({ status: 500, error: {} });
    const c = renderAt("/stock-discrepancies");
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Cairo Festival City" })).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });
});
