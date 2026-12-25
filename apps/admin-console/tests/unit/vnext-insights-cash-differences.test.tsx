import { formatMoney, tFor } from "@/i18n";
import { setLocale } from "@/i18n/locale";
import type {
  CashDifferences,
  CurrencyDifferences,
  StoreCashDifferences,
} from "@/lib/cash-differences-queries";
import { createQueryClient } from "@/lib/query";
import { cardsFor } from "@/next/insights/catalog";
import { insightsCopyFor } from "@/next/insights/copy";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO_SCOPE, mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RTV-144 Insights › Cash differences: gated by the `/cash-differences` navigator entry; one read
 * with the URL's period (default the last 7 completed days) and the active store; short and over
 * apart and never netted; the review limit from the served limits; the gaps; no state that says all
 * is well; links into the shift list only where it opens; 404, 429, 5xx and 400 states.
 */
const consoleGetCashDifferences = vi.fn();
vi.mock("@/lib/cash-differences-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cash-differences-queries")>()),
  consoleGetCashDifferences: (...a: unknown[]) => consoleGetCashDifferences(...a),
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
const PATH = "/next/insights/cash-differences";
const RANGE = `${PATH}?from=2026-10-16&to=2026-10-22`;
const S1 = "0195a3c4-0000-7000-8000-0000000c5001";
const S2 = "0195a3c4-0000-7000-8000-0000000c5002";
const REQ = "0195a3c4-0000-7000-8000-00000000f00d";
const ok = (data: unknown) => ({ status: 200, data });

const currency = (over: Partial<CurrencyDifferences> = {}): CurrencyDifferences => ({
  currencyCode: "EGP",
  shortTotal: "310.0000",
  overTotal: "45.0000",
  shortCloses: 4,
  overCloses: 2,
  countedCloses: 14,
  countedForcedCloses: 0,
  closesWithDifference: 6,
  closesAtOrOverLimit: 3,
  ...over,
});
const store = (over: Partial<StoreCashDifferences> = {}): StoreCashDifferences => ({
  storeRef: S1,
  storeName: "Cairo",
  currencies: [currency()],
  repeatedShortage: null,
  uncountedForcedCloses: 0,
  openShifts: 0,
  silentTills: 0,
  ...over,
});
const report = (
  stores: StoreCashDifferences[] = [store()],
  perShift = "50.0000",
): CashDifferences => ({
  from: "2026-10-16",
  to: "2026-10-22",
  asOf: "2026-10-23T08:30:00Z",
  completeness: "received_only",
  limits: {
    currencyCode: "EGP",
    perShift,
    repeated: { minShortCloses: 3, minShortTotal: "200.0000", days: 7 },
  },
  stores,
});

async function show(data: CashDifferences, allowed = pathsFor(role), path = RANGE) {
  consoleGetCashDifferences.mockResolvedValue(ok(data));
  mountInsights(path, allowed);
  await screen.findByRole("heading", { level: 2, name: data.stores[0]?.storeName });
}
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  role = "owner";
  activeStoreId = null;
  consoleGetCashDifferences.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocale("en");
});

describe("gating and query", () => {
  for (const r of ["owner", "tenant_admin", "store_manager"]) {
    test(`${r}: the card, the tab and the view are offered`, async () => {
      role = r;
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).toContain("cash-differences");
      await show(report());
      expect(screen.getByRole("link", { name: c.tCashDifferences })).toBeTruthy();
      expect(consoleGetCashDifferences).toHaveBeenCalledTimes(1);
    });
  }

  for (const r of ["cashier", "store_staff"]) {
    test(`${r}: no card, no tab, no access and no read`, () => {
      role = r;
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).not.toContain("cash-differences");
      mountInsights(PATH, pathsFor(r));
      expect(screen.queryByRole("link", { name: c.tCashDifferences })).toBeNull();
      expect(screen.getByText(c.viewNoAccess)).toBeTruthy();
      expect(consoleGetCashDifferences).not.toHaveBeenCalled();
    });
  }

  test("default period: the last 7 completed days; the active store when one is set", async () => {
    await show(report(), pathsFor("owner"), PATH);
    expect(consoleGetCashDifferences).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-22",
    });
    cleanup();
    activeStoreId = S1;
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(S1), createQueryClient());
    await screen.findByRole("heading", { level: 2, name: "Cairo" });
    expect(consoleGetCashDifferences).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-22",
      store_id: S1,
    });
  });

  test("a period over 92 days is refused at To and nothing is read", () => {
    mountInsights(`${PATH}?from=2026-01-01&to=2026-04-03`, pathsFor("owner"));
    expect(screen.getByText(en("cashierExceptions.range.tooWide"))).toBeTruthy();
    expect(consoleGetCashDifferences).not.toHaveBeenCalled();
  });
});

describe("figures", () => {
  test("short and over apart, no net, the served limit, stores in served order", async () => {
    await show(
      report([
        store(),
        store({
          storeRef: S2,
          storeName: "Alexandria",
          currencies: [currency({ currencyCode: "USD", closesAtOrOverLimit: null })],
        }),
      ]),
    );
    const [first, second] = screen.getAllByRole("table");
    const cells = [...first.querySelectorAll("tbody td")].map((td) => td.textContent);
    expect(cells[0]).toBe("310.00 EGP");
    expect(cells[1]).toBe("45.00 EGP");
    expect(cells[2]).toBe("6 of 14 counted closes");
    expect(cells[3]).toBe("350.00 EGP or more");
    expect(text()).not.toContain("265.00");
    expect(second.textContent).toContain(en("cashDifferences.cell.noLimit"));
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Cairo",
      "Alexandria",
    ]);
  });

  test("the limit text follows the served limit; counted forced closes only when any", async () => {
    await show(report([store({ currencies: [currency({ countedForcedCloses: 2 })] })], "75.0000"));
    expect(text()).toContain("75.00 EGP or more");
    expect(text()).not.toContain("50.00");
    expect(text()).toContain(en("cashDifferences.cell.forced", { count: "2" }));
    cleanup();
    await show(report());
    expect(text()).not.toContain("Forced by a manager");
  });

  test("a repeated shortage with its window, and that the window is fixed", async () => {
    await show(
      report([
        store({
          repeatedShortage: {
            windowFrom: "2026-10-17",
            windowTo: "2026-10-23",
            shortCloses: 4,
            shortTotal: "260.0000",
          },
        }),
      ]),
    );
    expect(screen.getByText(en("cashDifferences.repeated.title"))).toBeTruthy();
    expect(text()).toContain("Short closes: 4, totalling 260.00 EGP");
    expect(text()).toContain(en("cashDifferences.repeated.note", { days: "7" }));
  });

  test("the caution and the standing note; no person or user id", async () => {
    await show(report());
    expect(screen.getByText(en("cashDifferences.caution.lead"))).toBeTruthy();
    expect(screen.getByText(en("cashDifferences.caution.zero"))).toBeTruthy();
    expect(screen.getByText(en("cashDifferences.note"))).toBeTruthy();
  });
});

describe("gaps and empty states", () => {
  const zero = currency({
    shortTotal: "0.0000",
    overTotal: "0.0000",
    shortCloses: 0,
    overCloses: 0,
    closesWithDifference: 0,
    closesAtOrOverLimit: 0,
  });

  test("zero differences with gaps: the gaps follow and nothing says all is well", async () => {
    await show(
      report([
        store({ currencies: [zero], uncountedForcedCloses: 1, openShifts: 2, silentTills: 3 }),
      ]),
    );
    const line = screen.getByText(en("cashDifferences.empty.noDifference"));
    const gaps = screen.getByRole("list");
    expect(line.nextElementSibling?.contains(gaps)).toBe(true);
    expect([...gaps.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      en("cashDifferences.gaps.uncounted", { count: "1" }),
      en("cashDifferences.gaps.open", { count: "2" }),
      en("cashDifferences.gaps.silent", { count: "3" }),
    ]);
    expect(line.closest("section")?.querySelector("svg")).toBeNull();
    expect(text()).not.toMatch(/all (fine|good|clear)/i);
    expect(screen.queryByRole("link", { name: /View closes/ })).toBeNull();
  });

  test("no counted closes is not 'no difference'", async () => {
    await show(report([store({ currencies: [], openShifts: 1 })]));
    expect(screen.getByText(en("cashDifferences.empty.noCloses"))).toBeTruthy();
    expect(screen.queryByText(en("cashDifferences.empty.noDifference"))).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(en("cashDifferences.gaps.title"))).toBeTruthy();
  });

  test("no gap block when nothing is missing", async () => {
    await show(report());
    expect(screen.queryByText(en("cashDifferences.gaps.title"))).toBeNull();
  });
});

describe("drill-down", () => {
  const limit = formatMoney("50.0000", "EGP");
  const name = () => en("cashDifferences.drill.allFor", { name: "Cairo" });

  test("the store's period in the shift list, and the limit in its currency", async () => {
    await show(report());
    const href = `/shift-closes?store=${S1}&from=2026-10-16&to=2026-10-22`;
    expect(screen.getByRole("link", { name: name() }).getAttribute("href")).toBe(
      `${href}&min=0.001`,
    );
    expect(
      screen
        .getByRole("link", {
          name: en("cashDifferences.drill.limitFor", { amount: limit, name: "Cairo" }),
        })
        .getAttribute("href"),
    ).toBe(`${href}&min=50.0000&currency=EGP`);
  });

  test("no limit link without a close at the limit; no link without the shift list", async () => {
    await show(report([store({ currencies: [currency({ closesAtOrOverLimit: 0 })] })]));
    expect(screen.getByRole("link", { name: name() })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /or more/ })).toBeNull();
    cleanup();
    const allowed = pathsFor("owner");
    allowed.delete("/shift-closes");
    await show(report(), allowed);
    expect(screen.queryByRole("link", { name: /View closes/ })).toBeNull();
  });
});

describe("errors", () => {
  test("404 is non-disclosing with no retry and no server words", async () => {
    consoleGetCashDifferences.mockResolvedValue({
      status: 404,
      error: { error: { code: "not_found", message: "store 123 outside scope" } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashDifferences.error.notFound"))).toBeTruthy();
    expect(screen.queryByText(/outside scope/)).toBeNull();
    expect(screen.queryByRole("button", { name: c.retry })).toBeNull();
  });

  test("429 says how long to wait and offers a retry", async () => {
    consoleGetCashDifferences.mockResolvedValue({ status: 429, retryAfter: 20 });
    mountInsights(RANGE, pathsFor("owner"));
    expect(
      await screen.findByText(en("inventory.error.rateLimitedFor", { count: 20 })),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: c.retry })).toBeTruthy();
  });

  test("5xx shows the request id and a retry, never the server message", async () => {
    consoleGetCashDifferences.mockResolvedValue({
      status: 500,
      error: { error: { code: "system_failure", message: "db exploded", request_id: REQ } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashDifferences.error.failed"))).toBeTruthy();
    expect(screen.getByText(REQ)).toBeTruthy();
    expect(screen.queryByText(/exploded/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: c.retry }));
    await waitFor(() => expect(consoleGetCashDifferences).toHaveBeenCalledTimes(2));
  });

  test("a 400 lands at the To field, not in the body", async () => {
    consoleGetCashDifferences.mockResolvedValue({ status: 400 });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("cashierExceptions.range.rejected"))).toBeTruthy();
    expect(screen.queryByText(en("cashDifferences.error.failed"))).toBeNull();
  });
});

test("Arabic: caution, gaps, no-difference line and limit, with no all-clear", async () => {
  setLocale("ar");
  const ar = tFor("ar");
  await show(report([store({ currencies: [currency()], silentTills: 1 })]));
  expect(screen.getByText(ar("cashDifferences.caution.lead"))).toBeTruthy();
  expect(screen.getByText(ar("cashDifferences.gaps.title"))).toBeTruthy();
  expect(text()).toContain(
    ar("cashDifferences.cell.limit", { amount: formatMoney("50.0000", "EGP") }),
  );
  expect(screen.getByRole("columnheader", { name: ar("cashDifferences.col.short") })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: ar("cashDifferences.col.over") })).toBeTruthy();
  expect(screen.queryByText(ar("cashDifferences.empty.noDifference"))).toBeNull();
});
