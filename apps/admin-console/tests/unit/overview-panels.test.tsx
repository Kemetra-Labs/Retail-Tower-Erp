import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-559 Overview panels (spec 009 §8). Every panel reads through the existing
 * typed wrappers, mocked here; the store roster (zones for the P-2 window) is
 * the shared store-list hook.
 */
const listErpnextNegativeOnHandStores = vi.fn();
vi.mock("@/lib/stock-discrepancy-queries", () => ({
  listErpnextNegativeOnHandStores: (...a: unknown[]) => listErpnextNegativeOnHandStores(...a),
}));
const consoleListShiftCloses = vi.fn();
vi.mock("@/lib/shift-close-queries", () => ({
  consoleListShiftCloses: (...a: unknown[]) => consoleListShiftCloses(...a),
}));
const listUnknownItems = vi.fn();
vi.mock("@/lib/unknown-items-queries", () => ({
  listUnknownItems: (...a: unknown[]) => listUnknownItems(...a),
}));
const consoleGetSalesSummary = vi.fn(() => Promise.resolve({ status: 404 }));
vi.mock("@/lib/sales-summary-queries", () => ({
  consoleGetSalesSummary: (...a: unknown[]) => consoleGetSalesSummary(...(a as [])),
}));
vi.mock("@/lib/low-stock-queries", () => ({
  consoleListLowStock: () => Promise.resolve({ status: 404 }),
  LOW_STOCK_LIMIT: 10,
}));
const listAuditEvents = vi.fn();
vi.mock("@/lib/client", () => ({
  listAuditEvents: (...a: unknown[]) => listAuditEvents(...a),
}));
const getCountSessionsSetting = vi.fn();
vi.mock("@/lib/count-session-queries", () => ({
  getCountSessionsSetting: (...a: unknown[]) => getCountSessionsSetting(...a),
}));
const storeRows = vi.fn();
vi.mock("@/stores/useStoreQueries", () => ({
  useStoreList: () => ({ result: { kind: "rows", rows: storeRows() }, isLoading: false }),
  useStoreDetail: () => ({ result: undefined, isLoading: false }),
}));
// RT-1779: the overview panels read the roster from `lib` directly (no `attention -> stores` edge).
vi.mock("@/lib/useStoreList", () => ({
  useStoreList: () => ({ result: { kind: "rows", rows: storeRows() }, isLoading: false }),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { Overview } from "@/shell/Overview";

const A = "0190f000-0000-7000-8000-0000000000a1";
const B = "0190f000-0000-7000-8000-0000000000a2";
const NOW = "2026-10-15T22:30:00Z"; // Oct 16 in Cairo, Oct 15 in UTC
const READ_AT = "2026-10-15T07:58:12.000Z";

function ctx(role: string, store: { id: string; name: string } | null = null) {
  return {
    context: {
      active_tenant: { id: "t1", name: "Northstar Retail" },
      active_store: store,
      active_role_code: role,
    },
  };
}

function snapshot(status: string, over: Record<string, unknown> = {}) {
  const has = status === "fresh" || status === "stale";
  return {
    status,
    erpnextWarehouseRef: has ? "Stores - NSR" : null,
    runId: has ? "0190f000-0000-7000-8000-0000000000r1" : null,
    readAt: has ? READ_AT : null,
    recordedAt: has ? READ_AT : null,
    staleAfterSeconds: 86400,
    reportedEntryCount: has ? 42 : null,
    pendingRequest: null,
    ...over,
  };
}

function summary(storeId: string, storeName: string, status = "fresh", negativeItemCount = 0) {
  return { storeId, storeName, snapshot: snapshot(status), negativeItemCount };
}

const ok = (data: unknown) => Promise.resolve({ status: 200, data });
const fail = (status: number) =>
  Promise.resolve({ status, error: { error: { code: "x", request_id: "req-1" } } });

/** Every panel answers with one quiet page unless a test overrides it. */
function answerAll(): void {
  listErpnextNegativeOnHandStores.mockImplementation(() =>
    ok({ items: [summary(A, "Cairo Festival City", "fresh", 3)], nextCursor: null }),
  );
  consoleListShiftCloses.mockImplementation(() => ok({ items: [{}, {}], nextCursor: null }));
  listUnknownItems.mockImplementation(() => ok({ items: [{}], next_cursor: null }));
  // RT-1440: no force closes, and the count switch is on (so its row is hidden).
  listAuditEvents.mockImplementation(() => ok({ items: [], next_cursor: null }));
  getCountSessionsSetting.mockImplementation(() => ok({ enabled: true, unmetReadiness: [] }));
}

/** A `shift.force_closed` audit event, as the audit search returns it. */
function closeEvent(id: string, replayed = false) {
  return {
    id,
    occurred_at: "2026-11-16T22:41:00Z",
    actor_user_id: "0198a0c4-0000-7000-8000-000000000e01",
    store_id: A,
    action: "shift.force_closed",
    kind: "change",
    target_type: "shift",
    target_id: `shift-${id}`,
    metadata: {
      shift_id: `shift-${id}`,
      channel: "console",
      actor_role: "owner",
      shift_age_minutes: 5,
      replayed,
    },
  };
}

/** Every audit read the Overview made carries the force-close action filter (no recent-activity read). */
function onlyForceClosedAuditReads(): boolean {
  return listAuditEvents.mock.calls.every(
    ([q]) => (q as { action?: string }).action === "shift.force_closed",
  );
}

function renderOverview(): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <Overview />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function row(label: string): HTMLElement {
  const el = screen.getByText(label).closest("li");
  if (!el) throw new Error(`no ledger row for ${label}`);
  return el as HTMLElement;
}

async function findRow(label: string): Promise<HTMLElement> {
  await screen.findByText(label);
  return row(label);
}

const SHIFT = "Shift-close variances with no recorded approver (last 7 days)";
const UNKNOWN = "Unknown items pending review";
const FORCE_CLOSED = "Shifts closed without a count (last 30 days)";
const READINESS = "Count activation";
const stockLabel = (store: string) => `Stock discrepancies · ${store}`;

describe("Overview panels (RT-559, spec 009)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    for (const fn of [
      listErpnextNegativeOnHandStores,
      consoleListShiftCloses,
      listUnknownItems,
      listAuditEvents,
      getCountSessionsSetting,
      activeContext,
    ]) {
      fn.mockReset();
    }
    storeRows.mockReturnValue([
      { id: A, name: "Cairo Festival City", timezone: "Africa/Cairo" },
      { id: B, name: "Alexandria Corniche", timezone: "Africa/Cairo" },
    ]);
    answerAll();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("AC-1/AC-2: with no active tenant only the title renders and no panel is read", () => {
    activeContext.mockReturnValue({
      context: { active_tenant: null, active_store: null, active_role_code: null },
    });
    renderOverview();
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeTruthy();
    expect(screen.queryByText("Needs your attention")).toBeNull();
    for (const fn of [
      listErpnextNegativeOnHandStores,
      consoleListShiftCloses,
      listUnknownItems,
      listAuditEvents,
      getCountSessionsSetting,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  test("AC-1/AC-3: scope comes first, then one ledger row per panel with a link", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    renderOverview();
    const main = screen.getByRole("heading", { level: 1 }).parentElement as HTMLElement;
    expect(main.textContent).toContain("Northstar Retail");

    const stock = await findRow(stockLabel("Cairo Festival City"));
    expect(within(stock).getByText("Negative items: 3")).toBeTruthy();
    // Healthy stays quiet: no "Fresh snapshot" badge, only the as-of time.
    expect(within(stock).queryByText("Fresh snapshot")).toBeNull();
    expect(within(stock).getByText(/as of/)).toBeTruthy();
    expect(
      within(stock).getByRole("link", { name: "View store discrepancies" }).getAttribute("href"),
    ).toBe(`/next/stock/diff/${A}`);

    const shift = await findRow(SHIFT);
    await within(shift).findByText("Closes: 2");
    expect(within(shift).getByRole("link", { name: "Review closes" }).getAttribute("href")).toBe(
      "/shift-closes?from=2026-10-09&min=0.0001&approval=not_approved",
    );

    const unknown = await findRow(UNKNOWN);
    await within(unknown).findByText("Items: 1");
    expect(within(unknown).getByRole("link", { name: "Review items" }).getAttribute("href")).toBe(
      "/unknown-items",
    );
  });

  test("§6.3: one page per panel with the panel's own filter, never walked", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    consoleListShiftCloses.mockImplementation(() => ok({ items: [{}], nextCursor: "c2" }));
    renderOverview();
    await screen.findByText("Closes: 1 or more");
    expect(consoleListShiftCloses).toHaveBeenCalledTimes(1);
    expect(consoleListShiftCloses).toHaveBeenCalledWith({
      approval: "not_approved",
      min_abs_variance: "0.0001",
      closed_from: "2026-10-09T00:00:00.000Z",
    });
    expect(listUnknownItems).toHaveBeenCalledWith({ status: "pending" });
  });

  test("AC-9: a list with a further page shows 'at least N' of the rows returned", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listUnknownItems.mockImplementation(() =>
      ok({ items: Array.from({ length: 12 }, () => ({})), next_cursor: "c2" }),
    );
    renderOverview();
    const unknown = await findRow(UNKNOWN);
    await within(unknown).findByText("Items: 12 or more");
    expect(listUnknownItems).toHaveBeenCalledTimes(1);
  });

  test("§6.3: an empty page with a cursor is not 'none'", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listUnknownItems.mockImplementation(() => ok({ items: [], next_cursor: "c2" }));
    renderOverview();
    const unknown = await findRow(UNKNOWN);
    await within(unknown).findByText("The list has more to check");
    expect(within(unknown).queryByText("None")).toBeNull();
  });

  test("AC-4: a store with no snapshot or no warehouse mapping is Unknown, never 0", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listErpnextNegativeOnHandStores.mockImplementation(() =>
      ok({
        items: [
          summary(A, "Cairo Festival City", "no_snapshot", 0),
          summary(B, "Alexandria Corniche", "no_warehouse_mapping", 0),
        ],
        nextCursor: null,
      }),
    );
    renderOverview();
    for (const name of ["Cairo Festival City", "Alexandria Corniche"]) {
      const stock = await findRow(stockLabel(name));
      expect(within(stock).getByText("Negative items: Unknown")).toBeTruthy();
      expect(within(stock).getByText("No ERPNext snapshot")).toBeTruthy();
      expect(within(stock).queryByText(/: 0$/)).toBeNull();
      expect(within(stock).queryByText("None")).toBeNull();
    }
  });

  test("a stale snapshot shows its count, the stale state and its as-of time", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listErpnextNegativeOnHandStores.mockImplementation(() =>
      ok({ items: [summary(A, "Cairo Festival City", "stale", 5)], nextCursor: null }),
    );
    renderOverview();
    const stock = await findRow(stockLabel("Cairo Festival City"));
    expect(within(stock).getByText("Negative items: 5")).toBeTruthy();
    expect(within(stock).getByText("Stale snapshot")).toBeTruthy();
    expect(within(stock).getByText(/as of/).textContent).toContain("Oct 15, 2026");
  });

  test("loading: each row shows its own indicator while its read is in flight", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listUnknownItems.mockImplementation(() => new Promise(() => {}));
    renderOverview();
    const unknown = await findRow(UNKNOWN);
    expect(within(unknown).getByText("Loading…")).toBeTruthy();
    await within(await findRow(SHIFT)).findByText("Closes: 2");
  });

  test("AC-5: a failed panel shows an inline error with retry; the others still render", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listUnknownItems.mockImplementationOnce(() => fail(500));
    renderOverview();
    const unknown = await findRow(UNKNOWN);
    await within(unknown).findByText(/^Couldn't load\./);
    expect(within(unknown).queryByText("None")).toBeNull();
    expect(within(unknown).queryByText(/: 0/)).toBeNull();
    await within(await findRow(SHIFT)).findByText("Closes: 2");

    fireEvent.click(within(unknown).getByRole("button", { name: "Retry" }));
    await within(row(UNKNOWN)).findByText("Items: 1");
    expect(listUnknownItems).toHaveBeenCalledTimes(2);
  });

  test("a malformed answer is an error, not an empty list", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listUnknownItems.mockImplementation(() => ok({}));
    renderOverview();
    const unknown = await findRow(UNKNOWN);
    expect(await within(unknown).findByText(/^Couldn't load\./)).toBeTruthy();
    expect(within(unknown).queryByText("None")).toBeNull();
  });

  test("a store summary with a snapshot status outside the contract is an error, not a row", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listErpnextNegativeOnHandStores.mockImplementation(() =>
      ok({ items: [summary(A, "Cairo Festival City", "toString", 0)], nextCursor: null }),
    );
    renderOverview();
    const stock = await findRow("Stock discrepancies");
    await within(stock).findByText(/^Couldn't load\./);
    expect(screen.queryByText(/Cairo Festival City/)).toBeNull();
  });

  test("AC-6: a store manager's 403 panels are omitted, not shown as empty", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    listUnknownItems.mockImplementation(() => fail(403));
    renderOverview();
    await within(await findRow(SHIFT)).findByText("Closes: 2");
    await waitFor(() => expect(screen.queryByText(UNKNOWN)).toBeNull());
  });

  test("AC-6: store staff see no P-1, P-2 or audit link; the API is not asked for P-1/P-2", async () => {
    activeContext.mockReturnValue(ctx("store_staff"));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    expect(screen.queryByText(SHIFT)).toBeNull();
    expect(screen.queryByText(/Stock discrepancies/)).toBeNull();
    expect(listErpnextNegativeOnHandStores).not.toHaveBeenCalled();
    expect(consoleListShiftCloses).not.toHaveBeenCalled();
  });

  test("a 404 on a role-allowed panel omits it too (the backend wins)", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listErpnextNegativeOnHandStores.mockImplementation(() => fail(404));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    await waitFor(() => expect(screen.queryByText(/Stock discrepancies/)).toBeNull());
  });

  test("with every attention panel refused, the ledger says so instead of rendering empty", async () => {
    activeContext.mockReturnValue(ctx("store_staff"));
    listUnknownItems.mockImplementation(() => fail(403));
    listAuditEvents.mockImplementation(() => fail(403));
    renderOverview();
    expect(
      await screen.findByText("No attention items are available to your role here."),
    ).toBeTruthy();
    // RT-970: the pipeline strip is a list too; the attention panel has none.
    const attention = screen.getByRole("region", { name: "Needs your attention" });
    expect(within(attention).queryByRole("list")).toBeNull();
  });

  test("AC-7: an active store narrows every panel, for an owner too", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: A, name: "Cairo Festival City" }));
    listErpnextNegativeOnHandStores.mockImplementation(() =>
      ok({
        items: [
          summary(A, "Cairo Festival City", "fresh", 3),
          summary(B, "Alexandria Corniche", "fresh", 9),
        ],
        nextCursor: null,
      }),
    );
    renderOverview();
    await findRow(stockLabel("Cairo Festival City"));
    await within(row(SHIFT)).findByText("Closes: 2");
    // Oct 10 00:00 in Cairo (the store's zone) is Oct 9 21:00Z.
    expect(consoleListShiftCloses).toHaveBeenCalledWith({
      approval: "not_approved",
      min_abs_variance: "0.0001",
      store_id: A,
      closed_from: "2026-10-09T21:00:00.000Z",
    });
    expect(listUnknownItems).toHaveBeenCalledWith({ status: "pending", store_id: A });
    expect(within(row(SHIFT)).getByRole("link").getAttribute("href")).toBe(
      `/shift-closes?store=${A}&from=2026-10-10&min=0.0001&approval=not_approved`,
    );
    expect(screen.queryByText(/Alexandria Corniche/)).toBeNull();
    expect(screen.queryByText("Negative items: 9")).toBeNull();
  });

  test("AC-7: the active store's stock row is found on a later page", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: B, name: "Alexandria Corniche" }));
    listErpnextNegativeOnHandStores.mockImplementation((q: { cursor?: string }) =>
      q.cursor === "p2"
        ? ok({ items: [summary(B, "Alexandria Corniche", "fresh", 4)], nextCursor: null })
        : ok({ items: [summary(A, "Cairo Festival City", "fresh", 3)], nextCursor: "p2" }),
    );
    renderOverview();
    const stock = await findRow(stockLabel("Alexandria Corniche"));
    expect(within(stock).getByText("Negative items: 4")).toBeTruthy();
    expect(screen.queryByText(/Cairo Festival City/)).toBeNull();
  });

  test("RTV-39: an unmapped active store reads on until a mapped one is seen, and shows once", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: A, name: "Cairo Festival City" }));
    listErpnextNegativeOnHandStores.mockImplementation((q: { cursor?: string }) =>
      q.cursor === "p2"
        ? ok({ items: [summary(B, "Alexandria Corniche", "fresh", 4)], nextCursor: "p3" })
        : ok({
            items: [summary(A, "Cairo Festival City", "no_warehouse_mapping", 0)],
            nextCursor: "p2",
          }),
    );
    renderOverview();
    const stock = await findRow(stockLabel("Cairo Festival City"));
    expect(within(stock).getByText("Negative items: Unknown")).toBeTruthy();
    expect(screen.queryByText(/Alexandria Corniche/)).toBeNull();
    expect(listErpnextNegativeOnHandStores).toHaveBeenCalledTimes(2);
  });

  test("tenant-wide, the stock rows list every store the API returns across pages", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listErpnextNegativeOnHandStores.mockImplementation((q: { cursor?: string }) =>
      q.cursor === "p2"
        ? ok({ items: [summary(B, "Alexandria Corniche", "fresh", 4)], nextCursor: null })
        : ok({ items: [summary(A, "Cairo Festival City", "fresh", 3)], nextCursor: "p2" }),
    );
    renderOverview();
    const first = await findRow(stockLabel("Cairo Festival City"));
    const second = await findRow(stockLabel("Alexandria Corniche"));
    expect(within(first).getByText("Negative items: 3")).toBeTruthy();
    expect(within(second).getByText("Negative items: 4")).toBeTruthy();
    expect(listErpnextNegativeOnHandStores).toHaveBeenCalledTimes(2);
  });

  test("AC-8: a store-scoped user sees only their granted store, never another's name, and no ERPNext stock-discrepancy row (D10b)", async () => {
    // Two-store tenant; the manager is granted A only. Under D10b stock discrepancies are hidden and not read.
    activeContext.mockReturnValue(ctx("store_manager", { id: A, name: "Cairo Festival City" }));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    expect(screen.queryByText(stockLabel("Cairo Festival City"))).toBeNull();
    expect(screen.queryByText(/Alexandria Corniche/)).toBeNull();
    expect(listErpnextNegativeOnHandStores).not.toHaveBeenCalled();
    for (const call of [...consoleListShiftCloses.mock.calls, ...listUnknownItems.mock.calls]) {
      expect(call[0]).toMatchObject({ store_id: A });
    }
  });

  test("AC-10: owner and tenant_admin get a plain link to /audit; recent activity is not read", async () => {
    for (const role of ["owner", "tenant_admin"]) {
      activeContext.mockReturnValue(ctx(role));
      const { unmount } = render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <Overview />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await within(await findRow(UNKNOWN)).findByText("Items: 1");
      const link = screen.getByRole("link", { name: "Audit" });
      expect(link.getAttribute("href")).toBe("/audit");
      // RT-965: the link sits under a section heading, not orphaned.
      const heading = screen.getByRole("heading", { name: "Who changed what" });
      expect(link.closest("section")?.contains(heading)).toBe(true);
      unmount();
    }
    // P-5 is deferred (OD-009-3, RT-567): no recent-activity list. The only audit read is the
    // filtered count of shifts closed without a count (RT-1440), never an unfiltered page.
    expect(onlyForceClosedAuditReads()).toBe(true);
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("AC-10: other roles get no audit link", async () => {
    for (const role of ["store_manager", "store_staff"]) {
      activeContext.mockReturnValue(ctx(role));
      const { unmount } = render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <Overview />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await within(await findRow(UNKNOWN)).findByText("Items: 1");
      expect(screen.queryByRole("link", { name: "Audit" })).toBeNull();
      unmount();
    }
    expect(onlyForceClosedAuditReads()).toBe(true);
  });

  test("RT-1440: shifts closed without a count are counted from the audit search over the last 30 days, with a link to the list", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listAuditEvents.mockImplementation(() =>
      ok({ items: [closeEvent("e1"), closeEvent("e2"), closeEvent("e3")], next_cursor: null }),
    );
    renderOverview();
    const r = await findRow(FORCE_CLOSED);
    await within(r).findByText("Closes without a count: 3");
    expect(listAuditEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "shift.force_closed",
        limit: 200,
        from: expect.any(String),
      }),
    );
    expect(
      within(r).getByRole("link", { name: "Review closes without a count" }).getAttribute("href"),
    ).toBe("/shifts/force-closed");
  });

  test("RT-1440: with an active store the row's link keeps that store, so the list matches the count", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: A, name: "Cairo Festival City" }));
    listAuditEvents.mockImplementation(() => ok({ items: [closeEvent("e1")], next_cursor: null }));
    renderOverview();
    const r = await findRow(FORCE_CLOSED);
    await within(r).findByText("Closes without a count: 1");
    expect(
      within(r).getByRole("link", { name: "Review closes without a count" }).getAttribute("href"),
    ).toBe(`/shifts/force-closed?store=${A}`);
  });

  test("RT-1440: a replayed audit row is not counted, so the count matches the list it links to", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listAuditEvents.mockImplementation(() =>
      ok({
        items: [closeEvent("e1"), closeEvent("e2", true), closeEvent("e3")],
        next_cursor: null,
      }),
    );
    renderOverview();
    await within(await findRow(FORCE_CLOSED)).findByText("Closes without a count: 2");
  });

  test("RT-1440: a full page of force closes reads 'or more', never an exact count it cannot prove", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listAuditEvents.mockImplementation(() =>
      ok({ items: [closeEvent("e1"), closeEvent("e2")], next_cursor: "c2" }),
    );
    renderOverview();
    await within(await findRow(FORCE_CLOSED)).findByText("Closes without a count: 2 or more");
  });

  test("RT-1440: count-activation blockers show their count and link to Organization › Features; hidden once the switch is on", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: A, name: "Cairo Festival City" }));
    getCountSessionsSetting.mockImplementation(() =>
      ok({
        enabled: false,
        unmetReadiness: [{ code: "connector_not_seen" }, { code: "store_warehouse_unmapped" }],
      }),
    );
    renderOverview();
    const r = await findRow(READINESS);
    await within(r).findByText("Blockers: 2");
    expect(within(r).getByRole("link", { name: "Review blockers" }).getAttribute("href")).toBe(
      "/next/org/features#d-org-f-counts",
    );
  });

  test("RT-1440: the readiness row is hidden when the switch is on", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    expect(screen.queryByText(READINESS)).toBeNull();
  });

  test("RT-1440: the readiness setting is never read for a store_manager", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    expect(getCountSessionsSetting).not.toHaveBeenCalled();
    expect(screen.queryByText(READINESS)).toBeNull();
  });

  test("NG-7: one refresh control re-reads every panel", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    await within(row(SHIFT)).findByText("Closes: 2");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      for (const fn of [
        listErpnextNegativeOnHandStores,
        consoleListShiftCloses,
        listUnknownItems,
      ]) {
        expect(fn).toHaveBeenCalledTimes(2);
      }
    });
  });

  test("AC-12: a tenant change re-reads every panel; no row from the old tenant stays", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    const qc = createQueryClient();
    // A fresh element per render: the mocked context is not reactive.
    const tree = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Overview />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(tree());
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    await findRow(stockLabel("Cairo Festival City"));

    listUnknownItems.mockImplementation(() => ok({ items: [{}, {}, {}, {}], next_cursor: null }));
    listErpnextNegativeOnHandStores.mockImplementation(() =>
      ok({ items: [summary(B, "Alexandria Corniche", "fresh", 6)], nextCursor: null }),
    );
    activeContext.mockReturnValue({
      context: {
        active_tenant: { id: "t2", name: "Helios Markets" },
        active_store: null,
        active_role_code: "owner",
      },
    });
    rerender(tree());
    await within(row(UNKNOWN)).findByText("Items: 4");
    await findRow(stockLabel("Alexandria Corniche"));
    expect(screen.queryByText(stockLabel("Cairo Festival City"))).toBeNull();
    expect(screen.queryByText("Items: 1")).toBeNull();
    for (const fn of [listErpnextNegativeOnHandStores, consoleListShiftCloses, listUnknownItems]) {
      expect(fn).toHaveBeenCalledTimes(2);
    }
  });

  test("RT-1076: a role change in the same tenant re-reads every panel; no answer of the old role is shown", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    const qc = createQueryClient();
    const tree = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Overview />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(tree());
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    await findRow(stockLabel("Cairo Festival City"));
    await findRow(SHIFT);

    // Same tenant, same store: only the role changes, to one the server answers differently.
    listUnknownItems.mockImplementation(() => ok({ items: [{}, {}, {}, {}], next_cursor: null }));
    activeContext.mockReturnValue(ctx("store_staff"));
    rerender(tree());
    await within(row(UNKNOWN)).findByText("Items: 4");
    expect(screen.queryByText("Items: 1")).toBeNull();
    // The panels the new role may not read are gone, not served from the owner's cache.
    expect(screen.queryByText(SHIFT)).toBeNull();
    expect(screen.queryByText(/Stock discrepancies/)).toBeNull();
    expect(listUnknownItems).toHaveBeenCalledTimes(2);
  });

  test("RT-1076: two roles that may both read a panel still do not share one cached answer", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    const qc = createQueryClient();
    const tree = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Overview />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(tree());
    await within(await findRow(UNKNOWN)).findByText("Items: 1");

    listUnknownItems.mockImplementation(() => ok({ items: [{}, {}], next_cursor: null }));
    activeContext.mockReturnValue(ctx("tenant_admin"));
    rerender(tree());
    await within(row(UNKNOWN)).findByText("Items: 2");
    for (const fn of [listErpnextNegativeOnHandStores, consoleListShiftCloses, listUnknownItems]) {
      expect(fn).toHaveBeenCalledTimes(2);
    }
  });

  test("a malformed store roster does not break the page; the window falls back to UTC", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: A, name: "Cairo Festival City" }));
    storeRows.mockReturnValue({});
    renderOverview();
    await within(await findRow(SHIFT)).findByText("Closes: 2");
    expect(consoleListShiftCloses).toHaveBeenCalledWith(
      expect.objectContaining({ store_id: A, closed_from: "2026-10-09T00:00:00.000Z" }),
    );
  });

  test("a11y: Refresh keeps keyboard focus while it runs and announces it politely", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    listUnknownItems.mockImplementation(() => new Promise(() => {}));
    const button = screen.getByRole("button", { name: "Refresh" });
    button.focus();
    fireEvent.click(button);
    const busy = await screen.findByRole("button", { name: "Refreshing…" });
    // aria-disabled, not disabled: a disabled button drops focus to <body> (WCAG 2.4.3).
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(busy);
    expect(screen.getByRole("status").textContent).toBe("Refreshing…");
    fireEvent.click(busy);
    expect(listUnknownItems).toHaveBeenCalledTimes(2);
  });

  test("a11y: each ledger link is described by its row label (repeated link names)", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    listErpnextNegativeOnHandStores.mockImplementation(() =>
      ok({
        items: [summary(A, "Cairo Festival City"), summary(B, "Alexandria Corniche")],
        nextCursor: null,
      }),
    );
    renderOverview();
    await findRow(stockLabel("Alexandria Corniche"));
    const links = screen.getAllByRole("link", { name: "View store discrepancies" });
    expect(links).toHaveLength(2);
    const described = links.map((link) => {
      const id = link.getAttribute("aria-describedby") ?? "";
      return document.getElementById(id)?.textContent;
    });
    expect(described).toEqual([
      stockLabel("Cairo Festival City"),
      stockLabel("Alexandria Corniche"),
    ]);
  });

  test("Refresh moves the shift window forward when the store's day has changed", async () => {
    activeContext.mockReturnValue(ctx("owner", { id: A, name: "Cairo Festival City" }));
    renderOverview();
    await within(await findRow(SHIFT)).findByText("Closes: 2");
    expect(consoleListShiftCloses).toHaveBeenLastCalledWith(
      expect.objectContaining({ closed_from: "2026-10-09T21:00:00.000Z" }),
    );
    // A day later in Cairo: the window must start a day later too.
    vi.setSystemTime(new Date("2026-10-16T22:30:00Z"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(consoleListShiftCloses).toHaveBeenLastCalledWith(
        expect.objectContaining({ closed_from: "2026-10-10T21:00:00.000Z" }),
      ),
    );
    expect(within(row(SHIFT)).getByRole("link").getAttribute("href")).toContain("from=2026-10-11");
    // No extra read of the stale window: one call for the old day, one for the new.
    expect(consoleListShiftCloses).toHaveBeenCalledTimes(2);
    expect(consoleListShiftCloses.mock.calls.map(([q]) => q.closed_from)).toEqual([
      "2026-10-09T21:00:00.000Z",
      "2026-10-10T21:00:00.000Z",
    ]);
  });

  test("AC-11: P-6 is omitted when the summary read is refused", async () => {
    activeContext.mockReturnValue(ctx("owner"));
    renderOverview();
    await within(await findRow(UNKNOWN)).findByText("Items: 1");
    expect(screen.queryByRole("heading", { name: /received sales/i })).toBeNull();
  });
});
