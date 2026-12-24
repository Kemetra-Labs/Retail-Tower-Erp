import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1733 the Stock workspace in the browser tree, over mocked wrappers: the role gate and the
 * default view (D1), the revised D4 Counts rules (AC3), honest figures (AC2) and the states (AC5).
 */
const DEVICE = "0f8fad5b-d9cb-469f-a165-70867728950e";
let role = "owner";
let access: "all" | "specific" = "all";

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", store_access_kind: access }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const countsRead = vi.fn();
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  getCountSessionsSetting: (...a: unknown[]) => countsRead(...a),
}));
const lowRead = vi.fn();
vi.mock("@/lib/low-stock-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/low-stock-queries")>()),
  consoleListLowStock: (...a: unknown[]) => lowRead(...a),
}));
const storesRead = vi.fn();
vi.mock("@/lib/stock-discrepancy-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/stock-discrepancy-queries")>()),
  listErpnextNegativeOnHandStores: (...a: unknown[]) => storesRead(...a),
}));

const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};

function adapter(allowed: string[], storesState: "ready" | "error" = "ready"): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: tenant,
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({
      rows:
        storesState === "ready"
          ? [{ id: "11111111-1111-4111-8111-111111111111", name: "Nasr City" }]
          : [],
      state: storesState,
      retry: storesRetry,
    }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

const storesRetry = vi.fn();
function mount(
  path: string,
  allowed: string[] = ["/inventory", "/devices", "/erp-connection"],
  storesState: "ready" | "error" = "ready",
) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{
            adapter: adapter(allowed, storesState),
            workspaces: [],
            pickScope: async () => true,
          }}
        >
          <Routes>
            <Route path="/next/stock/:view?/:item?" element={<StockPage />} />
          </Routes>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const lowList = (over: Record<string, unknown> = {}) => ({
  status: 200,
  data: {
    asOf: "2026-12-06T10:00:00Z",
    completeness: "received_only",
    storeId: null,
    limit: 50,
    evaluatedCount: 40,
    belowReorderCount: 87,
    salesLowerStock: true,
    criticalCount: 5,
    unknownOnHandCount: 3,
    negativeOnHandCount: 2,
    truncated: true,
    items: [
      {
        storeId: "s1",
        storeName: "Nasr City",
        storeStatus: "active",
        productId: "p1",
        productName: "Olive oil 1L",
        stockingUnit: "bottle",
        sellableOnHand: "2.0000",
        reorderLevel: "10.0000",
        criticalLevel: "3.0000",
        thresholdSource: "store",
        band: "critical",
        levelRatio: "0.2000",
        trust: {
          state: "trusted",
          reason: null,
          salesLowerStock: true,
          lastCountedAt: "2026-12-01T08:00:00Z",
        },
      },
    ],
    ...over,
  },
});
const setting = (over: Record<string, unknown> = {}) => ({
  status: 200,
  data: {
    enabled: false,
    changedAt: null,
    changedBy: null,
    readinessMet: false,
    unmetReadiness: [
      {
        code: "store_barrier_unprovable",
        storeId: "11111111-1111-4111-8111-111111111111",
        message: "RAW SERVER ENGLISH",
        subject: { deviceId: DEVICE },
      },
      { code: "connector_not_seen", storeId: null, message: "RAW CONNECTOR ENGLISH" },
    ],
    ...over,
  },
});
const summary = (status: string, count: number) => ({
  status: 200,
  data: {
    items: [
      {
        storeId: "22222222-2222-4222-8222-222222222222",
        storeName: "Maadi",
        snapshot: {
          status,
          readAt: null,
          recordedAt: null,
          runId: null,
          erpnextWarehouseRef: null,
          reportedEntryCount: null,
          staleAfterSeconds: 86400,
          pendingRequest: null,
        },
        negativeItemCount: count,
      },
    ],
    nextCursor: null,
  },
});

beforeEach(() => {
  role = "owner";
  access = "all";
  countsRead.mockReset().mockResolvedValue(setting());
  lowRead.mockReset().mockResolvedValue(lowList());
  storesRead.mockReset().mockResolvedValue(summary("fresh", 4));
});
afterEach(cleanup);

describe("role gate and default view (D1)", () => {
  test.each(["owner", "tenant_admin", "store_manager"])("%s opens on Low stock", async (r) => {
    role = r;
    mount("/next/stock");
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(await screen.findByText("Olive oil 1L")).toBeTruthy();
    expect(lowRead).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  });
  test("store staff get the no-access state and no read is made", async () => {
    role = "store_staff";
    mount("/next/stock");
    expect(screen.getByText("Not part of your access")).toBeTruthy();
    expect(lowRead).not.toHaveBeenCalled();
    expect(countsRead).not.toHaveBeenCalled();
  });
  test("a store manager is not offered Differences: the deep link says so and no read is made", () => {
    role = "store_manager";
    mount("/next/stock/diff");
    expect(screen.queryByRole("link", { name: "Differences" })).toBeNull();
    expect(screen.getByText(/for owners and tenant admins/)).toBeTruthy();
    expect(storesRead).not.toHaveBeenCalled();
  });
});

describe("Low stock: honest figures (AC2)", () => {
  test("totals are the server's, never the length of the list, with the truncated footer", async () => {
    mount("/next/stock/low");
    await screen.findByText("Olive oil 1L");
    expect(screen.getByText("87")).toBeTruthy();
    // the rows say how many of the server's total they are, and what to do for the rest
    expect(screen.getByText("The 1 most urgent of 87")).toBeTruthy();
    expect(screen.getByText("Choose a store in the top bar to see the rest.")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
  });
  test("a figure that is not trusted says so beside it; every row can say why (RTV-61)", async () => {
    const OFF = "Sales in this business do not lower recorded stock.";
    const item = lowList().data.items[0];
    const trust = {
      state: "not_trusted",
      reason: "never_counted",
      salesLowerStock: false,
      lastCountedAt: null,
    };
    lowRead.mockResolvedValue(
      lowList({
        salesLowerStock: false,
        items: [item, { ...item, productId: "p2", productName: "Rice 5kg", trust }],
      }),
    );
    mount("/next/stock/low");
    const rowOf = async (name: string) => (await screen.findByText(name)).closest("tr");
    expect((await rowOf("Rice 5kg"))?.textContent).toContain("Not reliable yet");
    expect((await rowOf("Rice 5kg"))?.textContent).toContain("never been counted");
    expect((await rowOf("Olive oil 1L"))?.textContent).not.toContain("Not reliable");
    expect(screen.getAllByRole("button", { name: /^Why\?/ })).toHaveLength(2);
    expect(screen.getByText(OFF)).toBeTruthy();
    cleanup();
    lowRead.mockResolvedValue(lowList());
    mount("/next/stock/low");
    await screen.findByText("Olive oil 1L");
    expect(screen.queryByText(OFF)).toBeNull();
  });

  test("with sales off, an empty list says an item may be missing from it", async () => {
    const MISSING = /an item that is really low can be missing here/;
    const empty = { items: [], belowReorderCount: 0, criticalCount: 0, truncated: false };
    lowRead.mockResolvedValue(
      lowList({
        ...empty,
        salesLowerStock: false,
        unknownOnHandCount: 0,
        negativeOnHandCount: 0,
      }),
    );
    mount("/next/stock/low");
    expect(await screen.findByText("No item is below its reorder level")).toBeTruthy();
    expect(screen.getByText(MISSING)).toBeTruthy();
    cleanup();
    lowRead.mockResolvedValue(lowList({ ...empty, salesLowerStock: false, evaluatedCount: 0 }));
    mount("/next/stock/low");
    await screen.findByText("No reorder level is set for any item");
    expect(screen.queryByText(MISSING)).toBeNull();
  });

  test("no level configured never reads as nothing is low", async () => {
    lowRead.mockResolvedValue(
      lowList({
        items: [],
        evaluatedCount: 0,
        belowReorderCount: 0,
        criticalCount: 0,
        unknownOnHandCount: 0,
        negativeOnHandCount: 0,
        truncated: false,
      }),
    );
    mount("/next/stock/low");
    expect(await screen.findByText("No reorder level is set for any item")).toBeTruthy();
    expect(screen.queryByText("No item is below its reorder level")).toBeNull();
  });
  test("nothing judgeable makes no health claim", async () => {
    lowRead.mockResolvedValue(
      lowList({
        items: [],
        evaluatedCount: 5,
        belowReorderCount: 0,
        criticalCount: 0,
        unknownOnHandCount: 3,
        negativeOnHandCount: 2,
        truncated: false,
      }),
    );
    mount("/next/stock/low");
    expect(await screen.findByText("None of the items can be judged yet")).toBeTruthy();
  });
  test("a judged empty list says so with the scope of the claim", async () => {
    lowRead.mockResolvedValue(
      lowList({
        items: [],
        evaluatedCount: 5,
        belowReorderCount: 0,
        criticalCount: 0,
        unknownOnHandCount: 0,
        negativeOnHandCount: 0,
        truncated: false,
      }),
    );
    mount("/next/stock/low");
    expect(await screen.findByText("No item is below its reorder level")).toBeTruthy();
    expect(
      screen.getByText("This covers items that have a level and a recorded stock."),
    ).toBeTruthy();
  });
  test("a refused read leaves the element out with one line, never zero", async () => {
    lowRead.mockResolvedValue({ status: 404, error: {} });
    mount("/next/stock/low");
    expect(await screen.findByText("This part is not available to your role.")).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
  });
  test.each([
    ["a failed read", { status: 500, error: {} }],
    ["a malformed body", { status: 200, data: { items: "nope" } }],
  ])("%s says so with a retry, never a zero", async (_n, answer) => {
    lowRead.mockResolvedValue(answer);
    mount("/next/stock/low");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
  });
});

describe("explicit states: loading, empty, error, unknown", () => {
  test("a read in flight shows a labelled loading panel, never a figure", () => {
    lowRead.mockReturnValue(new Promise(() => {}));
    mount("/next/stock/low");
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
  });
  test("every judged row is counted against the server's total, with the rest named", async () => {
    lowRead.mockResolvedValue(
      lowList({ truncated: false, belowReorderCount: 1, criticalCount: 1 }),
    );
    mount("/next/stock/low");
    expect(await screen.findByText("All 1 shown, most urgent first")).toBeTruthy();
    expect(document.querySelectorAll(".d-stock-row-crit").length).toBe(1);
  });
  test("Differences: an empty store list is said, and a failed read has a retry", async () => {
    storesRead.mockResolvedValue({ status: 200, data: { items: [], nextCursor: null } });
    mount("/next/stock/diff");
    expect(await screen.findByText("No store is listed")).toBeTruthy();
    cleanup();
    storesRead.mockResolvedValue({ status: 500, error: {} });
    mount("/next/stock/diff");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
  test("Counts: a failed setting read has a retry and no state is guessed", async () => {
    countsRead.mockResolvedValue({ status: 500, error: {} });
    mount("/next/stock/counts");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("Count Sessions are on")).toBeNull();
    expect(screen.queryByText("Count Sessions are off")).toBeNull();
  });
  test("Counts: a failed store list says so with a retry, not an empty panel", async () => {
    mount("/next/stock/counts", ["/inventory", "/devices", "/erp-connection"], "error");
    await screen.findByText("Count Sessions are off");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load this");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(storesRetry).toHaveBeenCalled();
    expect(screen.queryByText("No store is listed in your scope.")).toBeNull();
  });
});

describe("Differences", () => {
  test("a store without a snapshot reads Unknown, never 0", async () => {
    storesRead.mockResolvedValue(summary("no_snapshot", 0));
    mount("/next/stock/diff");
    await screen.findAllByText("Maadi");
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
    expect(screen.queryByText("0")).toBeNull();
  });
  test("a store with a snapshot shows its count", async () => {
    mount("/next/stock/diff");
    await screen.findAllByText("Maadi");
    expect(screen.getByText("4")).toBeTruthy();
  });
});

describe("Counts (D4 revised)", () => {
  test("an all-store owner sees the blockers by code wording, the links and the setup link", async () => {
    mount("/next/stock/counts", ["/inventory", "/devices", "/erp-connection", "/settings"]);
    expect(
      await screen.findByText("2 checks to fix before Count Sessions can be switched on"),
    ).toBeTruthy();
    // wording by code, never the server's message
    expect(screen.getByText("The ERP Connector has not reported in")).toBeTruthy();
    expect(screen.queryByText(/RAW SERVER ENGLISH|RAW CONNECTOR ENGLISH/)).toBeNull();
    expect(screen.getByText("Fixed on the Connector, not in this console")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open the till/ }).getAttribute("href")).toBe(
      `/next/network/devices/${DEVICE}`,
    );
    expect(
      screen.getByRole("link", { name: /Open ERP connection status/ }).getAttribute("href"),
    ).toBe("/erp-connection");
    expect(
      screen.getByRole("link", { name: /Open Count Sessions setup/ }).getAttribute("href"),
    ).toBe("/next/org/features#d-org-f-counts");
    // RT-1753: a store's count sessions open in VNext.
    expect(screen.getByRole("link", { name: /Nasr City/ }).getAttribute("href")).toBe(
      "/next/stock/counts/11111111-1111-4111-8111-111111111111",
    );
  });
  test("a warehouse blocker links to the mappings through the one ERP nav entry", async () => {
    countsRead.mockResolvedValue(
      setting({
        unmetReadiness: [
          {
            code: "store_warehouse_unmapped",
            storeId: "11111111-1111-4111-8111-111111111111",
            message: "RAW SERVER ENGLISH",
          },
        ],
      }),
    );
    mount("/next/stock/counts");
    const link = await screen.findByRole("link", { name: /warehouse mappings/i });
    expect(link.getAttribute("href")).toBe("/next/books/links");
    cleanup();
    mount("/next/stock/counts", ["/inventory"]);
    await screen.findByText(/to fix before Count Sessions/);
    expect(screen.queryByRole("link", { name: /warehouse mappings/i })).toBeNull();
  });
  test("readiness met while off says so, with no list", async () => {
    countsRead.mockResolvedValue(setting({ readinessMet: true, unmetReadiness: [] }));
    mount("/next/stock/counts");
    expect(
      await screen.findByText("All checks pass: Count Sessions can be switched on"),
    ).toBeTruthy();
  });
  test("while on, only the state line", async () => {
    countsRead.mockResolvedValue(
      setting({ enabled: true, readinessMet: true, unmetReadiness: [] }),
    );
    mount("/next/stock/counts");
    expect(await screen.findByText("Count Sessions are on")).toBeTruthy();
    expect(screen.queryByText(/to fix before Count Sessions/)).toBeNull();
  });
  test.each([
    ["tenant_admin", "specific"],
    ["owner", "specific"],
    ["store_manager", "all"],
  ] as const)(
    "%s with %s access sees on/off only, no readiness text and no setup link, even if the response carried readiness",
    async (r, a) => {
      role = r;
      access = a;
      mount("/next/stock/counts");
      expect(await screen.findByText("Count Sessions are off")).toBeTruthy();
      expect(screen.queryByText(/to fix before Count Sessions/)).toBeNull();
      expect(screen.queryByText("The ERP Connector has not reported in")).toBeNull();
      expect(screen.queryByText("Fixed on the Connector, not in this console")).toBeNull();
      expect(screen.queryByRole("link", { name: /Open Count Sessions setup/ })).toBeNull();
      expect(screen.queryByRole("link", { name: /Open the till/ })).toBeNull();
      // the on/off view still lists the stores' counts links
      expect(screen.getByRole("link", { name: /Nasr City/ })).toBeTruthy();
    },
  );
  test("a refused read leaves Counts out with one line", async () => {
    countsRead.mockResolvedValue({ status: 403, error: {} });
    mount("/next/stock/counts");
    expect(await screen.findByText("This part is not available to your role.")).toBeTruthy();
    await waitFor(() => expect(countsRead).toHaveBeenCalled());
  });
});

describe("links to the current console", () => {
  test("only the screens the existing nav model offers", async () => {
    mount("/next/stock/low", ["/inventory", "/tracking"]);
    await screen.findByText("Olive oil 1L");
    expect(screen.getByRole("link", { name: /Stock ledger/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Recalls & holds/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Purchasing/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Rebalance/ })).toBeNull();
  });
});
