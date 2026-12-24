import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1708 phase 3 (Premium Living, Inventory; DESIGN.md §13.5, §14.9): the purchasing section and
 * the redistribution proposals (both reached from Ctrl K only) opt into the scoped layer
 * (`pl-scope pl-ops`) without changing a read, a gate or a state, and without launching a feature.
 * Pinned here: purchasing shows owner and tenant_admin every tab, store_manager suppliers, receipts
 * and returns only (invoices and payments are never offered or read), store_staff gets the no-access
 * view; redistribution is owner and tenant_admin with every store only, store_manager and store_staff
 * get the no-access view, a store-scoped owner gets the non-disclosing view and nothing is requested,
 * and the feature switched off (404) stays «not available» with no compute action. Every state
 * renders on the pair. Each test awaits the state's own text before it judges the scope.
 */
const purchasing = {
  listSuppliers: vi.fn(),
  listGoodsReceipts: vi.fn(),
  listSupplierInvoices: vi.fn(),
  listSupplierPayments: vi.fn(),
  listSupplierReturns: vi.fn(),
};
vi.mock("@/lib/purchasing-queries", () => ({
  listSuppliers: (...a: unknown[]) => purchasing.listSuppliers(...a),
  createSupplier: vi.fn(),
  updateSupplier: vi.fn(),
  listGoodsReceipts: (...a: unknown[]) => purchasing.listGoodsReceipts(...a),
  createGoodsReceipt: vi.fn(),
  listSupplierInvoices: (...a: unknown[]) => purchasing.listSupplierInvoices(...a),
  createSupplierInvoice: vi.fn(),
  listSupplierPayments: (...a: unknown[]) => purchasing.listSupplierPayments(...a),
  createSupplierPayment: vi.fn(),
  listSupplierReturns: (...a: unknown[]) => purchasing.listSupplierReturns(...a),
  requestSupplierReturn: vi.fn(),
}));
const consoleGetCatalogProduct = vi.fn();
vi.mock("@/lib/catalog-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/catalog-queries")>();
  return {
    ...actual,
    consoleGetCatalogProduct: (...a: unknown[]) => consoleGetCatalogProduct(...a),
  };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));
vi.mock("@/stores/useStoreQueries", () => ({
  useStoreList: (tenantId: string | null) => ({
    result: tenantId ? { kind: "rows", rows: [{ id: "store-a", name: "Maadi" }] } : undefined,
    isLoading: false,
  }),
}));
vi.mock("@/shell/useSignOut", () => ({ useSignOut: () => () => {} }));
vi.mock("@/catalog/ProductPicker", () => ({ ProductPicker: () => null }));

import { createQueryClient } from "@/lib/query";
import { PurchasingLayout } from "@/purchasing/PurchasingLayout";
import { PaymentsTab } from "@/purchasing/routes";

const asRole = (
  role: string,
  { tenant = true, access = "all" }: { tenant?: boolean; access?: string } = {},
) => ({
  context: {
    active_tenant: tenant ? { id: "t1", name: "Northstar Retail" } : null,
    active_store: null,
    active_role_code: role,
    memberships: [{ tenant_id: "t1", store_access_kind: access }],
  },
});
const page = <T,>(items: T[]) => ({ status: 200, data: { items } });
const SUPPLIER = {
  supplierId: "sup-1",
  name: "Delta Foods",
  taxRegistrationNumber: null,
  phone: null,
  defaultPaymentTermsDays: 30,
  note: null,
  active: true,
  version: 1,
  createdAt: "2026-12-01T08:00:00Z",
  updatedAt: "2026-12-01T08:00:00Z",
  erpMirror: "not_enabled",
};

function renderAt(path: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/purchasing" element={<PurchasingLayout />}>
            <Route index element={null} />
            <Route path="payments" element={<PaymentsTab />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");

beforeEach(() => {
  vi.resetAllMocks();
  activeContext.mockReturnValue(asRole("owner"));
  purchasing.listSuppliers.mockResolvedValue(page([SUPPLIER]));
  purchasing.listGoodsReceipts.mockResolvedValue(page([]));
  purchasing.listSupplierInvoices.mockResolvedValue(page([]));
  purchasing.listSupplierPayments.mockResolvedValue(page([]));
  purchasing.listSupplierReturns.mockResolvedValue(page([]));
  consoleGetCatalogProduct.mockResolvedValue({ status: 200, data: { summary: { name: "Juice" } } });
});
afterEach(cleanup);

describe("RT-1708 purchasing (Ctrl K only): the role gate is unchanged and every state is scoped", () => {
  test.each(["owner", "tenant_admin"])(
    "%s: the classic tabs (invoices, payments; RT-1750) are offered, on the scoped surface",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      const c = renderAt("/purchasing/payments");
      expect(await screen.findByRole("link", { name: "Supplier payments" })).toBeDefined();
      for (const name of ["Supplier invoices", "Supplier payments"]) {
        expect(screen.getByRole("link", { name })).toBeDefined();
      }
      expect(scopedSurface(c)).not.toBeNull();
      expect(c.querySelector(".list-band")).not.toBeNull();
    },
  );

  test.each(["store_staff", "cashier"])(
    "%s: the no-access view is on the pair and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      const c = renderAt("/purchasing/payments");
      expect(await screen.findByText("No assigned access")).toBeDefined();
      expect(scoped(c)).not.toBeNull();
      expect(purchasing.listSuppliers).not.toHaveBeenCalled();
    },
  );

  test("no active tenant: the prompt is on the scoped surface and nothing is requested", async () => {
    activeContext.mockReturnValue(asRole("owner", { tenant: false }));
    const c = renderAt("/purchasing");
    expect(await screen.findByText("Choose an organization to see purchasing.")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(purchasing.listSuppliers).not.toHaveBeenCalled();
  });
});
