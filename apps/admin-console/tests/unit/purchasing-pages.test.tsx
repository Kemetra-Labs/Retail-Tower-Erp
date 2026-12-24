import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";

const listSuppliers = vi.fn();
const createSupplier = vi.fn();
const updateSupplier = vi.fn();
const listGoodsReceipts = vi.fn();
const createGoodsReceipt = vi.fn();
const listSupplierInvoices = vi.fn();
const createSupplierInvoice = vi.fn();
const listSupplierPayments = vi.fn();
const createSupplierPayment = vi.fn();
const listSupplierReturns = vi.fn();
const requestSupplierReturn = vi.fn();
vi.mock("@/lib/purchasing-queries", () => ({
  listSuppliers: (...a: unknown[]) => listSuppliers(...a),
  createSupplier: (...a: unknown[]) => createSupplier(...a),
  updateSupplier: (...a: unknown[]) => updateSupplier(...a),
  listGoodsReceipts: (...a: unknown[]) => listGoodsReceipts(...a),
  createGoodsReceipt: (...a: unknown[]) => createGoodsReceipt(...a),
  listSupplierInvoices: (...a: unknown[]) => listSupplierInvoices(...a),
  createSupplierInvoice: (...a: unknown[]) => createSupplierInvoice(...a),
  listSupplierPayments: (...a: unknown[]) => listSupplierPayments(...a),
  createSupplierPayment: (...a: unknown[]) => createSupplierPayment(...a),
  listSupplierReturns: (...a: unknown[]) => listSupplierReturns(...a),
  requestSupplierReturn: (...a: unknown[]) => requestSupplierReturn(...a),
}));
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
vi.mock("@/catalog/ProductPicker", () => ({
  ProductPicker: ({ onSelect }: { onSelect: (p: { productId: string; name: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ productId: "prod-1", name: "Mineral water" })}>
      Pick mineral water
    </button>
  ),
}));

import { createQueryClient } from "@/lib/query";
import { PurchasingLayout } from "@/purchasing/PurchasingLayout";
import { PaymentsTab } from "@/purchasing/routes";
import { ClassicMoved } from "@/shell/ClassicMoved";

/**
 * RT-1693: the purchasing pages' role gate, the receive-goods write (one Idempotency-Key per
 * intended receipt, kept across a retry after an unclear answer), the payment amount preview and the
 * cost notice while purchase posting is not live. Every amount on screen is the server's.
 */

const asRole = (role: string) => ({
  context: {
    active_tenant: { id: "t1", name: "Northstar Retail" },
    active_store: null,
    active_role_code: role,
    memberships: [{ tenant_id: "t1", store_access_kind: "all" }],
  },
});
const page = <T,>(items: T[]) => ({ status: 200, data: { items } });
const posting = (status = "not_enabled") => ({ status });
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
const INVOICE = {
  invoiceId: "inv-1",
  basis: "receipts",
  supplierId: "sup-1",
  supplierName: "Delta Foods",
  supplierInvoiceNumber: "INV-9",
  invoiceDate: "2026-12-04",
  dueDate: "2027-01-03",
  recordedAt: "2026-12-04T09:00:00Z",
  currencyCode: "EGP",
  vatApplies: false,
  netAmount: "546.00",
  supplierTotal: "546.00",
  lines: [],
  paidAmount: "0.00",
  outstandingAmount: "546.00",
  payment: "unpaid",
  posting: posting(),
};

function Where() {
  const { pathname } = useLocation();
  return <output>{pathname}</output>;
}

function renderAt(path: string): void {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/purchasing" element={<PurchasingLayout />}>
            <Route index element={null} />
            <Route
              path="suppliers"
              element={<ClassicMoved to="/next/stock/purchasing/suppliers" />}
            />
            <Route
              path="receipts"
              element={<ClassicMoved to="/next/stock/purchasing/receipts" />}
            />
            <Route path="payments" element={<PaymentsTab />} />
            <Route path="returns" element={<ClassicMoved to="/next/stock/purchasing/returns" />} />
          </Route>
          <Route path="/next/*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  activeContext.mockReturnValue(asRole("owner"));
  listSuppliers.mockResolvedValue(page([SUPPLIER]));
  listGoodsReceipts.mockResolvedValue(page([]));
  listSupplierInvoices.mockResolvedValue(page([INVOICE]));
  listSupplierPayments.mockResolvedValue(page([]));
  listSupplierReturns.mockResolvedValue(page([]));
});

describe("role gate", () => {
  // RT-1750: suppliers, receipts and returns are VNext Stock › Purchasing; invoices and payments stay.
  test("a store_manager, with neither invoices nor payments, is sent to VNext Purchasing", async () => {
    activeContext.mockReturnValue(asRole("store_manager"));
    renderAt("/purchasing");
    expect((await screen.findByRole("status")).textContent).toBe("/next/stock/purchasing");
    expect(listSupplierPayments).not.toHaveBeenCalled();
  });

  test.each(["suppliers", "receipts", "returns"])(
    "an owner opening the retired %s tab lands on its VNext page",
    async (tab) => {
      renderAt(`/purchasing/${tab}`);
      expect((await screen.findByRole("status")).textContent).toBe(`/next/stock/purchasing/${tab}`);
    },
  );

  test("an owner keeps only invoices and payments as classic tabs", async () => {
    renderAt("/purchasing/payments");
    expect(
      await screen.findByRole("link", { name: "Supplier payments", current: "page" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Supplier invoices" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Suppliers" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Receive goods" })).toBeNull();
  });

  test.each(["store_staff", "cashier"])(
    "%s gets NoAccess and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      renderAt("/purchasing/suppliers");
      expect(await screen.findByText("No assigned access")).toBeTruthy();
      expect(listSuppliers).not.toHaveBeenCalled();
    },
  );

  test("no active tenant: a scope prompt, nothing requested", async () => {
    activeContext.mockReturnValue({ context: { ...asRole("owner").context, active_tenant: null } });
    renderAt("/purchasing");
    expect(await screen.findByText("Choose an organization to see purchasing.")).toBeTruthy();
    expect(listSuppliers).not.toHaveBeenCalled();
  });
});

describe("supplier payments", () => {
  test("the amount is the sum of the allocations; an over-allocation shows its own copy", async () => {
    createSupplierPayment.mockResolvedValue({
      status: 422,
      error: { error: { code: "over_allocated", message: "server words", request_id: "req-422" } },
    });
    renderAt("/purchasing/payments");
    fireEvent.click(await screen.findByRole("button", { name: "Record a payment" }));
    const supplier = await screen.findByRole("combobox", { name: /Supplier/ });
    await screen.findByRole("option", { name: "Delta Foods" });
    fireEvent.change(supplier, { target: { value: "sup-1" } });
    fireEvent.change(await screen.findByLabelText("Paying now on invoice INV-9"), {
      target: { value: "600" },
    });
    expect(screen.getByText(/Payment amount/).textContent).toMatch(/600/);
    fireEvent.click(screen.getByRole("button", { name: "Confirm the payment" }));
    expect(
      await screen.findByText(
        "An amount is above an invoice's outstanding amount. Check the amounts.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("server words")).toBeNull();
    expect(createSupplierPayment.mock.calls[0]?.[0]).toMatchObject({
      supplierId: "sup-1",
      method: "bank_transfer",
      amount: "600.00",
      allocations: [{ invoiceId: "inv-1", amount: "600" }],
    });
  });
});
