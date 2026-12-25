import { setLocale } from "@/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { domain, INSTANCE_A, healthView, instance, run } from "./erp-status-fixtures";
import { QUARANTINE_REF, quarantined } from "./sale-quarantine-fixtures";
import { SALE, STORE, repairItem, syncStatus, timeline } from "./sale-sync-fixtures";

/**
 * RT-1785 (Books B1) the Books views on their real hooks, with the API mocked: the truth rules of
 * the plan (no combined "ERP OK", "no signal" never reads connected, the server `detail` verbatim
 * and direction-isolated, an unknown quarantine state offers nothing, a malformed filter or record
 * reference is never sent). The writes (W1) are in vnext-books-repair.test.tsx.
 */
const erp = {
  tenantAdminListConnectorInstances: vi.fn(),
  listConnectorHealth: vi.fn(),
  consoleGetSyncOpsSummary: vi.fn(),
  consoleListPostingBacklog: vi.fn(),
  consoleListReconciliationRuns: vi.fn(),
};
vi.mock("@/lib/erp-status-queries", () => ({
  tenantAdminListConnectorInstances: (...a: unknown[]) =>
    erp.tenantAdminListConnectorInstances(...a),
  listConnectorHealth: (...a: unknown[]) => erp.listConnectorHealth(...a),
  consoleGetSyncOpsSummary: (...a: unknown[]) => erp.consoleGetSyncOpsSummary(...a),
  consoleListPostingBacklog: (...a: unknown[]) => erp.consoleListPostingBacklog(...a),
  consoleListReconciliationRuns: (...a: unknown[]) => erp.consoleListReconciliationRuns(...a),
}));
const sync = {
  consoleListNeedsRepair: vi.fn(),
  consoleGetSaleSyncStatus: vi.fn(),
  consoleGetSaleAuditTimeline: vi.fn(),
  consoleRepairSaleSync: vi.fn(),
};
vi.mock("@/lib/sale-sync-ops-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sale-sync-ops-queries")>()),
  consoleListNeedsRepair: (...a: unknown[]) => sync.consoleListNeedsRepair(...a),
  consoleGetSaleSyncStatus: (...a: unknown[]) => sync.consoleGetSaleSyncStatus(...a),
  consoleGetSaleAuditTimeline: (...a: unknown[]) => sync.consoleGetSaleAuditTimeline(...a),
  consoleRepairSaleSync: (...a: unknown[]) => sync.consoleRepairSaleSync(...a),
}));
const quarantine = {
  consoleListQuarantinedSales: vi.fn(),
  consoleGetQuarantinedSale: vi.fn(),
  consoleWriteOffQuarantinedSale: vi.fn(),
  consoleRepairQuarantinedSale: vi.fn(),
};
vi.mock("@/lib/sale-quarantine-queries", () => ({
  consoleListQuarantinedSales: (...a: unknown[]) => quarantine.consoleListQuarantinedSales(...a),
  consoleGetQuarantinedSale: (...a: unknown[]) => quarantine.consoleGetQuarantinedSale(...a),
  consoleWriteOffQuarantinedSale: (...a: unknown[]) =>
    quarantine.consoleWriteOffQuarantinedSale(...a),
  consoleRepairQuarantinedSale: (...a: unknown[]) => quarantine.consoleRepairQuarantinedSale(...a),
}));
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role: "owner" }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

import { createQueryClient } from "@/lib/query";
import { booksCopyFor } from "@/next/books/copy";
import { ShellProvider } from "@/next/frame/context";
import BooksPage from "@/next/pages/BooksPage";
import type { VNextAdapter } from "@/next/types";

const ok = <T,>(data: T) => ({ status: 200, data });
const page = <T,>(items: T[]) => ok({ items, nextCursor: null });

const adapter: VNextAdapter = {
  userId: "u1",
  userName: "Salma",
  userInitial: "S",
  roleLabel: "",
  tenantName: "Delta",
  scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
  allowedPaths: new Set(),
  destinations: [],
  useStores: () => ({ rows: [{ id: STORE, name: "Nasr City" }], state: "ready", retry: () => {} }),
  changeScope: async () => true,
  signOut: async () => {},
  supportBar: null,
  banners: null,
  renderSurface: (s) => s,
  salesAsk: null,
};

function mount(path: string, shell: VNextAdapter = adapter) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider value={{ adapter: shell, workspaces: [], pickScope: async () => true }}>
          <Routes>
            <Route path="/next/books/:view?/:item?" element={<BooksPage />} />
          </Routes>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => setLocale("en"));
beforeEach(() => {
  // A desktop width: the inspector is an end-edge panel, not a sheet.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  for (const f of [...Object.values(erp), ...Object.values(sync), ...Object.values(quarantine)]) {
    f.mockReset();
  }
  erp.tenantAdminListConnectorInstances.mockResolvedValue(
    ok({ items: [instance({ id: INSTANCE_A, display_name: "Cairo ERP" })] }),
  );
  erp.listConnectorHealth.mockResolvedValue(
    ok({ items: [healthView({ connectorId: INSTANCE_A, liveness: "never_seen" })] }),
  );
  erp.consoleGetSyncOpsSummary.mockResolvedValue(
    ok({
      domains: [
        domain({ domain: "posting", status: "ok", headlineCount: 0, detail: "لا شيء عالق" }),
        domain({
          domain: "reconciliation",
          status: "attention",
          headlineCount: 2,
          latestRun: null,
        }),
      ],
    }),
  );
  erp.consoleListPostingBacklog.mockResolvedValue(page([]));
  erp.consoleListReconciliationRuns.mockResolvedValue(page([]));
  sync.consoleListNeedsRepair.mockResolvedValue(page([repairItem()]));
  sync.consoleGetSaleSyncStatus.mockResolvedValue(ok(syncStatus()));
  sync.consoleGetSaleAuditTimeline.mockResolvedValue(ok(timeline()));
  quarantine.consoleListQuarantinedSales.mockResolvedValue(page([quarantined()]));
  quarantine.consoleGetQuarantinedSale.mockResolvedValue(ok(quarantined()));
});
afterEach(cleanup);

describe("Books Sync", () => {
  test("a connection never seen reads no signal, never connected; no combined ERP OK", async () => {
    mount("/next/books/sync");
    expect(await screen.findByText("Cairo ERP")).toBeTruthy();
    expect((await screen.findAllByText("No signal")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(document.body.textContent).not.toMatch(/ERP OK/i);
  });

  test("RT-1810/RT-1812: the server's detail is never shown; each tile names its count and window", async () => {
    mount("/next/books/sync");
    const c = booksCopyFor("en");
    expect(await screen.findByText(c.tilePosting(0))).toBeTruthy();
    expect(screen.getByText(c.tileRecon(2))).toBeTruthy();
    expect(screen.getByText(c.tileNoRun)).toBeTruthy();
    expect(screen.queryByText("لا شيء عالق")).toBeNull();
  });

  test('RT-1810: a run without per-class counts says so, never "none"; a missing connector says why', async () => {
    erp.consoleGetSyncOpsSummary.mockResolvedValue(
      ok({
        domains: [
          domain({ domain: "reconciliation", status: "attention", headlineCount: 234 }),
          domain({ domain: "connector_health", status: "not_available", headlineCount: null }),
        ],
      }),
    );
    erp.consoleListReconciliationRuns.mockResolvedValue(
      page([
        run({ runId: "0190f000-0000-7000-8000-0000000000r1", mismatchSummary: null }),
        run({ runId: "0190f000-0000-7000-8000-0000000000r2", mismatchSummary: {} }),
      ]),
    );
    mount("/next/books/sync");
    const c = booksCopyFor("en");
    expect(await screen.findByText(c.tileRecon(234))).toBeTruthy();
    expect(screen.getByText(c.tileNoConnector)).toBeTruthy();
    expect((await screen.findAllByText(c.runNoSummary)).length).toBe(2);
    expect(screen.queryByText("None recorded", { exact: false })).toBeNull();
  });

  test("RTV-92: posting that waits for the opening balances is said on Sync", async () => {
    erp.consoleGetSyncOpsSummary.mockResolvedValue(
      ok({
        domains: [domain({ domain: "posting", status: "ok", headlineCount: 0 })],
        booksOpeningWaitSince: "2026-04-20T08:00:00.000Z",
      }),
    );
    mount("/next/books/sync");
    expect((await screen.findByTestId("opening-wait")).textContent).toMatch(/opening/i);
  });

  test("RT-1810: an older server without latestRun claims no run; another domain reads its count", async () => {
    erp.consoleGetSyncOpsSummary.mockResolvedValue(
      ok({
        domains: [
          domain({ domain: "reconciliation", status: "attention", headlineCount: 5 }),
          domain({ domain: "product_master", status: "ok", headlineCount: 3 }),
        ],
      }),
    );
    mount("/next/books/sync");
    const c = booksCopyFor("en");
    expect(await screen.findByText(c.tileRecon(5))).toBeTruthy();
    expect(screen.getByText(c.tileCount(3))).toBeTruthy();
    expect(screen.queryByText(c.tileNoRun)).toBeNull();
    expect(screen.queryByText(c.tileLatestRun, { exact: false })).toBeNull();
  });

  test("a malformed store filter is never sent; the store-narrowed reads say not available", async () => {
    mount("/next/books/sync?store=not-a-store");
    expect((await screen.findAllByText(/not available to you/i)).length).toBeGreaterThan(0);
    expect(erp.consoleGetSyncOpsSummary).not.toHaveBeenCalled();
    expect(erp.consoleListPostingBacklog).not.toHaveBeenCalled();
  });
});

describe("Books Sync health", () => {
  test("a failed health read says so; the cards stay at no signal", async () => {
    erp.listConnectorHealth.mockResolvedValue({
      status: 500,
      error: { error: { code: "x", message: "x", request_id: "r" } },
    });
    mount("/next/books/sync");
    expect(await screen.findByText(/Couldn't read the connection status/)).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
  });
});

describe("Books Repair", () => {
  test("under a store filter, a sale of another store shows nothing, not even its timeline", async () => {
    const other = "0190f000-0000-7000-8000-0000000007a2";
    mount(`/next/books/repair?store=${other}&sel=${SALE}`);
    const insp = await screen.findByRole("complementary");
    expect(await within(insp).findByText("Not available.")).toBeTruthy();
    expect(within(insp).queryByRole("list")).toBeNull();
  });

  test("a row opens the inspector with the sale's status and timeline; nothing is sent on its own", async () => {
    mount("/next/books/repair");
    const link = await screen.findByRole("link", { name: /POS-CAI-0042/ });
    fireEvent.click(link);
    const insp = await screen.findByRole("complementary");
    await waitFor(() => expect(sync.consoleGetSaleSyncStatus).toHaveBeenCalledWith(SALE));
    expect(sync.consoleGetSaleAuditTimeline).toHaveBeenCalledWith(SALE);
    // W1: the repair is offered, but only a confirmed dialog sends it.
    expect(await within(insp).findByRole("button", { name: "Request repair" })).toBeTruthy();
    expect(sync.consoleRepairSaleSync).not.toHaveBeenCalled();
  });

  test("a malformed ?sel= is never sent", async () => {
    mount("/next/books/repair?sel=../../x");
    await screen.findByRole("complementary");
    expect(sync.consoleGetSaleSyncStatus).not.toHaveBeenCalled();
    expect(sync.consoleGetSaleAuditTimeline).not.toHaveBeenCalled();
  });
});

describe("Books Refused", () => {
  test("an unknown state reads unknown and the inspector offers no write", async () => {
    const odd = quarantined({ state: "parked" as never });
    quarantine.consoleListQuarantinedSales.mockResolvedValue(page([odd]));
    quarantine.consoleGetQuarantinedSale.mockResolvedValue(ok(odd));
    mount("/next/books/refused");
    expect((await screen.findAllByText("Unknown state")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("link", { name: /POS-CAI-0042/ }));
    const insp = await screen.findByRole("complementary");
    await waitFor(() =>
      expect(quarantine.consoleGetQuarantinedSale).toHaveBeenCalledWith(QUARANTINE_REF),
    );
    expect(within(insp).getAllByRole("button")).toHaveLength(1);
    expect(quarantine.consoleWriteOffQuarantinedSale).not.toHaveBeenCalled();
    expect(quarantine.consoleRepairQuarantinedSale).not.toHaveBeenCalled();
  });

  test("an empty filtered list offers Clear filters", async () => {
    quarantine.consoleListQuarantinedSales.mockResolvedValue(page([]));
    mount("/next/books/refused?state=written-off");
    expect(await screen.findByRole("button", { name: /clear filters/i })).toBeTruthy();
  });

  test("a malformed state filter is never sent and blames the state, not the store", async () => {
    mount("/next/books/refused?state=bogus");
    expect(await screen.findByText("This state is not available.")).toBeTruthy();
    expect(quarantine.consoleListQuarantinedSales).not.toHaveBeenCalled();
  });

  test("the record page shows the item's facts", async () => {
    mount(`/next/books/refused/${QUARANTINE_REF}`);
    expect(await screen.findByText("sale_tender_mismatch")).toBeTruthy();
    expect(quarantine.consoleGetQuarantinedSale).toHaveBeenCalledWith(QUARANTINE_REF);
  });

  test("a malformed record page reference is never sent", async () => {
    mount("/next/books/refused/not-a-ref");
    expect(await screen.findByText("Not available.")).toBeTruthy();
    expect(quarantine.consoleGetQuarantinedSale).not.toHaveBeenCalled();
  });

  test("a record of another store than the filter is not shown", async () => {
    const other = "0190f000-0000-7000-8000-0000000007a2";
    mount(`/next/books/refused?store=${other}&sel=${QUARANTINE_REF}`);
    const insp = await screen.findByRole("complementary");
    await waitFor(() =>
      expect(quarantine.consoleGetQuarantinedSale).toHaveBeenCalledWith(QUARANTINE_REF),
    );
    expect(await within(insp).findByText("Not available.")).toBeTruthy();
    expect(within(insp).queryByText("sale_tender_mismatch")).toBeNull();
  });

  test("an upper-case ?sel= still marks its row", async () => {
    mount(`/next/books/refused?sel=${QUARANTINE_REF.toUpperCase()}`);
    const link = await screen.findByRole("link", { name: /POS-CAI-0042/ });
    expect(link.getAttribute("aria-current")).toBe("true");
  });

  test("the record page hides a record of another store than the filter", async () => {
    const other = "0190f000-0000-7000-8000-0000000007a2";
    mount(`/next/books/refused/${QUARANTINE_REF}?store=${other}`);
    expect(await screen.findByText("Not available.")).toBeTruthy();
    expect(screen.queryByText("sale_tender_mismatch")).toBeNull();
  });
});

describe("Books Sync ask slot (RT-1850)", () => {
  test("the slot gets the page's store filter, in the Sync view only", async () => {
    const booksAsk = vi.fn((filter: { storeId: string; valid: boolean }) => (
      <p>{`ask:${filter.storeId}:${filter.valid}`}</p>
    ));
    mount(`/next/books?store=${STORE}`, { ...adapter, booksAsk });
    const card = await screen.findByRole("region", { name: booksCopyFor("en").askSlotLabel });
    expect(card.textContent).toBe(`ask:${STORE}:true`);
    cleanup();
    mount("/next/books/repair", { ...adapter, booksAsk });
    await waitFor(() => expect(sync.consoleListNeedsRepair).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: booksCopyFor("en").askSlotLabel })).toBeNull();
  });

  test("without the slot no card is shown", async () => {
    mount("/next/books");
    await screen.findAllByText("Cairo ERP");
    expect(screen.queryByRole("region", { name: booksCopyFor("en").askSlotLabel })).toBeNull();
  });
});
