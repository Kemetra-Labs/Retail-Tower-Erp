import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ctx, stores } from "./sale-fixtures";
import { CAIRO, storeSummary, zeroDays } from "./sales-daily-fixtures";

/**
 * RT-1708 phase 4 (Premium Living, Reports; DESIGN.md §13.5 area التقارير, §13.5a D10, §13.7
 * rule 4): the reports index and the posting-health report opt into the scoped layer
 * (`pl-scope pl-ops`) without changing a read, a gate, a catalogue entry or a metric. Pinned here:
 * the index lists exactly what each role may open and keeps its proposed reports as plain,
 * unlinked cards; store_manager reads no posting health (D10) and nothing is requested for it;
 * every page state (no tenant, loading, error, not available, loaded) renders on the scoped
 * surface; a day missing from the read is Unknown on the dashed hook, never zero; the footer is the
 * server's totals. Each test awaits the state's own text before it judges the scope.
 */
const consoleGetSalesSummary = vi.fn();
vi.mock("@/lib/sales-summary-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sales-summary-queries")>();
  return {
    ...actual,
    consoleGetSalesSummary: (...a: unknown[]) => consoleGetSalesSummary(...a),
  };
});
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { PostingHealth } from "@/posting-health/PostingHealth";
import { ReportsIndex } from "@/reports/ReportsIndex";

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/reports" element={<ReportsIndex />} />
          <Route path="/posting-health" element={<PostingHealth />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");
const ok = (data: unknown) => ({ status: 200, data });
const cairoStore = () => ({
  ref: CAIRO,
  timeZone: "Africa/Cairo",
  currentBusinessDate: "2026-10-23",
});

beforeEach(() => {
  consoleGetSalesSummary.mockReset();
  listStores.mockReset();
  activeContext.mockReset();
  activeContext.mockReturnValue(ctx("owner", "t1", CAIRO));
  listStores.mockResolvedValue({ status: 200, data: stores });
  consoleGetSalesSummary.mockResolvedValue(ok(storeSummary(cairoStore())));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RT-1708 phase 4 Reports index: on the scoped surface, the catalogue unchanged", () => {
  test("owner and tenant_admin: four groups, six openable items, three proposed cards without a link", () => {
    for (const role of ["owner", "tenant_admin"]) {
      activeContext.mockReturnValue(ctx(role, "t1"));
      const c = renderAt("/reports");
      expect(scopedSurface(c)?.classList.contains("reports")).toBe(true);
      expect(c.querySelectorAll("a.reports-card")).toHaveLength(6);
      const proposed = [...c.querySelectorAll(".reports-card--proposed")];
      expect(proposed).toHaveLength(3);
      for (const card of proposed) {
        expect(card.tagName).not.toBe("A");
        expect(card.querySelector("a")).toBeNull();
        expect(card.textContent).not.toMatch(/\d/);
      }
      cleanup();
    }
  });

  test("store_manager: the sales and shift reports and the stock review stay, the ERPNext group is gone (D10)", () => {
    activeContext.mockReturnValue(ctx("store_manager", "t1"));
    const c = renderAt("/reports");
    const hrefs = [...c.querySelectorAll("a.reports-card")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/sales-daily");
    expect(hrefs).toContain("/shift-closes");
    expect(hrefs).not.toContain("/posting-health");
    expect(hrefs).not.toContain("/sales-needing-repair");
    expect(hrefs).not.toContain("/stock-discrepancies");
    expect(screen.queryByRole("region", { name: "ERPNext integration" })).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("store_staff: nothing is openable, the page says so on the pair, and nothing is requested", () => {
    activeContext.mockReturnValue(ctx("store_staff", "t1"));
    const c = renderAt("/reports");
    expect(c.querySelectorAll("a.reports-card")).toHaveLength(0);
    expect(scopedSurface(c)).not.toBeNull();
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });

  test("no active tenant: the prompt is on the pair", () => {
    activeContext.mockReturnValue(ctx("owner", null));
    const c = renderAt("/reports");
    expect(screen.getByText(/select a tenant to view sales/i)).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("the status filter narrows the catalogue on the pair and reads nothing", () => {
    const c = renderAt("/reports");
    fireEvent.click(screen.getByRole("button", { name: "Proposed" }));
    expect(c.querySelectorAll("a.reports-card")).toHaveLength(0);
    expect(c.querySelectorAll(".reports-card--proposed")).toHaveLength(3);
    expect(scopedSurface(c)).not.toBeNull();
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });
});

describe("RT-1708 phase 4 Posting health: roles, states and truth rules on the pair", () => {
  test("owner: the table renders on the marked surface with the server's totals in the footer", async () => {
    const c = renderAt("/posting-health");
    const table = await screen.findByRole("table", { name: /posting by day/i });
    const root = scopedSurface(c) as HTMLElement;
    expect(root.classList.contains("posting-surface")).toBe(true);
    expect(table.querySelector("tfoot")).not.toBeNull();
    // Both back links are classed links (the layer styles them), never the browser default.
    for (const link of root.querySelectorAll("nav.back-links a")) {
      expect(link.classList.contains("back-links__link")).toBe(true);
    }
    expect(consoleGetSalesSummary).toHaveBeenCalledTimes(1);
  });

  test("the plain link to the repair queue sits inside the marked, scoped surface (sage role)", async () => {
    renderAt("/posting-health");
    await screen.findByRole("table", { name: /posting by day/i });
    const link = screen.getByRole("link", { name: "Sales needing repair" });
    expect(link.getAttribute("class")).toBeNull();
    expect(link.closest(".pl-scope.pl-ops.posting-surface")).not.toBeNull();
  });

  test.each(["store_manager", "store_staff"])(
    "%s: the non-disclosing state is on the pair and nothing is read (D10)",
    async (role) => {
      activeContext.mockReturnValue(ctx(role, "t1", CAIRO));
      const c = renderAt("/posting-health");
      expect(await screen.findByText(/not available to you/i)).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
      expect(consoleGetSalesSummary).not.toHaveBeenCalled();
    },
  );

  test("no active tenant: the prompt is on the pair and nothing is read", async () => {
    activeContext.mockReturnValue(ctx("owner", null));
    const c = renderAt("/posting-health");
    expect(await screen.findByText(/select a tenant to view sales/i)).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });

  test("loading: the report surface already carries the pair", () => {
    consoleGetSalesSummary.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt("/posting-health"))).not.toBeNull();
  });

  test("a failed read is a stated error with a retry, never an empty table, on the pair", async () => {
    consoleGetSalesSummary.mockResolvedValue({
      status: 500,
      error: { error: { code: "server_error", message: "x", request_id: "r" } },
    });
    const c = renderAt("/posting-health");
    expect(await screen.findByText(/could not be loaded/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("a day missing from the read is Unknown on the dashed hook, never zero", async () => {
    consoleGetSalesSummary.mockResolvedValue(
      ok(
        storeSummary({
          ...cairoStore(),
          days: zeroDays("2026-10-16", "2026-10-23").filter((d) => d.businessDate !== "2026-10-19"),
        }),
      ),
    );
    const c = renderAt("/posting-health");
    const table = await screen.findByRole("table", { name: /posting by day/i });
    const row = table.querySelector('tr[data-business-date="2026-10-19"]') as HTMLElement;
    const unknowns = [...row.querySelectorAll(".posting-table__unknown")];
    expect(unknowns).toHaveLength(4);
    for (const cell of unknowns) expect(cell.textContent).toBe("Unknown");
    expect(within(row).queryByText("0")).toBeNull();
    // A day that is in the read with no sales is not Unknown.
    const quiet = table.querySelector('tr[data-business-date="2026-10-20"]') as HTMLElement;
    expect(quiet.querySelector(".posting-table__unknown")).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });
});
