import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1708 phase 2 (Premium Living, Home; DESIGN.md §13.5a, §13.6, §14.9): the Home page opts into the
 * scoped layer (`pl-scope pl-ops`) without changing what it reads or shows. Pinned here, per role
 * (owner, tenant_admin, store_manager, and store_staff, who has no Console read access): the page
 * surface carries the scope in every state, the system plumbing (pipeline rail, posting ring, repair
 * shortcut) is rendered for the system audience only and its reads are not made for the others, and
 * the truth rules survive the restyle (a refused or failed read is a stated state, never zeros).
 */
const consoleGetSalesSummary = vi.fn();
vi.mock("@/lib/sales-summary-queries", () => ({
  consoleGetSalesSummary: (...a: unknown[]) => consoleGetSalesSummary(...a),
}));
const consoleListDevices = vi.fn();
vi.mock("@/lib/device-queries", () => ({
  consoleListDevices: (...a: unknown[]) => consoleListDevices(...a),
}));
const consoleListSales = vi.fn();
vi.mock("@/lib/sale-queries", () => ({
  consoleListSales: (...a: unknown[]) => consoleListSales(...a),
}));
const quiet = () => Promise.resolve({ status: 200, data: { items: [], nextCursor: null } });
vi.mock("@/lib/stock-discrepancy-queries", () => ({
  listErpnextNegativeOnHandStores: () => quiet(),
}));
vi.mock("@/lib/low-stock-queries", () => ({
  consoleListLowStock: () => Promise.resolve({ status: 404 }),
}));
vi.mock("@/lib/shift-close-queries", () => ({ consoleListShiftCloses: () => quiet() }));
vi.mock("@/lib/client", () => ({
  listAuditEvents: () => Promise.resolve({ status: 200, data: { items: [], next_cursor: null } }),
}));
vi.mock("@/lib/count-session-queries", () => ({
  getCountSessionsSetting: () =>
    Promise.resolve({ status: 200, data: { enabled: true, unmetReadiness: [] } }),
}));
vi.mock("@/lib/unknown-items-queries", () => ({
  listUnknownItems: () => Promise.resolve({ status: 200, data: { items: [], next_cursor: null } }),
}));
vi.mock("@/stores/useStoreQueries", () => ({
  useStoreList: () => ({ result: { kind: "rows", rows: [] }, isLoading: false }),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { Overview } from "@/shell/Overview";
import { ZERO_KPIS } from "./metric-claim-fixtures";
import { CAIRO, storeSummary } from "./sales-daily-fixtures";

const TODAY = "2026-10-23";
const YESTERDAY = "2026-10-22";
const ok = (data: unknown) => Promise.resolve({ status: 200, data });
const fail = (status: number) =>
  Promise.resolve({ status, error: { error: { code: "x", request_id: "req-1708" } } });

const TODAY_KPIS = {
  ...ZERO_KPIS,
  receivedSales: {
    count: 338,
    byCurrency: [{ currencyCode: "EGP", count: 338, total: "52318.5000" }],
  },
  erpPosting: { posted: 329, pending: 4, failed: 3, unknown: 2, beforeBooksStart: 0 },
  syncStatus: { captured: 0, synced: 336, failedRetryable: 0, failedNeedsRepair: 2 },
};
const YESTERDAY_KPIS = {
  ...ZERO_KPIS,
  receivedSales: {
    count: 310,
    byCurrency: [{ currencyCode: "EGP", count: 310, total: "45000.0000" }],
  },
};
const read = () =>
  storeSummary(
    { ref: CAIRO, timeZone: "Africa/Cairo", currentBusinessDate: TODAY },
    { from: "2026-09-25", to: TODAY },
    { [TODAY]: TODAY_KPIS, [YESTERDAY]: YESTERDAY_KPIS },
  );

function ctx(role: string) {
  return {
    context: {
      user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
      active_tenant: { id: "t1", name: "Northstar Retail" },
      active_store: { id: CAIRO, name: "Cairo Festival City" },
      active_role_code: role,
    },
  };
}

function renderHome(): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <Overview />
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}

const surface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T10:00:00Z"));
  for (const fn of [consoleGetSalesSummary, consoleListDevices, consoleListSales, activeContext]) {
    fn.mockReset();
  }
  consoleGetSalesSummary.mockImplementation(() => ok(read()));
  consoleListDevices.mockImplementation(() => ok({ items: [{}, {}], nextCursor: null }));
  consoleListSales.mockImplementation(() => ok({ items: [], nextCursor: null }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RT-1708 Home: the scoped surface, per role", () => {
  test.each(["owner", "tenant_admin", "store_manager", "store_staff"])(
    "%s: the page surface carries the scope and the page keeps its one h1",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderHome();
      expect(surface(c)).not.toBeNull();
      expect(c.querySelectorAll("h1")).toHaveLength(1);
      await waitFor(() => expect(c.querySelector(".page-header")).not.toBeNull());
      // The header is the plain PageHeader (the scoped layer styles it), not an Ink list band.
      expect(c.querySelector(".page-header.list-band")).toBeNull();
    },
  );

  test("no active tenant: only the header renders, still on the scoped surface, and nothing is read", () => {
    activeContext.mockReturnValue({ context: { ...ctx("owner").context, active_tenant: null } });
    const c = renderHome();
    expect(surface(c)).not.toBeNull();
    expect(consoleGetSalesSummary).not.toHaveBeenCalled();
  });
});

describe("RT-1708 Home: D10 plumbing stays system-audience only after the restyle", () => {
  test.each(["owner", "tenant_admin"])(
    "%s sees the pipeline rail, the posting ring and the repair shortcut",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderHome();
      await within(c).findByRole("region", { name: "Today's sales in ERPNext" });
      expect(screen.getByRole("group", { name: "Sale pipeline" })).toBeDefined();
      expect(consoleListDevices).toHaveBeenCalled();
      expect(
        screen.getAllByRole("link", { name: /Repair sales|Sales needing repair/i }).length,
      ).toBeGreaterThan(0);
    },
  );

  test.each(["store_manager", "store_staff"])(
    "%s: no rail, no posting ring, no repair link, and no device read",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderHome();
      // Judge the settled page: the receipt row for a role that reads it, the settled reads otherwise.
      if (role === "store_manager") await within(c).findByRole("region", { name: "Today so far" });
      // store_staff has no Console read access: no figure is requested at all.
      else expect(consoleGetSalesSummary).not.toHaveBeenCalled();
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("group", { name: "Sale pipeline" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Today's sales in ERPNext" })).toBeNull();
      expect(screen.queryByRole("link", { name: /Repair sales|Sales needing repair/i })).toBeNull();
      expect(consoleListDevices).not.toHaveBeenCalled();
    },
  );
});

describe("RT-1708 Home: states keep the scope and the truth rules", () => {
  test("loading: the receipt row is a busy skeleton on the scoped surface", () => {
    consoleGetSalesSummary.mockImplementation(() => new Promise(() => {}));
    activeContext.mockReturnValue(ctx("owner"));
    const c = renderHome();
    expect(surface(c)).not.toBeNull();
    expect(c.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
  });

  test("error: an in-panel error with its request id and a retry, never zeros", async () => {
    consoleGetSalesSummary.mockImplementation(() => fail(500));
    activeContext.mockReturnValue(ctx("owner"));
    const c = renderHome();
    const alert = await within(
      await screen.findByRole("region", { name: "Today so far" }),
    ).findByRole("alert");
    expect(alert.textContent).toContain("req-1708");
    expect(surface(c)).not.toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
    expect(c.textContent).not.toMatch(/\b0(\.00)? EGP/);
  });

  test("a role the summary refuses: no figures drawn, the page stays scoped", async () => {
    consoleGetSalesSummary.mockImplementation(() => fail(403));
    activeContext.mockReturnValue(ctx("store_manager"));
    const c = renderHome();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Today so far" })).toBeNull());
    expect(surface(c)).not.toBeNull();
  });

  test("received is not posted: the receipt row and the posting ring are separate regions", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    const c = renderHome();
    const row = await within(c).findByRole("region", { name: "Today so far" });
    const ring = await within(c).findByRole("region", { name: "Today's sales in ERPNext" });
    expect(row.contains(ring)).toBe(false);
    expect(within(row).queryByText(/Posted/)).toBeNull();
  });
});
