import { INSIGHTS_CARDS, cardsFor } from "@/next/insights/catalog";
import { insightsCopyFor } from "@/next/insights/copy";
import { reportGroups } from "@/reports/reportsLogic";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RT-1781 (RT-1748 I1) the Insights home: each card carries exactly its classic screen's gate through
 * the shell's allowed paths (AC a), the home reads nothing, and a report view a role cannot open has
 * no tab and shows no access with no read sent.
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

afterEach(() => {
  cleanup();
  consoleGetSalesSummary.mockReset();
});

/** Each Insights card and the classic index item it stands for. */
const CLASSIC_ID: Readonly<Record<string, string>> = {
  daily: "daily-sales",
  stores: "sales-by-store",
  posting: "posting-health",
  repair: "sales-repair",
  shifts: "shift-variance",
  stock: "stock-discrepancies",
};

const ROLES = ["owner", "tenant_admin", "store_manager", "store_staff", "cashier"] as const;

/**
 * RT-1835 / RT-1838 / RTV-144 / RTV-156: cards with no classic screen, gated by their own navigator entry (see
 * vnext-insights-lost-demand and vnext-insights-cashier-exceptions).
 */
const VNEXT_ONLY = new Set(["lost-demand", "cashier-exceptions", "cash-differences", "day-close"]);

describe("Insights home cards follow the classic gates", () => {
  test("every card maps to one classic index item", () => {
    const classic = INSIGHTS_CARDS.filter((c) => !VNEXT_ONLY.has(c.id));
    expect(classic.map((c) => CLASSIC_ID[c.id])).not.toContain(undefined);
  });

  for (const r of ROLES) {
    for (const access of ["all", "specific"] as const) {
      test(`${r} (${access} stores) sees exactly the items the classic index opens`, () => {
        const mine = cardsFor(pathsFor(r, access))
          .filter((c) => !VNEXT_ONLY.has(c.id))
          .map((c) => CLASSIC_ID[c.id]);
        const classic = reportGroups(r)
          .flatMap((g) => g.items)
          .filter((i) => i.kind !== "proposed")
          .map((i) => i.id);
        expect(mine.sort()).toEqual(classic.sort());
      });
    }
  }
});

describe("Insights page", () => {
  const c = insightsCopyFor("en");

  test("the owner's home lists every card in three groups and reads nothing", () => {
    role = "owner";
    mountInsights("/next/insights", pathsFor("owner"));
    expect(screen.getByRole("heading", { level: 1, name: c.title })).toBeTruthy();
    for (const g of [c.gSales, c.gBooks, c.gReview]) {
      expect(screen.getByRole("heading", { level: 2, name: g })).toBeTruthy();
    }
    expect(document.querySelectorAll(".d-ins-card")).toHaveLength(INSIGHTS_CARDS.length);
    expect(document.querySelector('a[href="/next/insights/daily"]')).toBeTruthy();
    expect(document.querySelector('a[href="/next/stock/diff"]')).toBeTruthy();
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });

  test("a store manager sees fewer cards and no Books group", () => {
    role = "store_manager";
    mountInsights("/next/insights", pathsFor("store_manager"));
    expect(screen.queryByRole("heading", { level: 2, name: c.gBooks })).toBeNull();
    expect(document.querySelector('[data-card="posting"]')).toBeNull();
    expect(document.querySelector('[data-card="daily"]')).toBeTruthy();
  });

  test("By day without its gate has no tab, shows no access and sends no read", () => {
    role = "owner";
    const allowed = new Set(["/reports", "/shift-closes"]);
    mountInsights("/next/insights/daily", allowed);
    expect(screen.queryByRole("link", { name: c.tDaily })).toBeNull();
    expect(screen.getByText(c.viewNoAccess)).toBeTruthy();
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });

  test("an unknown view is a stale link to the home", () => {
    role = "owner";
    mountInsights("/next/insights/nope", pathsFor("owner"));
    expect(screen.getByTestId("where").textContent).toBe("/next/insights");
  });

  test("no link back to the retired classic index (RT-1750)", () => {
    role = "owner";
    mountInsights("/next/insights", pathsFor("owner"));
    expect(document.querySelector('a[href="/reports"]')).toBeNull();
  });
});
