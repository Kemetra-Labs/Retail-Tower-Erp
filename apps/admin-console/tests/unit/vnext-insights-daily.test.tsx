import { createQueryClient } from "@/lib/query";
import { insightsCopyFor } from "@/next/insights/copy";
import { buildCsv } from "@/sales-core/csvExport";
import { buildSummaryQuery, reportModel } from "@/sales-core/dailyLogic";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO, EGP_USD_DAY, scopeSummary, storeSummary, zeroDays } from "./sales-daily-fixtures";
import { CAIRO_SCOPE, TENANT, mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RT-1781 (RT-1748 I1) Insights › Sales by day: the classic read and query (AC b), every state with
 * the request id and a retry only where it can help (AC c), the URL as the state (AC f), unknown never
 * 0, totals as served, the chart after its table (AC e) and CSV parity with the classic export.
 */
const consoleGetSalesSummary = vi.fn();
vi.mock("@/lib/sales-summary-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-summary-queries")>()),
  consoleGetSalesSummary: (...a: unknown[]) => consoleGetSalesSummary(...a),
}));
let role = "owner";
let activeStoreId: string | null = null;
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const downloadCsv = vi.fn();
vi.mock("@/sales-core/downloadCsv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/downloadCsv")>()),
  downloadCsv: (...a: unknown[]) => downloadCsv(...a),
}));

const c = insightsCopyFor("en");
const RANGE = "/next/insights/daily?from=2026-10-16&to=2026-10-23";
const ok = (data: unknown) => ({ status: 200, data });
const failure = (status: number, code: string) => ({
  status,
  error: { error: { code, message: "x", request_id: "req-0190-e821" } },
});
const cairo = { ref: CAIRO, timeZone: "Africa/Cairo", currentBusinessDate: "2026-10-23" };

beforeEach(() => {
  role = "owner";
  activeStoreId = null;
  consoleGetSalesSummary.mockReset();
  downloadCsv.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Insights › Sales by day", () => {
  test("AC b: one read with the classic query for the whole scope", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByRole("table", { name: c.moneyTitle });
    expect(consoleGetSalesSummary).toHaveBeenCalledTimes(1);
    expect(consoleGetSalesSummary).toHaveBeenCalledWith(
      buildSummaryQuery({ from: "2026-10-16", to: "2026-10-23" }, null),
    );
  });

  test("AC b: one store in scope sends its store id", async () => {
    activeStoreId = CAIRO;
    consoleGetSalesSummary.mockResolvedValue(ok(storeSummary(cairo)));
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(CAIRO));
    await screen.findByRole("table", { name: c.moneyTitle });
    expect(consoleGetSalesSummary).toHaveBeenCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
      store_id: CAIRO,
    });
    // The day panel links to that store's receipts for the day.
    expect(
      document.querySelector(`a[href*="/next/sales/receipts?date="][href*="${CAIRO}"]`),
    ).toBeTruthy();
  });

  test("with no period in the URL the default week to today is read", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights("/next/insights/daily", pathsFor("owner"));
    await waitFor(() => expect(consoleGetSalesSummary).toHaveBeenCalledTimes(1));
    expect(consoleGetSalesSummary.mock.calls[0][0]).toMatchObject({
      from: "2026-10-16",
      to: "2026-10-23",
    });
  });

  test("a 32-day period from the URL shows the field message and sends nothing", async () => {
    mountInsights("/next/insights/daily?from=2026-09-01&to=2026-10-02", pathsFor("owner"));
    await waitFor(() => expect(document.querySelector(".d-field .err")?.textContent).toMatch(/31/));
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });

  test("Apply with a reversed period sends nothing; a valid one writes the URL", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByRole("table", { name: c.moneyTitle });
    const from = screen.getByLabelText(c.from);
    fireEvent.change(from, { target: { value: "2026-10-25" } });
    fireEvent.click(screen.getByRole("button", { name: c.apply }));
    expect(consoleGetSalesSummary).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("where").textContent).toBe(RANGE);
    fireEvent.change(from, { target: { value: "2026-10-20" } });
    fireEvent.click(screen.getByRole("button", { name: c.apply }));
    expect(screen.getByTestId("where").textContent).toBe(
      "/next/insights/daily?from=2026-10-20&to=2026-10-23",
    );
  });

  test("a preset writes its period to the URL", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByRole("table", { name: c.moneyTitle });
    fireEvent.click(screen.getByRole("button", { name: c.last10 }));
    expect(screen.getByTestId("where").textContent).toBe(
      "/next/insights/daily?from=2026-10-14&to=2026-10-23",
    );
    fireEvent.click(screen.getByRole("button", { name: c.thisMonth }));
    expect(screen.getByTestId("where").textContent).toBe(
      "/next/insights/daily?from=2026-10-01&to=2026-10-23",
    );
  });

  test("a day the read lacks is Unknown, never 0; the footer is the served range total", async () => {
    const summary = storeSummary(cairo);
    const days = zeroDays("2026-10-16", "2026-10-23", { "2026-10-20": EGP_USD_DAY }).filter(
      (d) => d.businessDate !== "2026-10-18",
    );
    summary.stores[0].days = days;
    activeStoreId = CAIRO;
    consoleGetSalesSummary.mockResolvedValue(ok(summary));
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(CAIRO));
    const table = await screen.findByRole("table", { name: c.moneyTitle });
    const missing = table.querySelector('tr[data-date="2026-10-18"]') as HTMLElement;
    expect(within(missing).getAllByText("Unknown").length).toBeGreaterThan(0);
    const foot = table.querySelector("tfoot") as HTMLElement;
    // RANGE_TOTALS: 77 receipts, 9,999.25 EGP: a sum of the rows would differ.
    expect(foot.textContent).toContain("77");
    expect(foot.textContent).toContain("9,999.25");
  });

  test("AC e: the money table comes before the chart and its only control", async () => {
    activeStoreId = CAIRO;
    consoleGetSalesSummary.mockResolvedValue(
      ok(storeSummary(cairo, undefined, { "2026-10-20": EGP_USD_DAY })),
    );
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(CAIRO));
    const table = await screen.findByRole("table", { name: c.moneyTitle });
    const chart = document.querySelector(".d-ins-chart") as HTMLElement;
    const pick = screen.getByLabelText(c.chartCurrency);
    expect(table.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chart.contains(pick)).toBe(true);
    expect(chart.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(chart.querySelectorAll("a, button, [tabindex]")).toHaveLength(0);
  });

  test.each([
    ["owner", true],
    ["tenant_admin", true],
    ["store_manager", false],
  ])("%s: system detail %s in the tables and the CSV equals the classic export", async (r, sys) => {
    role = r;
    const summary = scopeSummary([cairo], { days: { "2026-10-20": EGP_USD_DAY } });
    consoleGetSalesSummary.mockResolvedValue(ok(summary));
    mountInsights(RANGE, pathsFor(r));
    await screen.findByRole("table", { name: c.moneyTitle });
    expect(screen.queryByRole("table", { name: c.statusTitle }) !== null).toBe(sys);
    expect(screen.queryByRole("table", { name: c.shiftsTitle }) !== null).toBe(!sys);
    fireEvent.click(screen.getByRole("button", { name: c.export }));
    expect(downloadCsv).toHaveBeenCalledWith(
      "sales-daily_2026-10-16_2026-10-23.csv",
      buildCsv(reportModel(summary), { locale: "en", storeName: null, includeSystemDetail: sys }),
    );
    // D10 (moved from the retired classic page's test, RT-1750): the CSV's own columns.
    const csv = String(downloadCsv.mock.calls.at(-1)?.[1] ?? "");
    expect(csv.includes("sync_captured")).toBe(sys);
    expect(csv.includes("erp_posted")).toBe(sys);
    expect(csv).toContain("shift_closes_count");
  });

  test.each([
    [500, "internal_error", true],
    [503, "service_unavailable", true],
    [501, "not_implemented", false],
  ])(
    "%s: the error and its request id; Try again only when retryable",
    async (status, code, retry) => {
      consoleGetSalesSummary.mockResolvedValue(failure(status, code));
      mountInsights(RANGE, pathsFor("owner"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(c.failed);
      expect(alert.textContent).toContain("req-0190-e821");
      const button = within(alert).queryByRole("button", { name: c.retry });
      expect(button !== null).toBe(retry);
      if (!button) return;
      consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
      fireEvent.click(button);
      await screen.findByRole("table", { name: c.moneyTitle });
      expect(consoleGetSalesSummary).toHaveBeenCalledTimes(2);
    },
  );

  test("AC b: the read is cached under the classic key", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    const qc = createQueryClient();
    mountInsights(RANGE, pathsFor("owner"), TENANT, qc);
    await screen.findByRole("table", { name: c.moneyTitle });
    const keys = qc
      .getQueryCache()
      .findAll()
      .map((q) => q.queryKey);
    expect(keys).toContainEqual([
      "sales-summary",
      "daily",
      "t1",
      null,
      buildSummaryQuery({ from: "2026-10-16", to: "2026-10-23" }, null),
    ]);
  });

  test("a final or undocumented error has the request id and no retry", async () => {
    consoleGetSalesSummary.mockResolvedValue(failure(401, "unauthorized"));
    mountInsights(RANGE, pathsFor("owner"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("req-0190-e821");
    expect(within(alert).queryByRole("button")).toBeNull();
  });

  test("429 says so and offers Try again", async () => {
    consoleGetSalesSummary.mockResolvedValue(failure(429, "rate_limited"));
    mountInsights(RANGE, pathsFor("owner"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(c.rateLimitedBody);
    expect(within(alert).getByRole("button", { name: c.retry })).toBeTruthy();
  });

  test("404 is the non-disclosing no-access line", async () => {
    consoleGetSalesSummary.mockResolvedValue(failure(404, "not_found"));
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(c.viewNoAccess)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("a server 400 lands at the To field, not in the body", async () => {
    consoleGetSalesSummary.mockResolvedValue(failure(400, "validation_failed"));
    mountInsights(RANGE, pathsFor("owner"));
    await waitFor(() => expect(document.querySelector(".d-field .err")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("the tenant scope reads with no store id", async () => {
    consoleGetSalesSummary.mockResolvedValue(ok(scopeSummary([cairo])));
    mountInsights(RANGE, pathsFor("owner"), TENANT);
    await screen.findByRole("table", { name: c.moneyTitle });
    expect(consoleGetSalesSummary.mock.calls[0][0]).not.toHaveProperty("store_id");
    expect(document.querySelector('a[href*="/next/sales/receipts"]')).toBeNull();
  });
});
