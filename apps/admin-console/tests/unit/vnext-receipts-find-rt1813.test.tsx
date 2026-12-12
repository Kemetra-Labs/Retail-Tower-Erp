import { ByDay } from "@/next/sales/ByDay";
import { ByStore } from "@/next/sales/ByStore";
import { Receipts } from "@/next/sales/Receipts";
import { salesCopyFor } from "@/next/sales/copy";
import { DEFAULT_COMPLETED_DAYS } from "@/sales-core/dailyLogic";
import { DEFAULT_STORE_DAYS } from "@/sales-core/storeLogic";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ZERO_KPIS } from "./metric-claim-fixtures";
import { CAIRO, storeSummary } from "./sales-daily-fixtures";

/**
 * RT-1813 (UX journey council F10, F11, F13, F14): finding a receipt. The page says it reads one
 * store when the header says all stores, a normal sale has a status, the number search says it reads
 * the chosen day, and the fixed-range empty state does not suggest another period.
 */
const STORE = "0190f000-0000-7000-8000-0000000005a1";
const ROW = {
  saleRef: "0190f000-0000-7000-8000-0000000007a1",
  storeRef: STORE,
  saleNumber: "R-0042",
  businessDate: "2026-12-10",
  occurredAt: "2026-12-10T10:00:00Z",
  device: { label: "Till 1" },
  operator: { displayName: "Mona" },
  currencyCode: "EGP",
  posTotal: "30.0000",
  syncStatus: "synced",
  voided: false,
  returnState: "none",
  erpPostingState: "posted",
};
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleList: () => ({
    rows: [ROW],
    isLoading: false,
    ended: true,
    hasMore: false,
    isFetchingNextPage: false,
    retry: () => {},
    loadMore: () => {},
  }),
}));

vi.mock("@/sales-core/useSalesDaily", () => ({
  useSalesDaily: () => {
    const summary = storeSummary({
      ref: CAIRO,
      timeZone: "Africa/Cairo",
      currentBusinessDate: "2026-10-23",
    });
    return {
      isLoading: false,
      retry: () => {},
      summary: {
        ...summary,
        stores: summary.stores.map((st) => ({ ...st, rangeTotals: ZERO_KPIS })),
        scopeTotals: { ...summary.scopeTotals, rangeTotals: ZERO_KPIS },
      },
    };
  },
}));
vi.mock("@/sales-core/useSalesByStore", () => ({
  useSalesByStore: () => ({
    isLoading: false,
    retry: () => {},
    report: {
      currency: "EGP",
      stores: [],
      rankable: false,
      compare: "none",
      rangeTotals: ZERO_KPIS,
    },
  }),
}));

afterEach(cleanup);

const SCOPE = { tenantId: "t1", tenantName: "T", activeStoreId: STORE, role: "owner" };
const TWO = [
  { id: STORE, name: "Lab Main Store" },
  { id: "0190f000-0000-7000-8000-0000000005a2", name: "Maadi" },
];

function mount(
  l: "ar" | "en",
  activeStoreId: string | null,
  stores: { id: string; name: string }[] = TWO,
  sys = false,
) {
  const c = salesCopyFor(l);
  render(
    <MemoryRouter initialEntries={[`/next/sales/receipts?store=${STORE}&date=2026-12-10`]}>
      <Receipts
        c={c}
        scope={{ tenantId: "t1", tenantName: "T", activeStoreId, role: "owner" }}
        sys={sys}
        stores={stores}
        storesState="ready"
        storesRetry={() => {}}
        today="2026-12-10"
        allowed={new Set()}
      />
    </MemoryRouter>,
  );
  return c;
}

describe.each(["ar", "en"] as const)("%s", (l) => {
  test("all stores in the header: the page says which one store it reads (F14)", () => {
    const c = mount(l, null);
    expect(screen.getByText(c.oneStoreNote("Lab Main Store"))).toBeTruthy();
  });

  test("only one store in scope: no note, nothing to tell apart", () => {
    const c = mount(l, null, [TWO[0]]);
    expect(screen.queryByText(c.oneStoreNote("Lab Main Store"))).toBeNull();
  });

  test("one store in the header: no note", () => {
    const c = mount(l, STORE);
    expect(screen.queryByText(c.oneStoreNote("Lab Main Store"))).toBeNull();
  });

  test("a sale with nothing to flag reads —, never an empty cell (F13)", () => {
    const c = mount(l, STORE);
    const said = screen.getByText(c.stateNormal);
    expect(said.className).toBe("d-sr");
    expect(said.closest("td")?.textContent).toContain("—");
  });

  test("the number field says it searches the chosen day (F10)", () => {
    const c = mount(l, STORE);
    const input = screen.getByPlaceholderText(c.searchLabel);
    const hint = screen.getByText(c.searchDayHint);
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
    // Outside the field's label, so it is not read as part of the field's name.
    expect(hint.closest("label")).toBeNull();
  });

  test("Sales by day, empty: names its fixed window, never another period (F11)", () => {
    const c = salesCopyFor(l);
    render(
      <MemoryRouter>
        <ByDay c={c} scope={SCOPE} sys={false} storeName={null} clock={0} />
      </MemoryRouter>,
    );
    const body = c.noSalesBody(DEFAULT_COMPLETED_DAYS);
    expect(screen.getByText(body)).toBeTruthy();
    expect(body).toMatch(l === "ar" ? /آخر 7 أيام/ : /last 7 days/);
    expect(body).not.toMatch(l === "ar" ? /جرّب فترة أخرى/ : /another period/);
  });

  test("Sales by store, empty: names its own window (F11)", () => {
    const c = salesCopyFor(l);
    render(
      <MemoryRouter>
        <ByStore c={c} scope={SCOPE} activeStoreId={null} receiptsDate="2026-12-10" clock={0} />
      </MemoryRouter>,
    );
    const body = c.noSalesBodyStores(DEFAULT_STORE_DAYS);
    expect(screen.getByText(body)).toBeTruthy();
    expect(body).toMatch(l === "ar" ? /آخر 10 أيام، منها اليوم/ : /last 10 days, including today/);
  });
});
