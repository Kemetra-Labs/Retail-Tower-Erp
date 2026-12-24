import { setLocale } from "@/i18n/locale";
import type { CurrencyChange, SalesChange } from "@/lib/sales-change-queries";
import { salesChangeCopyFor } from "@/next/insights/salesChangeCopy";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAADI, NASR, report } from "./sales-by-store-fixtures";
import { mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RTV-145 «why did sales change», on Insights › Sales by store: offered only when the report says it
 * is switched on, read only on request for the picked store, the two parts worded by their own signs,
 * each verdict and each refusal, and no figure that the server did not send.
 */
const consoleGetSalesByStore = vi.fn();
const consoleGetSalesChange = vi.fn();
vi.mock("@/lib/sales-by-store-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-by-store-queries")>()),
  consoleGetSalesByStore: (...a: unknown[]) => consoleGetSalesByStore(...a),
}));
vi.mock("@/lib/sales-change-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-change-queries")>()),
  consoleGetSalesChange: (...a: unknown[]) => consoleGetSalesChange(...a),
}));
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({
    tenantId: "t1",
    tenantName: "Delta",
    activeStoreId: null,
    role: "owner",
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const copy = salesChangeCopyFor("en");
const RANGE = "/next/insights/stores?from=2026-10-21&to=2026-10-23";
const ok = (data: unknown) => ({ status: 200, data });
const facts = (count: number, total: string) => ({ count, total });
const none = { current: facts(0, "0.0000"), previous: facts(0, "0.0000") };

function currency(over: Partial<CurrencyChange> = {}): CurrencyChange {
  return {
    currencyCode: "EGP",
    current: { count: 32, total: "2560.0000", averageSale: "80.0000" },
    previous: { count: 40, total: "4000.0000", averageSale: "100.0000" },
    change: "-1440.0000",
    changeRatio: "-0.3600",
    verdict: "explained",
    split: { receiptsPart: "-800.0000", basketPart: "-640.0000" },
    voided: { current: facts(1, "90.0000"), previous: facts(0, "0.0000") },
    returns: none,
    legacyRefunds: none,
    days: [
      {
        date: "2026-10-22",
        previousDate: "2026-10-15",
        current: facts(5, "400.0000"),
        previous: facts(6, "600.0000"),
        change: "-200.0000",
      },
    ],
    products: {
      fell: [
        {
          productRef: "p-milk",
          name: "Milk",
          currentAmount: "600.0000",
          previousAmount: "1600.0000",
          change: "-1000.0000",
          quantities: {
            unit: "unit",
            currentQuantity: "30.000000",
            previousQuantity: "80.000000",
            currentAveragePrice: "20.0000",
            previousAveragePrice: "20.0000",
          },
        },
      ],
      rose: [
        {
          productRef: "p-rice",
          name: "Rice",
          currentAmount: "90.0000",
          previousAmount: "0.0000",
          change: "90.0000",
          quantities: null,
        },
      ],
      otherProducts: { currentAmount: "0.0000", previousAmount: "0.0000", change: "0.0000" },
      withoutProduct: { currentAmount: "0.0000", previousAmount: "0.0000", change: "0.0000" },
      notInLines: "-530.0000",
    },
    categories: {
      fell: [
        {
          categoryRef: null,
          name: null,
          currentAmount: "600.0000",
          previousAmount: "1600.0000",
          change: "-1000.0000",
        },
      ],
      rose: [],
    },
    ...over,
  };
}

function change(over: Partial<SalesChange> = {}): SalesChange {
  return {
    storeRef: MAADI,
    storeName: "Maadi Branch",
    storeTimezone: "Africa/Cairo",
    periodDays: 7,
    asOf: "2026-10-23T09:15:00Z",
    completeness: "received_only",
    period: { from: "2026-10-16", to: "2026-10-22" },
    previous: { from: "2026-10-09", to: "2026-10-15" },
    comparable: true,
    tillNotHeardFrom: false,
    currencies: [currency()],
    ...over,
  };
}

const on = () => ok(report({ salesChangeAvailable: true }));
const openPanel = async () => {
  fireEvent.click(await screen.findByRole("button", { name: copy.open }));
  return screen.getByRole("region", { name: new RegExp(copy.title.replace("?", "\\?")) });
};
const text = (el: HTMLElement) => el.textContent ?? "";

beforeEach(() => {
  setLocale("en");
  consoleGetSalesByStore.mockReset();
  consoleGetSalesChange.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Insights › why did sales change", () => {
  test("not offered unless the report says it is switched on", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByRole("table", { name: /Store ranking/ });
    expect(screen.queryByRole("button", { name: copy.open })).toBeNull();
    expect(consoleGetSalesChange).not.toHaveBeenCalled();
  });

  test("reads on request: 7 days first, then 28, for the picked store", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(ok(change()));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByRole("button", { name: copy.open });
    expect(consoleGetSalesChange).not.toHaveBeenCalled();
    await openPanel();
    await screen.findByRole("table", { name: copy.summary });
    expect(consoleGetSalesChange).toHaveBeenCalledWith(MAADI, "7");
    fireEvent.click(screen.getByRole("button", { name: copy.days(28) }));
    await screen.findByRole("table", { name: copy.summary });
    expect(consoleGetSalesChange).toHaveBeenLastCalledWith(MAADI, "28");
    // Another store starts closed: nothing is read for it until asked.
    fireEvent.click(screen.getByRole("button", { name: /Nasr City Branch/ }));
    expect(screen.getByRole("button", { name: copy.open })).toBeTruthy();
    expect(consoleGetSalesChange).not.toHaveBeenCalledWith(NASR, expect.anything());
  });

  test("the served figures, the two parts, the products and the limits", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(ok(change({ tillNotHeardFrom: true })));
    mountInsights(RANGE, pathsFor("owner"));
    const panel = await openPanel();
    await screen.findByRole("table", { name: copy.summary });
    expect(text(panel)).toContain("1,440.00");
    expect(text(panel)).toContain("(36.00%)");
    expect(text(panel)).toMatch(/Fewer receipts lowered sales by 800\.00.*smaller average receipt/);
    const summary = screen.getByRole("table", { name: copy.summary });
    expect(within(summary).getByRole("row", { name: new RegExp(copy.voided) })).toBeTruthy();
    expect(within(summary).queryByRole("row", { name: new RegExp(copy.returns) })).toBeNull();
    const fell = screen.getByRole("table", { name: copy.productsFell });
    expect(text(within(fell).getByRole("row", { name: /Milk/ }))).toContain("30 / 80 units");
    expect(screen.getByRole("table", { name: copy.productsRose })).toBeTruthy();
    expect(screen.getByRole("table", { name: copy.categoriesFell })).toBeTruthy();
    expect(screen.queryByRole("table", { name: copy.categoriesRose })).toBeNull();
    expect(screen.getByText(copy.notInLines)).toBeTruthy();
    expect(screen.queryByText(copy.withoutProduct)).toBeNull();
    expect(screen.getByText(copy.till)).toBeTruthy();
    expect(screen.getByText(copy.limits)).toBeTruthy();
  });

  test("parts that point opposite ways are each worded by their own sign", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(
      ok(
        change({
          currencies: [
            currency({
              change: "100.0000",
              changeRatio: "0.0250",
              split: { receiptsPart: "-800.0000", basketPart: "900.0000" },
            }),
          ],
        }),
      ),
    );
    mountInsights(RANGE, pathsFor("owner"));
    const panel = await openPanel();
    await screen.findByRole("table", { name: copy.summary });
    expect(text(panel)).toMatch(
      /Fewer receipts lowered sales by 800\.00.*, and a bigger average receipt raised them by 900\.00/,
    );
  });

  test.each([
    ["no_sales_in_a_period", copy.noSales],
    ["too_few_receipts", copy.tooFew],
    ["no_notable_change", copy.noNotable],
  ] as const)("verdict %s says why nothing is split", async (verdict, words) => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(
      ok(change({ currencies: [currency({ verdict, split: null })] })),
    );
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByText(words)).toBeTruthy();
  });

  test("too short a history, and no sales at all, show no table", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(ok(change({ comparable: false, currencies: [] })));
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByText(copy.shortHistory)).toBeTruthy();
    expect(screen.queryByRole("table", { name: copy.summary })).toBeNull();
    cleanup();
    // Only the 28-day answer can suggest the shorter period.
    consoleGetSalesChange.mockResolvedValue(
      ok(change({ comparable: false, currencies: [], periodDays: 28 })),
    );
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByText(new RegExp(copy.tryShorter))).toBeTruthy();
    cleanup();
    consoleGetSalesChange.mockResolvedValue(ok(change({ currencies: [] })));
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByText(copy.noSalesAtAll)).toBeTruthy();
  });

  test("404 says unavailable; 503 shows the request id and reads again", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValueOnce({ status: 404, error: {} });
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByText(copy.unavailable)).toBeTruthy();
    cleanup();
    consoleGetSalesChange.mockResolvedValueOnce({
      status: 503,
      error: { error: { code: "system_failure", request_id: "req-5" } },
    });
    consoleGetSalesChange.mockResolvedValueOnce(ok(change()));
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    await screen.findByText("req-5");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table", { name: copy.summary })).toBeTruthy();
  });

  test("429 waits and offers a retry", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue({ status: 429, error: {} });
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("table", { name: copy.summary })).toBeNull();
  });

  test("two currencies are told apart and never added", async () => {
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(
      ok(change({ currencies: [currency(), currency({ currencyCode: "USD" })] })),
    );
    mountInsights(RANGE, pathsFor("owner"));
    await openPanel();
    expect(await screen.findByRole("table", { name: `${copy.summary} (EGP)` })).toBeTruthy();
    expect(screen.getByRole("table", { name: `${copy.summary} (USD)` })).toBeTruthy();
  });

  test("in Arabic, each part is worded by its sign and «now» comes first", async () => {
    setLocale("ar");
    const ar = salesChangeCopyFor("ar");
    consoleGetSalesByStore.mockResolvedValue(on());
    consoleGetSalesChange.mockResolvedValue(ok(change()));
    mountInsights(RANGE, pathsFor("owner"));
    fireEvent.click(await screen.findByRole("button", { name: ar.open }));
    const fell = await screen.findByRole("table", { name: ar.productsFell });
    expect(text(within(fell).getByRole("row", { name: /Milk/ }))).toContain("30 / 80 وحدة");
    const panel = screen.getByRole("region", { name: new RegExp(ar.title.replace("؟", "")) });
    expect(text(panel)).toMatch(/قلّة الإيصالات خفضت المبيعات.*صِغَر متوسط الإيصال خفضها/);
  });

  test("Arabic has a sentence for every slot the English one has", () => {
    const ar = salesChangeCopyFor("ar");
    const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of ["ranges", "headlineDown", "headlineUp", "headlineFlat"] as const) {
      expect(slots(ar[key]), key).toEqual(slots(copy[key]));
    }
    for (const part of ["splitReceipts", "splitBasket"] as const) {
      for (const way of ["down", "up", "flat"] as const) {
        expect(slots(ar[part][way]), `${part}.${way}`).toEqual(slots(copy[part][way]));
      }
    }
  });
});
