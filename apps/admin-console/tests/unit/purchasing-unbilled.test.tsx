import { setLocale } from "@/i18n/locale";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const listSuppliers = vi.fn();
const listSupplierInvoices = vi.fn();
const listGoodsReceipts = vi.fn();
vi.mock("@/lib/purchasing-queries", () => ({
  listSuppliers: (...a: unknown[]) => listSuppliers(...a),
  listSupplierInvoices: (...a: unknown[]) => listSupplierInvoices(...a),
  listGoodsReceipts: (...a: unknown[]) => listGoodsReceipts(...a),
  createSupplierInvoice: vi.fn(),
}));

import { createQueryClient } from "@/lib/query";
import { InvoicesTab } from "@/purchasing/routes";

/**
 * RTV-169: the supplier bill offers every delivery not billed yet, not only the first page, and says
 * there is nothing to bill only when every page was read.
 */

const receipt = (n: number, returned = false) => ({
  receiptId: `rec-${n}`,
  businessDate: `2026-12-${String(n).padStart(2, "0")}`,
  currencyCode: "EGP",
  totalCost: `${n}00.00`,
  posting: { status: returned ? "posted" : "not_enabled" },
  lines: returned ? [{ quantity: "1", returnedQuantity: "1", lineCost: "1.00" }] : [],
});
const page = (items: unknown[], nextPageToken?: string) => ({
  status: 200,
  data: { items, nextPageToken },
});
const SCOPE = {
  tenantId: "t1",
  tenantName: "Northstar Retail",
  userId: "user-1",
  role: "owner",
  activeStoreId: "store-a",
  stores: [{ id: "store-a", name: "Maadi" }],
};

const COPY = {
  en: {
    supplier: /Supplier/,
    add: "Enter a supplier invoice",
    more: "Show more",
    none: "No unbilled receipts for this supplier at this store.",
    failed: "The list could not be loaded. Nothing changed. Try again.",
  },
  ar: {
    supplier: /المورّد/,
    add: "تسجيل فاتورة مورّد",
    more: "عرض المزيد",
    none: "لا توجد إيصالات غير مفوترة لهذا المورّد في هذا المتجر.",
    failed: "تعذّر تحميل القائمة. لم يتغير شيء. أعد المحاولة.",
  },
};

async function openBill(c: (typeof COPY)["en"]): Promise<HTMLElement> {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={SCOPE} />}>
            <Route index element={<InvoicesTab />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: c.add }));
  const drawer = await screen.findByRole("dialog");
  await screen.findByRole("option", { name: "Delta Foods" });
  fireEvent.change(within(drawer).getByRole("combobox", { name: c.supplier }), {
    target: { value: "sup-1" },
  });
  return drawer;
}

beforeEach(() => {
  vi.resetAllMocks();
  listSuppliers.mockResolvedValue(
    page([{ supplierId: "sup-1", name: "Delta Foods", active: true }]),
  );
  listSupplierInvoices.mockResolvedValue(page([]));
});
afterEach(() => setLocale("en"));

describe.each(["en", "ar"] as const)("unbilled deliveries (%s)", (locale) => {
  const c = COPY[locale];
  beforeEach(() => setLocale(locale));

  test("a second page is loaded and can be ticked, and the first choice is kept", async () => {
    listGoodsReceipts
      .mockResolvedValueOnce(page([receipt(20)], "next"))
      .mockResolvedValue(page([receipt(1)]));
    const drawer = await openBill(c);
    fireEvent.click(await within(drawer).findByRole("checkbox", { name: /2026-12-20/ }));
    fireEvent.click(within(drawer).getByRole("button", { name: c.more }));
    const older = await within(drawer).findByRole("checkbox", { name: /2026-12-01/ });
    fireEvent.click(older);
    expect((older as HTMLInputElement).checked).toBe(true);
    expect(
      within(drawer).getByRole("checkbox", { name: /2026-12-20/, checked: true }),
    ).toBeTruthy();
    expect(within(drawer).queryByRole("button", { name: c.more })).toBeNull();
    expect(listGoodsReceipts.mock.calls[1]?.[1]).toMatchObject({ pageToken: "next" });
  });

  test("a first page all returned in full, with more to read, does not say nothing is unbilled", async () => {
    listGoodsReceipts
      .mockResolvedValueOnce(page([receipt(20, true)], "next"))
      .mockResolvedValue(page([receipt(1, true)]));
    const drawer = await openBill(c);
    const more = await within(drawer).findByRole("button", { name: c.more });
    expect(within(drawer).queryByText(c.none)).toBeNull();
    fireEvent.click(more);
    expect(await within(drawer).findByText(c.none)).toBeTruthy();
  });

  test("a failed first read says so, not that nothing is unbilled", async () => {
    listGoodsReceipts.mockResolvedValue({ status: 500 });
    const drawer = await openBill(c);
    expect(await within(drawer).findByText(c.failed)).toBeTruthy();
    expect(within(drawer).queryByText(c.none)).toBeNull();
  });

  test("a failed second read says so, keeps the choice and can be tried again", async () => {
    listGoodsReceipts
      .mockResolvedValueOnce(page([receipt(20)], "next"))
      .mockResolvedValueOnce({ status: 500 })
      .mockResolvedValue(page([receipt(1)]));
    const drawer = await openBill(c);
    fireEvent.click(await within(drawer).findByRole("checkbox", { name: /2026-12-20/ }));
    fireEvent.click(within(drawer).getByRole("button", { name: c.more }));
    expect(await within(drawer).findByText(c.failed)).toBeTruthy();
    expect(
      within(drawer).getByRole("checkbox", { name: /2026-12-20/, checked: true }),
    ).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: c.more }));
    expect(await within(drawer).findByRole("checkbox", { name: /2026-12-01/ })).toBeTruthy();
    expect(within(drawer).queryByText(c.failed)).toBeNull();
  });
});
