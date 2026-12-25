import type { SalesKpis } from "@/lib/metricRegistry";
import { createQueryClient } from "@/lib/query";
import { insightsCopyFor } from "@/next/insights/copy";
import { buildSummaryQuery } from "@/sales-core/dailyLogic";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ZERO_KPIS } from "./metric-claim-fixtures";
import { CAIRO, scopeSummary } from "./sales-daily-fixtures";
import { mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RT-1783 (RT-1748 I3) Insights › Posting by day: the classic read under its own key, one verdict per
 * day in words, `unknown` never joining another verdict, the served range totals, the request id on
 * a failure, and the classic gate (`/erp-connection`): a store manager gets no tab and no read.
 */
const consoleGetSalesSummary = vi.fn();
vi.mock("@/lib/sales-summary-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-summary-queries")>()),
  consoleGetSalesSummary: (...a: unknown[]) => consoleGetSalesSummary(...a),
}));
let role = "owner";
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const c = insightsCopyFor("en");
const RANGE = "/next/insights/posting?from=2026-10-16&to=2026-10-23";
const ok = (data: unknown) => ({ status: 200, data });
const cairo = { ref: CAIRO, timeZone: "Africa/Cairo", currentBusinessDate: "2026-10-23" };
const table = () => screen.findByRole("table", { name: "Posting by day" });
const rowOf = (t: HTMLElement, date: string) =>
  t.querySelector<HTMLElement>(`tr[data-date="${date}"]`) as HTMLElement;

function day(received: number, erpPosting: SalesKpis["erpPosting"]): SalesKpis {
  return {
    ...ZERO_KPIS,
    receivedSales: {
      count: received,
      byCurrency: [{ currencyCode: "EGP", count: received, total: "100.0000" }],
    },
    erpPosting,
  };
}

beforeEach(() => {
  role = "owner";
  consoleGetSalesSummary.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Insights › Posting by day", () => {
  test("one read with the classic query under the posting-health key", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    const client = createQueryClient();
    mountInsights(RANGE, pathsFor("owner"), undefined, client);
    await table();
    expect(consoleGetSalesSummary).toHaveBeenCalledTimes(1);
    const query = buildSummaryQuery({ from: "2026-10-16", to: "2026-10-23" }, null);
    expect(consoleGetSalesSummary).toHaveBeenCalledWith(query);
    expect(
      client.getQueryData(["sales-summary", "posting-health", "t1", null, query]),
    ).toBeTruthy();
  });

  test("verdicts in words; unknown never joins another verdict; footer is rangeTotals", async () => {
    consoleGetSalesSummary.mockResolvedValue(
      ok(
        scopeSummary([cairo], {
          days: {
            "2026-10-16": day(5, {
              posted: 5,
              pending: 0,
              failed: 0,
              unknown: 0,
              beforeBooksStart: 0,
            }),
            "2026-10-17": day(5, {
              posted: 3,
              pending: 0,
              failed: 0,
              unknown: 2,
              beforeBooksStart: 0,
            }),
            "2026-10-18": day(5, {
              posted: 3,
              pending: 1,
              failed: 1,
              unknown: 0,
              beforeBooksStart: 0,
            }),
            "2026-10-19": day(0, {
              posted: 0,
              pending: 0,
              failed: 0,
              unknown: 0,
              beforeBooksStart: 0,
            }),
          },
        }),
      ),
    );
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    expect(within(rowOf(t, "2026-10-16")).getByText("Fully posted")).toBeTruthy();
    expect(within(rowOf(t, "2026-10-17")).getByText("No posting rows")).toBeTruthy();
    expect(within(rowOf(t, "2026-10-18")).getByText("Needs attention")).toBeTruthy();
    expect(within(rowOf(t, "2026-10-19")).getByText("No sales")).toBeTruthy();
    expect(within(rowOf(t, "2026-10-23")).getByText("Running")).toBeTruthy();
    // The served range totals (RANGE_TOTALS erpPosting 70/3/1/3), never a sum of the rows.
    const foot = t.querySelector("tfoot") as HTMLElement;
    const cells = [...foot.querySelectorAll("td")].map((td) => td.textContent);
    expect(cells).toEqual(["70", "3", "1", "3", "—"]);
    expect(foot.textContent).toContain("Total so far");
    expect(screen.getByText(/Completed days with failed postings: 1/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /need/i }).getAttribute("href")).toBe(
      "/next/books/repair",
    );
  });

  test("sales from before the books start have a column only where there are any (RTV-92)", async () => {
    consoleGetSalesSummary.mockResolvedValue(
      ok(
        scopeSummary([cairo], {
          days: {
            "2026-10-16": day(5, {
              posted: 0,
              pending: 0,
              failed: 0,
              unknown: 0,
              beforeBooksStart: 5,
            }),
          },
        }),
      ),
    );
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    expect(within(t).getByRole("columnheader", { name: "Before the books start" })).toBeTruthy();
    const cells = [...rowOf(t, "2026-10-16").querySelectorAll("td")].map((td) => td.textContent);
    expect(cells).toEqual(["0", "0", "0", "0", "5", "Before the books start"]);
    cleanup();
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("owner"));
    expect(
      within(await table()).queryByRole("columnheader", { name: "Before the books start" }),
    ).toBeNull();
  });

  test("a day missing from the read is Unknown, never 0", async () => {
    const summary = scopeSummary([cairo]);
    summary.scopeTotals.days = summary.scopeTotals.days.filter(
      (d) => d.businessDate !== "2026-10-20",
    );
    consoleGetSalesSummary.mockResolvedValue(ok(summary));
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    const row = rowOf(t, "2026-10-20");
    expect(within(row).getAllByText("Unknown").length).toBeGreaterThanOrEqual(4);
  });

  test("a 503 shows the request id and Try again; a 32-day period sends nothing", async () => {
    consoleGetSalesSummary.mockResolvedValue({
      status: 503,
      error: { error: { code: "system_failure", message: "x", request_id: "req-p-1" } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText("req-p-1");
    expect(screen.getByRole("button", { name: c.retry })).toBeTruthy();
    cleanup();
    consoleGetSalesSummary.mockReset();
    mountInsights("/next/insights/posting?from=2026-09-01&to=2026-10-23", pathsFor("owner"));
    await screen.findByText(/Narrow the range/);
    await act(async () => {});
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });

  test("Apply writes the period to the URL", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("owner"));
    await table();
    fireEvent.click(screen.getByRole("button", { name: c.last10 }));
    expect(screen.getByTestId("where").textContent).toBe(
      "/next/insights/posting?from=2026-10-14&to=2026-10-23",
    );
  });

  for (const access of ["all", "specific"] as const) {
    test(`store_manager (${access} stores): no Posting tab, a direct URL shows no access, no read`, async () => {
      role = "store_manager";
      mountInsights(RANGE, pathsFor("store_manager", access));
      await screen.findByText(c.viewNoAccess);
      expect(screen.queryByRole("link", { name: c.tPosting })).toBeNull();
      await act(async () => {});
      expect(consoleGetSalesSummary).not.toHaveBeenCalled();
    });
  }

  test("404 is the no-access line; 429 has Try again", async () => {
    consoleGetSalesSummary.mockResolvedValueOnce({ status: 404, error: {} });
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText(c.viewNoAccess);
    cleanup();
    consoleGetSalesSummary.mockResolvedValueOnce({ status: 429, error: {} });
    mountInsights(RANGE, pathsFor("owner"), undefined, createQueryClient());
    await screen.findByText(c.rateLimitedBody);
    expect(screen.getByRole("button", { name: c.retry })).toBeTruthy();
  });

  test("tenant_admin sees the tab", async () => {
    role = "tenant_admin";
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("tenant_admin"));
    await table();
    expect(screen.getByRole("link", { name: c.tPosting })).toBeTruthy();
  });
});
