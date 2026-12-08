import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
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
const createSupplierReturn = vi.fn();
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
  createSupplierReturn: (...a: unknown[]) => createSupplierReturn(...a),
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
import { PaymentsTab, ReceiptsTab, ReturnsTab, SuppliersTab } from "@/purchasing/routes";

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

function renderAt(path: string): void {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/purchasing" element={<PurchasingLayout />}>
            <Route index element={null} />
            <Route path="suppliers" element={<SuppliersTab />} />
            <Route path="receipts" element={<ReceiptsTab />} />
            <Route path="payments" element={<PaymentsTab />} />
            <Route path="returns" element={<ReturnsTab />} />
          </Route>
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
  test("a store_manager gets suppliers, receive goods and returns, and cannot add a supplier", async () => {
    activeContext.mockReturnValue(asRole("store_manager"));
    renderAt("/purchasing");
    expect(await screen.findByRole("link", { name: "Suppliers", current: "page" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Receive goods" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Returns to supplier" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Supplier invoices" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Supplier payments" })).toBeNull();
    expect(await screen.findByText("Delta Foods")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a supplier" })).toBeNull();
  });

  test("a store_manager sent to the payments tab lands on suppliers; payments are never read", async () => {
    activeContext.mockReturnValue(asRole("store_manager"));
    renderAt("/purchasing/payments");
    expect(await screen.findByRole("link", { name: "Suppliers", current: "page" })).toBeTruthy();
    expect(listSupplierPayments).not.toHaveBeenCalled();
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

async function fillReceipt(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Receive goods" }));
  const supplier = await screen.findByRole("combobox", { name: /Supplier/ });
  await screen.findByRole("option", { name: "Delta Foods" });
  fireEvent.change(supplier, { target: { value: "sup-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Pick mineral water" }));
  fireEvent.change(screen.getByLabelText("Quantity of Mineral water"), { target: { value: "١٢" } });
  fireEvent.change(screen.getByLabelText("Stocking unit of Mineral water"), {
    target: { value: "carton" },
  });
  fireEvent.change(screen.getByLabelText("Unit cost of Mineral water"), {
    target: { value: "45.50" },
  });
}

describe("receive goods", () => {
  test("a receipt is sent for the chosen store with the typed lines, and the drawer closes", async () => {
    createGoodsReceipt.mockResolvedValue({ status: 201, data: {} });
    renderAt("/purchasing/receipts");
    await fillReceipt();
    fireEvent.click(screen.getByRole("button", { name: "Confirm the receipt" }));
    await waitFor(() => expect(createGoodsReceipt).toHaveBeenCalledTimes(1));
    const [storeId, body, key] = createGoodsReceipt.mock.calls[0] as [string, unknown, string];
    expect(storeId).toBe("store-a");
    expect(body).toMatchObject({
      supplierId: "sup-1",
      lines: [
        { tenantProductRef: "prod-1", quantity: "12", stockingUnit: "carton", unitCost: "45.50" },
      ],
    });
    expect(key).toMatch(/\S{8,}/);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Confirm the receipt" })).toBeNull(),
    );
  });

  test("an unclear answer keeps the drawer and the key, so the retry replays the same receipt", async () => {
    createGoodsReceipt
      .mockResolvedValueOnce({
        status: 503,
        error: { error: { code: "unavailable", message: "x", request_id: "req-503" } },
      })
      .mockResolvedValueOnce({ status: 201, data: {} });
    renderAt("/purchasing/receipts");
    await fillReceipt();
    fireEvent.click(screen.getByRole("button", { name: "Confirm the receipt" }));
    expect(await screen.findByText(/req-503/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm the receipt" }));
    await waitFor(() => expect(createGoodsReceipt).toHaveBeenCalledTimes(2));
    expect(createGoodsReceipt.mock.calls[1]?.[2]).toBe(createGoodsReceipt.mock.calls[0]?.[2]);
  });

  test("nothing is sent while a line has no quantity", async () => {
    renderAt("/purchasing/receipts");
    await fillReceipt();
    fireEvent.change(screen.getByLabelText("Quantity of Mineral water"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm the receipt" }));
    expect(await screen.findByText("This field is required.")).toBeTruthy();
    expect(createGoodsReceipt).not.toHaveBeenCalled();
  });

  test("the cost notice shows while a receipt's posting is not live", async () => {
    listGoodsReceipts.mockResolvedValue(
      page([
        {
          receiptId: "rec-1",
          storeId: "store-a",
          supplierId: "sup-1",
          supplierName: "Delta Foods",
          businessDate: "2026-12-04",
          recordedAt: "2026-12-04T09:00:00Z",
          currencyCode: "EGP",
          lines: [],
          totalCost: "546.00",
          billing: "unbilled",
          posting: posting(),
        },
      ]),
    );
    renderAt("/purchasing/receipts");
    expect(
      await screen.findByText(/inventory cost in the financial statements is not complete/),
    ).toBeTruthy();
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
