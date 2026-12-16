import { tFor } from "@/i18n";
import { setLocale } from "@/i18n/locale";
import type {
  CashierExceptionSummary,
  ExceptionRate,
  OperatorExceptions,
  StoreMedian,
} from "@/lib/cashier-exceptions-queries";
import { createQueryClient } from "@/lib/query";
import { cardsFor } from "@/next/insights/catalog";
import { insightsCopyFor } from "@/next/insights/copy";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO_SCOPE, mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RT-1838 Insights › Cashier exceptions: gated by the `/cashier-exceptions` navigator entry (owner,
 * tenant_admin, store_manager); one read with the URL's period and the active store; rows in the
 * server's order (never ranked); every rate with its numerator, denominator and the store median; a
 * null rate in words ("Too few sales"), never 0%; the reason-to-look notice and every gap always
 * shown; people named from the people read, else a neutral "User …id"; Load more follows
 * `nextCursor`; 404, 429, 5xx and 400 states; the drill-down only where Sales opens.
 */
const consoleGetCashierExceptionSummary = vi.fn();
vi.mock("@/lib/cashier-exceptions-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cashier-exceptions-queries")>()),
  consoleGetCashierExceptionSummary: (...a: unknown[]) => consoleGetCashierExceptionSummary(...a),
}));
let people = new Map<string, string>();
const peopleAsked = vi.fn();
vi.mock("@/lib/usePeopleNames", () => ({
  usePeopleNames: (ids: readonly string[]) => {
    peopleAsked(ids);
    return people;
  },
}));
let role = "owner";
let activeStoreId: string | null = null;
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const c = insightsCopyFor("en");
const en = tFor("en");
const PATH = "/next/insights/cashier-exceptions";
const RANGE = `${PATH}?from=2026-10-16&to=2026-10-23`;
const S1 = "0195a3c4-0000-7000-8000-0000000c5001";
const U1 = "0195a3c4-0000-7000-8000-00000000e001";
const U2 = "0195a3c4-0000-7000-8000-00000000e002";
const REQ = "0195a3c4-0000-7000-8000-00000000f00d";
const ok = (data: unknown) => ({ status: 200, data });

const shown = (n: number, d: number, r: string): ExceptionRate => ({
  numerator: n,
  denominator: d,
  rate: r,
  state: "ok",
});
const hidden = (n: number, d: number): ExceptionRate => ({
  numerator: n,
  denominator: d,
  rate: null,
  state: "insufficient_sample",
});
const median = (m: string | null): StoreMedian => ({ median: m, eligibleOperators: m ? 1 : 0 });

function operator(over: Partial<OperatorExceptions>): OperatorExceptions {
  return {
    storeRef: S1,
    operatorUserRef: U1,
    receivedSales: 240,
    voids: 12,
    returnsProcessed: 6,
    discountedSales: 3,
    manualDiscountLines: 4,
    managerApprovals: 0,
    forcedCloses: 1,
    shiftsClosed: 20,
    countedCloses: 20,
    closesWithVariance: 2,
    absVarianceByCurrency: [],
    sampleState: "ok",
    rates: {
      voids: shown(12, 240, "0.0500"),
      returnsProcessed: shown(6, 240, "0.0250"),
      discountedSales: shown(3, 240, "0.0125"),
      managerApprovals: shown(0, 240, "0.0000"),
      forcedCloses: shown(1, 20, "0.0500"),
      closesWithVariance: shown(2, 20, "0.1000"),
    },
    ...over,
  };
}

const BELOW = operator({
  operatorUserRef: U2,
  receivedSales: 12,
  sampleState: "insufficient_sample",
  rates: {
    voids: hidden(4, 12),
    returnsProcessed: hidden(0, 12),
    discountedSales: hidden(1, 12),
    managerApprovals: hidden(0, 12),
    forcedCloses: hidden(0, 0),
    closesWithVariance: hidden(0, 0),
  },
});

function summary(over: Partial<CashierExceptionSummary> = {}): CashierExceptionSummary {
  return {
    scope: "all_in_scope",
    storeRef: null,
    from: "2026-10-16",
    to: "2026-10-23",
    asOf: "2026-10-23T08:30:00Z",
    completeness: "received_only",
    sampleFloor: 30,
    gaps: ["unsynced_till_facts", "manual_discounts_provenance", "manager_approvals_provenance"],
    stores: [
      {
        storeRef: S1,
        storeTimezone: "Africa/Cairo",
        operatorCount: 2,
        eligibleOperators: 1,
        medians: {
          voids: median("0.0400"),
          returnsProcessed: median("0.0250"),
          discountedSales: median("0.0125"),
          managerApprovals: median(null),
          forcedCloses: median("0.0500"),
          closesWithVariance: median("0.1000"),
        },
      },
    ],
    operators: [operator({}), BELOW],
    nextCursor: null,
    ...over,
  };
}

const table = () => screen.findByRole("table", { name: en("cashierExceptions.table.caption") });

beforeEach(() => {
  role = "owner";
  activeStoreId = null;
  people = new Map([[U1, "Mona Adel"]]);
  peopleAsked.mockReset();
  consoleGetCashierExceptionSummary.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocale("en");
});

describe("gating", () => {
  for (const r of ["owner", "tenant_admin", "store_manager"]) {
    test(`${r}: the card, the tab and the view are offered`, async () => {
      role = r;
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).toContain("cashier-exceptions");
      consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary()));
      mountInsights(RANGE, pathsFor(r));
      expect(screen.getByRole("link", { name: c.tCashierExceptions })).toBeTruthy();
      await table();
      expect(consoleGetCashierExceptionSummary).toHaveBeenCalledTimes(1);
    });
  }

  for (const r of ["cashier", "store_staff"]) {
    test(`${r}: no card, no tab, no access and no read`, () => {
      role = r;
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).not.toContain("cashier-exceptions");
      mountInsights(PATH, pathsFor(r));
      expect(screen.queryByRole("link", { name: c.tCashierExceptions })).toBeNull();
      expect(screen.getByText(c.viewNoAccess)).toBeTruthy();
      expect(consoleGetCashierExceptionSummary).not.toHaveBeenCalled();
    });
  }

  test("the owner's home lists the card in the review group", () => {
    mountInsights("/next/insights", pathsFor("owner"));
    const card = document.querySelector('[data-card="cashier-exceptions"]') as HTMLElement;
    expect(within(card).getByRole("link", { name: en("cashierExceptions.title") })).toBeTruthy();
    expect(card.closest("section")?.querySelector("h2")?.textContent).toBe(c.gReview);
    expect(consoleGetCashierExceptionSummary).not.toHaveBeenCalled();
  });
});

describe("query", () => {
  test("the URL's period, no store for all stores; the active store when one is set", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"));
    await table();
    expect(consoleGetCashierExceptionSummary).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
    });
    cleanup();
    activeStoreId = S1;
    consoleGetCashierExceptionSummary.mockResolvedValue(
      ok(summary({ scope: "store", storeRef: S1 })),
    );
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(S1), createQueryClient());
    await table();
    expect(consoleGetCashierExceptionSummary).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
      store_id: S1,
    });
  });

  test("a period over 92 days is refused at To and nothing is read", () => {
    mountInsights(`${PATH}?from=2026-01-01&to=2026-04-03`, pathsFor("owner"));
    expect(screen.getByText(en("cashierExceptions.range.tooWide"))).toBeTruthy();
    expect(consoleGetCashierExceptionSummary).not.toHaveBeenCalled();
  });

  test("Load more follows nextCursor with the same period and keeps the rows", async () => {
    consoleGetCashierExceptionSummary
      .mockResolvedValueOnce(ok(summary({ operators: [operator({})], nextCursor: "c2" })))
      .mockResolvedValueOnce(ok(summary({ operators: [BELOW], nextCursor: null })));
    mountInsights(RANGE, pathsFor("owner"));
    const t1 = await table();
    expect(within(t1).getAllByRole("row")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: en("cashierExceptions.loadMore") }));
    await waitFor(() => expect(within(t1).getAllByRole("row")).toHaveLength(3));
    expect(consoleGetCashierExceptionSummary).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
      cursor: "c2",
    });
    expect(screen.queryByRole("button", { name: en("cashierExceptions.loadMore") })).toBeNull();
  });
});

describe("rows", () => {
  test("server order, rates with numerator / denominator and the store median, nothing ranked", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"));
    const t1 = await table();
    const rows = within(t1).getAllByRole("row").slice(1);
    expect(rows[0].textContent).toContain("Mona Adel");
    expect(rows[1].textContent).toContain("User");
    const first = within(rows[0]);
    const voids = rows[0].querySelectorAll("td")[0];
    expect(voids.querySelector(".d-cx-rate")?.textContent).toBe("5.00%");
    expect(voids.querySelector(".d-cx-rate")?.getAttribute("dir")).toBe("ltr");
    expect(voids.textContent).toContain("12 / 240");
    expect(voids.textContent).toContain(en("cashierExceptions.cell.median", { value: "4.00%" }));
    expect(first.getAllByText(en("cashierExceptions.cell.noMedian"))).toHaveLength(1);
    expect(rows[0].textContent).toContain(en("cashierExceptions.person.sales", { count: "240" }));
    expect(t1.textContent).not.toMatch(/rank|score|#1/i);
  });

  test("below the floor: every rate is 'Too few sales', never 0%, counts still given", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary({ operators: [BELOW] })));
    mountInsights(RANGE, pathsFor("owner"));
    const t1 = await table();
    const row = within(t1).getAllByRole("row")[1];
    expect(within(row).getAllByText(en("cashierExceptions.cell.tooFew"))).toHaveLength(6);
    expect(row.querySelector(".d-cx-rate")).toBeNull();
    expect(within(row).getByText("4 / 12")).toBeTruthy();
    expect(row.textContent).toContain(en("cashierExceptions.person.belowFloor", { floor: "30" }));
  });

  test("an unnamed person is a neutral short id, never blank", async () => {
    people = new Map();
    consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary({ operators: [BELOW] })));
    mountInsights(RANGE, pathsFor("owner"));
    const t1 = await table();
    const head = within(t1).getAllByRole("rowheader")[0];
    expect(head.textContent).toMatch(/^User \S+/);
    expect(peopleAsked).toHaveBeenLastCalledWith([U2]);
  });

  test("the drill-down opens that cashier's receipts only where Sales opens", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary({ operators: [operator({})] })));
    mountInsights(RANGE, pathsFor("owner"));
    const t1 = await table();
    const link = within(t1).getByRole("link", {
      name: new RegExp(`^${en("cashierExceptions.person.drill")}`),
    });
    expect(link.getAttribute("href")).toBe(
      `/next/sales/receipts?store=${S1}&date=2026-10-23&operator=${U1}`,
    );
    cleanup();
    const noSales = pathsFor("owner");
    noSales.delete("/sales");
    mountInsights(RANGE, noSales, undefined, createQueryClient());
    const t2 = await table();
    expect(within(t2).queryByRole("link")).toBeNull();
  });
});

describe("notice and states", () => {
  test("the reason-to-look notice and every gap show before and after the read", async () => {
    let resolve: (v: unknown) => void = () => {};
    consoleGetCashierExceptionSummary.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    mountInsights(RANGE, pathsFor("owner"));
    for (const key of [
      "cashierExceptions.notice.look",
      "cashierExceptions.notice.noRank",
      "cashierExceptions.gap.unsynced",
      "cashierExceptions.gap.discounts",
      "cashierExceptions.gap.approvals",
    ] as const) {
      expect(screen.getByText(en(key))).toBeTruthy();
    }
    await act(async () => resolve(ok(summary({ gaps: ["unsynced_till_facts"] }))));
    await table();
    expect(screen.getByText(en("cashierExceptions.gap.unsynced"))).toBeTruthy();
    expect(screen.queryByText(en("cashierExceptions.gap.discounts"))).toBeNull();
    expect(screen.getByText(en("cashierExceptions.notice.look"))).toBeTruthy();
  });

  test("empty", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary({ operators: [], stores: [] })));
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashierExceptions.empty.title"))).toBeTruthy();
  });

  test("404 is non-disclosing with no retry and no server words", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue({
      status: 404,
      error: { error: { code: "not_found", message: "store 123 outside scope" } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashierExceptions.error.notFound"))).toBeTruthy();
    expect(screen.queryByText(/outside scope/)).toBeNull();
    expect(screen.queryByRole("button", { name: c.retry })).toBeNull();
  });

  test("429 says how long to wait and offers a retry", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue({ status: 429, retryAfter: 20 });
    mountInsights(RANGE, pathsFor("owner"));
    expect(
      await screen.findByText(en("inventory.error.rateLimitedFor", { count: 20 })),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: c.retry })).toBeTruthy();
  });

  test("5xx shows the request id and a retry, never the server message", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue({
      status: 500,
      error: { error: { code: "system_failure", message: "db exploded", request_id: REQ } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashierExceptions.error.failed"))).toBeTruthy();
    expect(screen.getByText(REQ)).toBeTruthy();
    expect(screen.queryByText(/exploded/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: c.retry }));
    await waitFor(() => expect(consoleGetCashierExceptionSummary).toHaveBeenCalledTimes(2));
  });

  test("a 400 lands at the To field, not in the body", async () => {
    consoleGetCashierExceptionSummary.mockResolvedValue({ status: 400 });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashierExceptions.range.rejected"))).toBeTruthy();
    expect(screen.queryByText(en("cashierExceptions.error.failed"))).toBeNull();
  });
});

test("Arabic: the notice and the words for a hidden rate, right to left", async () => {
  setLocale("ar");
  const ar = tFor("ar");
  consoleGetCashierExceptionSummary.mockResolvedValue(ok(summary({ operators: [BELOW] })));
  mountInsights(RANGE, pathsFor("owner"));
  expect(screen.getByText(ar("cashierExceptions.notice.look"))).toBeTruthy();
  const t1 = await screen.findByRole("table", { name: ar("cashierExceptions.table.caption") });
  expect(within(t1).getAllByText(ar("cashierExceptions.cell.tooFew"))).toHaveLength(6);
});
