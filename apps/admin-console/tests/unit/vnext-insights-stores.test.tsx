import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createQueryClient } from "@/lib/query";
import { insightsCopyFor } from "@/next/insights/copy";
import { buildQuery, defaultParams } from "@/sales-core/storeLogic";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAADI, NASR, failure, maadi, report, zamalek } from "./sales-by-store-fixtures";
import { CAIRO_SCOPE, mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RT-1782 (RT-1748 I2) Insights › Sales by store: the classic read and query, the URL as the state
 * (presets, compare, currency), every state (scope too large with no retry, 429/5xx with a retry,
 * a final error without), empty and not-rankable scopes, the active store never filtering it, the Ask
 * slot only when entitled, and ranking ↔ exact-figures parity with nothing calculated.
 */
const consoleGetSalesByStore = vi.fn();
vi.mock("@/lib/sales-by-store-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sales-by-store-queries")>()),
  consoleGetSalesByStore: (...a: unknown[]) => consoleGetSalesByStore(...a),
}));
let role = "owner";
let activeStoreId: string | null = null;
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const c = insightsCopyFor("en");
const RANGE = "/next/insights/stores?from=2026-10-21&to=2026-10-23";
const ok = (data: unknown) => ({ status: 200, data });
const where = () => screen.getByTestId("where").textContent ?? "";
const rankTable = () => screen.findByRole("table", { name: /Store ranking/ });

beforeEach(() => {
  role = "owner";
  activeStoreId = null;
  consoleGetSalesByStore.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Insights › Sales by store", () => {
  test("one read with the classic query; the default is the last 10 days, previous period", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights("/next/insights/stores", pathsFor("owner"));
    await rankTable();
    expect(consoleGetSalesByStore).toHaveBeenCalledTimes(1);
    expect(consoleGetSalesByStore).toHaveBeenCalledWith(buildQuery(defaultParams(["UTC"])));
  });

  test("the active store does not filter it: the same scope-wide query", async () => {
    activeStoreId = MAADI;
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(MAADI));
    await rankTable();
    expect(consoleGetSalesByStore).toHaveBeenCalledWith({
      from: "2026-10-21",
      to: "2026-10-23",
      currency: "EGP",
      compare: "previous_period",
    });
    expect(screen.getByText(c.storesScopeNote)).toBeTruthy();
  });

  test("currency and compare write the URL (classic names) and are one new read each", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("owner"));
    await rankTable();
    fireEvent.change(screen.getByLabelText("Ranking currency"), { target: { value: "USD" } });
    await waitFor(() => expect(where()).toContain("currency=USD"));
    await waitFor(() => expect(consoleGetSalesByStore).toHaveBeenCalledTimes(2));
    expect(consoleGetSalesByStore).toHaveBeenLastCalledWith(
      expect.objectContaining({ currency: "USD", compare: "previous_period" }),
    );
    fireEvent.click(screen.getByLabelText("Compare with the previous equal period"));
    await waitFor(() => expect(where()).toContain("compare=none"));
    await waitFor(() => expect(consoleGetSalesByStore).toHaveBeenCalledTimes(3));
    expect(consoleGetSalesByStore).toHaveBeenLastCalledWith(
      expect.objectContaining({ currency: "USD", compare: "none" }),
    );
  });

  test("a preset keeps currency and compare in the URL", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(`${RANGE}&currency=USD&compare=none`, pathsFor("owner"));
    await rankTable();
    fireEvent.click(screen.getByRole("button", { name: c.last7 }));
    await waitFor(() =>
      expect(where()).toBe(
        "/next/insights/stores?from=2026-10-17&to=2026-10-23&currency=USD&compare=none",
      ),
    );
  });

  test("a 32-day period shows the field message and sends nothing", async () => {
    mountInsights("/next/insights/stores?from=2026-09-01&to=2026-10-23", pathsFor("owner"));
    await screen.findByText(/Narrow the range/);
    expect(consoleGetSalesByStore).not.toHaveBeenCalled();
  });

  test("ranking ↔ exact figures: each rank, amount and share is served text, footer is rangeTotals", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("owner"));
    const rank = await rankTable();
    const rows = within(rank)
      .getAllByRole("row")
      .slice(1)
      .filter((r) => !r.classList.contains("d-ins-subrow"));
    expect(within(rank).getByText("Stores with no sales in this currency")).toBeTruthy();
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^1Maadi Branch.*512,640\.25.*34\.63%.*486,210\.40.*\+5\.44%.*1,388$/),
      expect.stringMatching(
        /^2Nasr City Branch.*431,905\.50.*29\.18%.*389,870\.10.*−10\.77%.*1,162$/,
      ),
      expect.stringMatching(/^—Not availableZamalek Branch.*Inactive.*No received sales/),
    ]);
    const figures = screen.getByRole("table", { name: /Received sales, returns and voids/ });
    const foot = figures.querySelector("tfoot") as HTMLElement;
    expect(foot.textContent).toContain("2,550");
    expect(foot.textContent).toContain("944,545.75");
    // The scope total is the served one, not a sum of the rows.
    expect(foot.textContent).not.toContain("944,545.7500");
  });

  test("picking a store shows its panel; the matrix marks a running day and a best day", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("owner"));
    await rankTable();
    const panel = screen.getByRole("region", { name: "Selected store details" });
    expect(within(panel).getByRole("heading", { name: /Maadi Branch/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Nasr City Branch/ }));
    expect(within(panel).getByRole("heading", { name: /Nasr City Branch/ })).toBeTruthy();
    expect(within(panel).getByText("Selected store · Rank 2")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Nasr City Branch/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    const matrix = screen.getByRole("table", { name: /each business day/ });
    expect(within(matrix).getAllByText("Best day").length).toBe(2);
    expect(within(matrix).getAllByText(/so far/).length).toBeGreaterThan(0);
    expect(within(panel).getByRole("link", { name: "Store details" }).getAttribute("href")).toBe(
      `/stores/${NASR}`,
    );
  });

  test("no comparison: no previous column and the context says so", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report({ compare: "none" })));
    mountInsights(`${RANGE}&compare=none`, pathsFor("owner"));
    const rank = await rankTable();
    expect(within(rank).queryByText(/Previous period/)).toBeNull();
    expect(screen.getByText(/No comparison with the previous period/)).toBeTruthy();
  });

  test("not rankable and all-unranked notes; empty scope", async () => {
    consoleGetSalesByStore.mockResolvedValueOnce(ok(report({ stores: [maadi()] })));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText(/there is no ranking/);
    cleanup();
    consoleGetSalesByStore.mockResolvedValueOnce(
      ok(report({ stores: [zamalek(), zamalek({ storeRef: NASR, storeName: "Nasr" })] })),
    );
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText(/every store is unranked/);
    cleanup();
    consoleGetSalesByStore.mockResolvedValueOnce(ok(report({ stores: [] })));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText("There are no stores in your scope.");
  });

  test("scope too large: the notice, no retry", async () => {
    consoleGetSalesByStore.mockResolvedValue(failure(400, "scope_too_large"));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText(/larger than the report can rank/);
    expect(screen.queryByRole("button", { name: c.retry })).toBeNull();
  });

  test("5xx: request id and a retry that reads again; 429: retry; final 501: no retry", async () => {
    consoleGetSalesByStore.mockResolvedValueOnce(failure(503, "system_failure", "req-9"));
    consoleGetSalesByStore.mockResolvedValueOnce(ok(report()));
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText("req-9");
    fireEvent.click(screen.getByRole("button", { name: c.retry }));
    await rankTable();
    expect(consoleGetSalesByStore).toHaveBeenCalledTimes(2);
    cleanup();
    consoleGetSalesByStore.mockResolvedValueOnce({ status: 429, error: {} });
    mountInsights(RANGE, pathsFor("owner"), undefined, createQueryClient());
    await screen.findByText(c.rateLimitedBody);
    expect(screen.getByRole("button", { name: c.retry })).toBeTruthy();
    cleanup();
    consoleGetSalesByStore.mockResolvedValueOnce(failure(501, "not_implemented"));
    mountInsights(RANGE, pathsFor("owner"), undefined, createQueryClient());
    await screen.findByText(new RegExp(c.failed));
    expect(screen.queryByRole("button", { name: c.retry })).toBeNull();
  });

  test("404 is the non-disclosing no-access line; 400 field lands at To", async () => {
    consoleGetSalesByStore.mockResolvedValueOnce({ status: 404, error: {} });
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByText(c.viewNoAccess);
    cleanup();
    consoleGetSalesByStore.mockResolvedValueOnce(failure(400, "validation_failed"));
    mountInsights(RANGE, pathsFor("owner"), undefined, createQueryClient());
    await screen.findByText(/The server refused this request/);
  });

  test("Ask slot: shown when the mount renders, absent when the adapter has none", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("owner"), undefined, createQueryClient(), <p>ask-mount</p>);
    await rankTable();
    expect(screen.getByRole("region", { name: c.askLabel }).textContent).toBe("ask-mount");
    cleanup();
    mountInsights(RANGE, pathsFor("owner"));
    await rankTable();
    expect(screen.queryByRole("region", { name: c.askLabel })).toBeNull();
  });

  test("Ask slot: a mount that renders nothing leaves an empty card the stylesheet hides", async () => {
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    const Nothing = () => null;
    mountInsights(RANGE, pathsFor("owner"), undefined, createQueryClient(), <Nothing />);
    await rankTable();
    expect(screen.getByRole("region", { name: c.askLabel }).childElementCount).toBe(0);
    const css = readFileSync(join(__dirname, "../../src/next/insights/insights.css"), "utf8");
    expect(css).toMatch(/\.d-sales-ask:empty\s*\{\s*display:\s*none;/);
  });

  test("store_manager: the tab is there and the read is the same (the server narrows it)", async () => {
    role = "store_manager";
    consoleGetSalesByStore.mockResolvedValue(ok(report()));
    mountInsights(RANGE, pathsFor("store_manager", "specific"));
    await rankTable();
    expect(screen.getByRole("link", { name: c.tStores })).toBeTruthy();
  });

  test("a role without the classic gate gets no tab and no read", async () => {
    const allowed = new Set(pathsFor("owner"));
    allowed.delete("/sales-by-store");
    mountInsights(RANGE, allowed);
    await screen.findByText(c.viewNoAccess);
    expect(screen.queryByRole("link", { name: c.tStores })).toBeNull();
    await act(async () => {});
    expect(consoleGetSalesByStore).not.toHaveBeenCalled();
  });
});
