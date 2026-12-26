import { createQueryClient } from "@/lib/query";
import type { SalesByProduct } from "@/lib/sales-by-product-queries";
import { ByProduct } from "@/next/sales/ByProduct";
import { useSalesCopy } from "@/next/sales/copy";
import { buildProductsCsv } from "@/sales-core/productsCsv";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

/** RTV-167 By product: the server's rows and totals, the range rule, pages and the whole download. */
const get = vi.fn();
vi.mock("@/generated/client", () => ({ apiClient: { GET: (...a: unknown[]) => get(...a) } }));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const download = vi.fn();
vi.mock("@/sales-core/downloadCsv", () => ({
  downloadCsv: (name: string, csv: string) => download(name, csv),
}));

const row = (name: string, productRef: string | null, netValue: string) => ({
  productRef,
  inCatalog: productRef !== null,
  name,
  unit: "unit",
  currencyCode: "EGP",
  soldQuantity: "3",
  returnedQuantity: "1",
  netQuantity: "2",
  netValue,
});

const body = (items: ReturnType<typeof row>[], nextCursor: string | null): SalesByProduct => ({
  scope: "store",
  storeRef: "s1",
  from: "2026-10-01",
  to: "2026-10-07",
  asOf: "2026-10-07T10:00:00Z",
  completeness: "received_only",
  totals: [
    {
      currencyCode: "EGP",
      productsNetValue: "32.0000",
      otherAdjustments: "0.0000",
      legacyRefunds: "0.0000",
      netSales: "32.0000",
    },
  ],
  payments: [
    {
      currencyCode: "EGP",
      method: "cash",
      received: "32.0000",
      givenBack: "0.0000",
      net: "32.0000",
    },
  ],
  items,
  nextCursor,
});

const ok = (data: SalesByProduct) => ({ data, error: undefined, response: { status: 200 } });

function View() {
  const c = useSalesCopy();
  return (
    <ByProduct
      c={c}
      scope={{ tenantId: "t1", tenantName: "Delta", activeStoreId: "s1", role: "owner" }}
      storeName="Nasr City"
      clock={0}
    />
  );
}

function mount(search: string) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/next/sales/products${search}`]}>
        <View />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  get.mockReset();
  download.mockReset();
});

describe("By product", () => {
  test("shows the server's rows for the URL range and store, and marks an unknown item", async () => {
    get.mockResolvedValue(
      ok(body([row("Milk 1L", "p1", "30.0000"), row("Candy", null, "2.0000")], null)),
    );
    mount("?from=2026-10-01&to=2026-10-07");
    expect(await screen.findByText("Milk 1L")).toBeTruthy();
    expect(screen.getByText(/Not in catalog|غير موجود بالكتالوج/)).toBeTruthy();
    expect(get.mock.calls[0]?.[1].params.query).toEqual({
      from: "2026-10-01",
      to: "2026-10-07",
      store_id: "s1",
    });
  });

  test("reads nothing for a range wider than 31 days", () => {
    mount("?from=2026-01-01&to=2026-10-07");
    expect(get).not.toHaveBeenCalled();
  });

  test("Load more reads the next page, and the download walks every page", async () => {
    get.mockImplementation((_path, opts: { params: { query: { cursor?: string } } }) =>
      Promise.resolve(
        ok(
          opts.params.query.cursor
            ? body([row("Bread", "p2", "2.0000")], null)
            : body([row("Milk 1L", "p1", "30.0000")], "next"),
        ),
      ),
    );
    mount("?from=2026-10-01&to=2026-10-07");
    await screen.findByText("Milk 1L");
    fireEvent.click(screen.getByRole("button", { name: /Load more|حمّل المزيد/ }));
    expect(await screen.findByText("Bread")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Export CSV|تصدير CSV/ }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const [name, csv] = download.mock.calls[0] as [string, string];
    expect(name).toBe("sales-by-product_2026-10-01_2026-10-07.csv");
    expect(csv).toContain("Milk 1L,yes,unit,EGP,3,1,2,30.0000");
    expect(csv).toContain("Bread,yes,unit,EGP,3,1,2,2.0000");
    expect(get.mock.calls.at(-1)?.[1].params.query.page_size).toBe(999);
  });
});

describe("By product, edges", () => {
  test("a period with only money and no product rows still shows the totals", async () => {
    get.mockResolvedValue(ok(body([], null)));
    mount("?from=2026-10-01&to=2026-10-07");
    expect(
      await screen.findByText(/By payment type|حسب طريقة الدفع/, { selector: "h2" }),
    ).toBeTruthy();
  });

  test.each([
    ["mobile_wallet", /^(Mobile wallet|محفظة إلكترونية)$/],
    ["instapay", /^(InstaPay|إنستاباي)$/],
  ])("%s is named in the payment totals (RTV-170)", async (method, name) => {
    const data = body([row("Milk 1L", "p1", "32.0000")], null);
    get.mockResolvedValue(ok({ ...data, payments: data.payments.map((p) => ({ ...p, method })) }));
    mount("?from=2026-10-01&to=2026-10-07");
    expect(await screen.findByText(name)).toBeTruthy();
    expect(screen.queryByText(method)).toBeNull();
  });

  test("a payment type this build does not know is shown by its code", async () => {
    const data = body([row("Milk 1L", "p1", "32.0000")], null);
    get.mockResolvedValue(
      ok({ ...data, payments: data.payments.map((p) => ({ ...p, method: "gift_card" })) }),
    );
    mount("?from=2026-10-01&to=2026-10-07");
    expect(await screen.findByText("gift_card")).toBeTruthy();
  });

  test("no file when the figures keep moving between pages", async () => {
    let call = 0;
    get.mockImplementation((_path, opts: { params: { query: { cursor?: string } } }) => {
      call += 1;
      const moved = body([row("Bread", "p2", "2.0000")], null);
      return Promise.resolve(
        ok(
          opts.params.query.cursor
            ? { ...moved, totals: moved.totals.map((t) => ({ ...t, netSales: `${call}.0000` })) }
            : body([row("Milk 1L", "p1", "30.0000")], "next"),
        ),
      );
    });
    mount("?from=2026-10-01&to=2026-10-07");
    await screen.findByText("Milk 1L");
    fireEvent.click(screen.getByRole("button", { name: /Export CSV|تصدير CSV/ }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(download).not.toHaveBeenCalled();
  });
});

describe("By product CSV", () => {
  test("a product name cannot run as a spreadsheet formula", () => {
    const csv = buildProductsCsv(body([row("=HYPERLINK(1)", null, "1.0000")], null), {
      header: ["By product"],
      notInCatalog: "Not in catalog",
      method: (m) => m,
    });
    expect(csv).toContain("'=HYPERLINK(1),Not in catalog,unit");
    expect(csv).toContain("cash,EGP,32.0000,0.0000,32.0000");
  });
});
