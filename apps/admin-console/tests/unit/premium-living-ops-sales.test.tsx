import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO_STORE, SALE_1, ctx, detail, failure, item, page, stores } from "./sale-fixtures";

/**
 * RT-1708 phase 2 (Premium Living, Sales; DESIGN.md §13.5a, §14.9): the sales search, the sale detail
 * and the shift-close prompt opt into the scoped layer (`pl-scope pl-ops`) without changing a read,
 * a gate or a state. Pinned here, per role (owner, tenant_admin, store_manager, and store_staff, who
 * has no Console read access): every state of the page (scope prompt, no access, loading, error,
 * not found, loaded) renders on the scoped surface, a refused role makes no data request, the
 * system rows stay system-audience only, and a failed read is a stated error, not an empty list.
 */
const consoleListSales = vi.fn();
const consoleGetSale = vi.fn();
vi.mock("@/lib/sale-queries", () => ({
  consoleListSales: (...a: unknown[]) => consoleListSales(...a),
  consoleGetSale: (...a: unknown[]) => consoleGetSale(...a),
}));
vi.mock("@/lib/sale-sync-ops-queries", () => ({
  consoleGetSaleSyncStatus: () => new Promise(() => {}),
  consoleGetSaleAuditTimeline: () => new Promise(() => {}),
  consoleRepairSaleSync: vi.fn(),
}));
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a), readStore: vi.fn() };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { SaleDetail } from "@/sales/SaleDetail";
import { SaleList } from "@/sales/SaleList";

const RANGE = `store=${CAIRO_STORE}&from=2026-10-01&to=2026-10-07`;

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/sales" element={<SaleList />} />
          <Route path="/sales/:saleRef" element={<SaleDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const scoped = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");

beforeEach(() => {
  for (const fn of [consoleListSales, consoleGetSale, listStores, activeContext]) fn.mockReset();
  activeContext.mockReturnValue(ctx());
  listStores.mockResolvedValue({ status: 200, data: stores });
  consoleListSales.mockResolvedValue(page([item()]));
  consoleGetSale.mockResolvedValue({ status: 200, data: detail() });
});
afterEach(cleanup);

describe("RT-1708 Sales list: the scoped surface, per role", () => {
  test.each(["owner", "tenant_admin", "store_manager"])(
    "%s: the list reads and renders on the scoped surface, under an ivory list band",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt(`/sales?${RANGE}`);
      await waitFor(() => expect(consoleListSales).toHaveBeenCalled());
      // The loaded page, not the loading skeleton, is what is judged.
      await waitFor(() =>
        expect(screen.getByRole("table").getAttribute("aria-busy")).not.toBe("true"),
      );
      expect(scoped(c)).not.toBeNull();
      expect(c.querySelector(".list-band")).not.toBeNull();
      expect(screen.getByRole("heading", { level: 1 })).toBeDefined();
    },
  );

  test("store_staff has no Console read access: the page says so, on the scoped surface, with no data request", async () => {
    activeContext.mockReturnValue(ctx("store_staff"));
    const c = renderAt(`/sales?${RANGE}`);
    // The non-disclosing no-access state is what renders, then the scope is judged.
    expect(await screen.findByText("These sales are not available to you.")).toBeDefined();
    expect(scoped(c)).not.toBeNull();
    expect(consoleListSales).not.toHaveBeenCalled();
    expect(listStores).not.toHaveBeenCalled();
    expect(c.querySelector("table")).toBeNull();
  });

  test("no active tenant: the scope prompt is on the scoped surface and nothing is read", () => {
    activeContext.mockReturnValue(ctx("owner", null));
    const c = renderAt("/sales");
    expect(screen.getByText("Select a tenant to view sales.")).toBeDefined();
    expect(scoped(c)).not.toBeNull();
    expect(consoleListSales).not.toHaveBeenCalled();
  });

  test("a failed list read is a stated error with its request id, never an empty table", async () => {
    consoleListSales.mockResolvedValue(failure(500, "req-1708"));
    const c = renderAt(`/sales?${RANGE}`);
    expect(await screen.findByText(/req-1708/)).toBeDefined();
    expect(scoped(c)).not.toBeNull();
    expect(screen.queryByText(/No sales received by the server/)).toBeNull();
  });

  test("an empty page says so on the scoped surface", async () => {
    consoleListSales.mockResolvedValue(page([]));
    const c = renderAt(`/sales?${RANGE}`);
    // The empty-state message, not the loading skeleton, is what is judged.
    expect(await screen.findByText(/No sales received by the server for this store/)).toBeDefined();
    expect(scoped(c)).not.toBeNull();
  });
});

describe("RT-1708 Sale detail: every state is on the scoped surface; D10 rows stay by role", () => {
  test("loading", () => {
    consoleGetSale.mockImplementation(() => new Promise(() => {}));
    expect(scoped(renderAt(`/sales/${SALE_1}`))).not.toBeNull();
  });

  test("not found (404) and a failed read", async () => {
    consoleGetSale.mockResolvedValue(failure(404));
    const c = renderAt(`/sales/${SALE_1}`);
    // The not-found view, not the loading surface, is what is judged.
    expect(
      await screen.findByText("This sale was not found or is not available to you."),
    ).toBeDefined();
    expect(scoped(c)).not.toBeNull();
    cleanup();
    consoleGetSale.mockResolvedValue(failure(500, "req-1708"));
    const d = renderAt(`/sales/${SALE_1}`);
    expect(await screen.findByText(/req-1708/)).toBeDefined();
    expect(scoped(d)).not.toBeNull();
  });

  test("owner sees the ERPNext posting section; store_manager does not (D10), both on the scoped surface", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    const owner = renderAt(`/sales/${SALE_1}`);
    expect(await screen.findByRole("heading", { name: "ERPNext posting" })).toBeDefined();
    expect(scoped(owner)).not.toBeNull();
    cleanup();
    activeContext.mockReturnValue(ctx("store_manager"));
    const manager = renderAt(`/sales/${SALE_1}`);
    expect(await screen.findByRole("heading", { name: "Sale" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "ERPNext posting" })).toBeNull();
    expect(scoped(manager)).not.toBeNull();
  });

  test("the detail page keeps its plain header (the scoped layer styles it as the ivory band)", async () => {
    const c = renderAt(`/sales/${SALE_1}`);
    await screen.findByRole("heading", { name: "ERPNext posting" });
    expect(c.querySelector(".page-header:not(.list-band)")).not.toBeNull();
  });
});
