import { setLocale } from "@/i18n";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import BooksPage from "@/next/pages/BooksPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-41: one stock reconciliation run's results in the Books workspace, on the real hooks with the
 * two reads mocked. Every figure is the server's, a class or reason this build does not know is
 * shown as it is, and a difference a count already covers still asks for the waiting document.
 */
const api = { getStockRun: vi.fn(), listStockRunResults: vi.fn() };
vi.mock("@/lib/stock-run-queries", () => ({
  getStockRun: (...a: unknown[]) => api.getStockRun(...a),
  listStockRunResults: (...a: unknown[]) => api.listStockRunResults(...a),
}));
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role: "owner" }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const RUN = "0190f000-0000-7000-8000-0000000041a1";
const STORE = "0190f000-0000-7000-8000-0000000041b1";
const OTHER = "0190f000-0000-7000-8000-0000000041b2";

const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};

const adapterOf = (scope: ScopeInfo): VNextAdapter => ({
  userId: "u1",
  userName: "Salma",
  userInitial: "S",
  roleLabel: "",
  tenantName: "Delta",
  scope,
  allowedPaths: new Set(),
  destinations: [],
  useStores: () => ({
    rows: [{ id: STORE, name: "Nasr City" }] as never,
    state: "ready",
    retry: () => {},
  }),
  changeScope: async () => true,
  signOut: async () => {},
  supportBar: null,
  banners: null,
  renderSurface: (s) => s,
  salesAsk: null,
});

function mount(path = `/next/books/sync/${RUN}`, scope: ScopeInfo = tenant) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapterOf(scope), workspaces: [], pickScope: async () => true }}
        >
          <Routes>
            <Route path="/next/books/:view?/:item?" element={<BooksPage />} />
          </Routes>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ok = <T,>(data: T) => ({ status: 200, data });
const page = <T,>(items: T[], nextCursor: string | null = null) => ok({ items, nextCursor });
const run = (over: Record<string, unknown> = {}) => ({
  id: RUN,
  storeId: STORE,
  kind: "stock",
  trigger: "on_demand",
  status: "completed",
  startedAt: "2026-12-20T08:00:00Z",
  finishedAt: "2026-12-20T08:01:00Z",
  ...over,
});
let next = 0;
const result = (over: Record<string, unknown> = {}) => {
  next += 1;
  return {
    id: `0190f000-0000-7000-8000-00000000${String(4200 + next)}`,
    runId: RUN,
    mismatchClass: "quantity_divergence",
    resultState: "open",
    detail: {},
    product: { id: `p${next}`, name: `Product ${next}` },
    retailQuantity: "10.000000",
    erpnextQuantity: "12.000000",
    differenceQuantity: "2.000000",
    ...over,
  };
};
const rows = async () => (await screen.findAllByRole("row")).slice(1);

beforeEach(() => {
  setLocale("en");
  api.getStockRun.mockResolvedValue(ok(run()));
  api.listStockRunResults.mockResolvedValue(page([result()]));
  // Each test's own rows are numbered from 1.
  next = 0;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocale("en");
});

describe("stock reconciliation results (RTV-41)", () => {
  test("shows the server's figures, opening on the products whose quantity differs", async () => {
    api.listStockRunResults.mockResolvedValue(
      page([result({ detail: { expected_erp_book: "11.000000", reasons: ["erp_book_differs"] } })]),
    );
    mount();
    const [row] = await rows();
    expect(within(row).getByText("Product 1")).toBeTruthy();
    expect(within(row).getByText("10")).toBeTruthy();
    expect(within(row).getByText("12")).toBeTruthy();
    expect(within(row).getByText("2")).toBeTruthy();
    expect(within(row).getByText("11")).toBeTruthy();
    expect(within(row).getByText(/Look in ERPNext for a document/)).toBeTruthy();
    expect(screen.getByText("Nasr City")).toBeTruthy();
    expect(api.listStockRunResults).toHaveBeenCalledWith(RUN, {
      limit: 100,
      class: "quantity_divergence",
    });
  });

  test("Show all results asks without a class", async () => {
    mount();
    await rows();
    fireEvent.click(screen.getByRole("button", { name: "Show all results" }));
    await waitFor(() =>
      expect(api.listStockRunResults).toHaveBeenLastCalledWith(RUN, { limit: 100 }),
    );
  });

  test("an empty default list still offers the other results", async () => {
    api.listStockRunResults.mockResolvedValue(page([]));
    mount();
    expect(await screen.findByText("No products with this result.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Show all results" }).length).toBeGreaterThan(0);
  });

  test("loads the next page with the cursor", async () => {
    api.listStockRunResults
      .mockResolvedValueOnce(page([result()], "c2"))
      .mockResolvedValueOnce(page([result()]));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Load more/ }));
    expect(await screen.findByText("Product 2")).toBeTruthy();
    expect(api.listStockRunResults).toHaveBeenLastCalledWith(RUN, {
      limit: 100,
      class: "quantity_divergence",
      cursor: "c2",
    });
  });

  test("a difference a count covers asks for the waiting document, not another count", async () => {
    // As the worker writes it: the class stays quantity_divergence and the expected book is older
    // than the count.
    const covered = { reasons: ["pending_covered_by_count"], expected_erp_book: "9.000000" };
    api.listStockRunResults.mockResolvedValue(
      page([
        result({
          erpnextQuantity: "10.000000",
          differenceQuantity: "0.000000",
          detail: covered,
        }),
        result({ detail: covered }),
      ]),
    );
    mount();
    const [same, part] = await rows();
    expect(same.textContent).toContain("Both hold the same");
    expect(same.textContent).toContain("do not count again");
    expect(part.textContent).toContain("The difference is movements still waiting");
    for (const row of [same, part]) {
      expect(row.textContent).toContain("Waiting after a count");
      expect(row.textContent).not.toContain("Quantity differs");
      expect(row.textContent).not.toContain("should have held");
      expect(within(row).queryByText("9")).toBeNull();
      expect(within(row).getByRole("link", { name: "Sales to repair" }).getAttribute("href")).toBe(
        "/next/books/repair",
      );
    }
    expect(document.body.textContent).not.toMatch(/false difference/i);
  });

  test("an old difference links to the store's counts; a batch product is said to be uncountable", async () => {
    api.listStockRunResults.mockResolvedValue(
      page([
        result({
          detail: {
            reasons: ["not_settled_since_switch"],
            switch_difference: "2",
            expected_erp_book: "7",
          },
        }),
        result({ detail: { switch_difference: "2" } }),
        result({
          detail: {
            grain: "tracking_identity",
            erpnext_batch_ref: "B-7",
            expected_erp_book: "13",
          },
        }),
      ]),
    );
    mount();
    const [old, serial, batch] = await rows();
    expect(within(old).getByRole("link", { name: "Open counts" }).getAttribute("href")).toBe(
      `/next/stock/counts/${STORE}`,
    );
    expect(old.textContent).not.toContain("should have held");
    expect(serial.textContent).toContain("cannot be counted yet");
    expect(batch.textContent).toContain("Look in ERPNext for a document");
    expect(batch.textContent).not.toContain("count it to correct");
    expect(batch.textContent).toContain("should have held: 13");
    expect(batch.textContent).toContain("B-7");
  });

  test("an unknown class or reason is shown as received; an unlinked line has no product", async () => {
    api.listStockRunResults.mockResolvedValue(
      page([
        result({ mismatchClass: "a_future_class", detail: { reasons: ["a_future_reason"] } }),
        result({
          mismatchClass: "unmapped_item",
          product: null,
          retailQuantity: null,
          differenceQuantity: null,
          detail: { erpnext_item_ref: "ITEM-9" },
        }),
      ]),
    );
    mount(`/next/books/sync/${RUN}?class=all`);
    const [future, unlinked] = await rows();
    expect(future.textContent).toContain("a_future_class");
    expect(future.textContent).toContain("Other reason: a_future_reason");
    expect(unlinked.textContent).toContain("Not linked to a product");
    expect(unlinked.textContent).toContain("ITEM-9");
    // The two missing figures, and a line with no reason to give.
    expect(within(unlinked).getAllByText("—")).toHaveLength(3);
  });

  test("a negative balance keeps its label even where a count covers ERPNext's side", async () => {
    api.listStockRunResults.mockResolvedValue(
      page([
        result({
          mismatchClass: "negative_balance_flagged",
          retailQuantity: "-1.000000",
          detail: { reasons: ["pending_covered_by_count"] },
        }),
      ]),
    );
    mount(`/next/books/sync/${RUN}?class=all`);
    const [row] = await rows();
    expect(row.textContent).toContain("Negative stock");
    expect(row.textContent).not.toContain("Waiting after a count");
  });

  test("different units show each unit and no difference", async () => {
    api.listStockRunResults.mockResolvedValue(
      page([
        result({
          mismatchClass: "uom_mismatch",
          differenceQuantity: null,
          detail: { operational_unit: "kg", erpnext_stock_uom: "Nos", expected_erp_book: "10" },
        }),
      ]),
    );
    mount(`/next/books/sync/${RUN}?class=all`);
    const [row] = await rows();
    expect(row.textContent).toContain("10 kg");
    expect(row.textContent).toContain("12 Nos");
    expect(row.textContent).not.toContain("should have held");
  });

  test.each([
    ["running", "Refresh to see the results"],
    ["failed", "The run failed, so it has no complete results."],
  ])("a %s run reads no results", async (status, text) => {
    api.getStockRun.mockResolvedValue(ok(run({ status, finishedAt: null })));
    mount();
    expect(await screen.findByText(new RegExp(text))).toBeTruthy();
    expect(api.listStockRunResults).not.toHaveBeenCalled();
  });

  test("a malformed run id is never sent", async () => {
    mount("/next/books/sync/not-a-run");
    expect(await screen.findByText("Not available.")).toBeTruthy();
    expect(api.getStockRun).not.toHaveBeenCalled();
  });

  test("a run of another store than the one selected reads as not available", async () => {
    mount(`/next/books/sync/${RUN}`, {
      ...tenant,
      storeId: OTHER,
      storeName: "Maadi",
      kind: "store",
    });
    expect(await screen.findByText("Not available.")).toBeTruthy();
    expect(api.listStockRunResults).not.toHaveBeenCalled();
  });

  test("a run the server does not know reads as not available", async () => {
    api.getStockRun.mockResolvedValue({ status: 404, error: { code: "not_found" } });
    mount();
    expect(await screen.findByText("Not available.")).toBeTruthy();
    expect(api.listStockRunResults).not.toHaveBeenCalled();
  });

  // RTV-41 acceptance criterion 1: both RTV-40 reasons and an unknown one, in both languages.
  test.each([
    {
      locale: "en" as const,
      old: "have differed since stock was switched to Retail Tower. Count this product.",
      book: "ERPNext's stock is not what Retail Tower's records explain. Look in ERPNext for a document that changed it. Then, if the product has no batch or serial number, count it to correct the stock.",
      unknown: "Other reason: a_future_reason",
    },
    {
      locale: "ar" as const,
      old: "الرصيدان مختلفان منذ نقل إدارة المخزون إلى Retail Tower. اجرد هذا المنتج.",
      book: "رصيد ERPNext لا تفسّره سجلات Retail Tower. ابحث في ERPNext عن المستند الذي غيّره، ثم اجرد المنتج لتصحيح الرصيد إذا لم تكن له تشغيلة أو رقم تسلسلي.",
      unknown: "سبب آخر: a_future_reason",
    },
  ])("words each reason in $locale", async ({ locale, old, book, unknown }) => {
    setLocale(locale);
    api.listStockRunResults.mockResolvedValue(
      page([
        result({ detail: { reasons: ["not_settled_since_switch"] } }),
        result({ detail: { reasons: ["erp_book_differs"] } }),
        result({ detail: { reasons: ["a_future_reason"] } }),
      ]),
    );
    mount();
    const [switched, differs, future] = await rows();
    expect(switched.textContent).toContain(old);
    expect(differs.textContent).toContain(book);
    expect(future.textContent).toContain(unknown);
  });

  test("reads in Arabic, with the figures kept left to right", async () => {
    setLocale("ar");
    api.listStockRunResults.mockResolvedValue(
      page([
        result({ differenceQuantity: "-2.000000", detail: { reasons: ["erp_book_differs"] } }),
      ]),
    );
    mount();
    expect(await screen.findByText("نتائج مطابقة المخزون")).toBeTruthy();
    const [row] = await rows();
    expect(row.textContent).toContain("الكمية مختلفة");
    expect(within(row).getByText("-2").getAttribute("dir")).toBe("ltr");
  });
});
