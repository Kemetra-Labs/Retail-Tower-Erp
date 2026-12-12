import { setLocale } from "@/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { domain, INSTANCE_A, healthView, instance } from "./erp-status-fixtures";
import { QUARANTINE_REF, quarantined } from "./sale-quarantine-fixtures";
import { SALE, STORE, repairItem, syncStatus, timeline } from "./sale-sync-fixtures";

/**
 * RT-1786 (Books W1) the Books writes on the classic hooks, API mocked: each is offered only while
 * the server state allows it, asks first and names the record, sends one request per confirm, replays
 * the same Idempotency-Key after an unconfirmed answer or a 429, takes a new key for a changed
 * write-off reason, and offers only Close after a final answer.
 *
 * (Setup shared with vnext-books-states.test.tsx: RT-1785 the Books views on their real hooks, with the API mocked: the truth rules of
 * the plan (no combined "ERP OK", "no signal" never reads connected, the server `detail` verbatim
 * and direction-isolated, an unknown quarantine state offers nothing, a malformed filter or record
 * reference is never sent).)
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
import { ShellProvider } from "@/next/frame/context";
import BooksPage from "@/next/pages/BooksPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";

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

function mount(path: string) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider value={{ adapter, workspaces: [], pickScope: async () => true }}>
          <OverlayRootProvider value={document.body}>
            <Routes>
              <Route path="/next/books/:view?/:item?" element={<BooksPage />} />
            </Routes>
          </OverlayRootProvider>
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
        domain({ domain: "reconciliation", status: "attention", headlineCount: 2 }),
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

const keyOf = (fn: ReturnType<typeof vi.fn>, call: number, arg: number) =>
  fn.mock.calls[call]?.[arg] as string;

async function openSale() {
  mount(`/next/books/repair?sel=${SALE}`);
  const insp = await screen.findByRole("complementary");
  fireEvent.click(await within(insp).findByRole("button", { name: "Request repair" }));
  return screen.findByRole("alertdialog");
}

describe("Books W1: request a sync repair", () => {
  test("not offered when the status is not repairable", async () => {
    sync.consoleGetSaleSyncStatus.mockResolvedValue(ok(syncStatus({ syncStatus: "synced" })));
    mount(`/next/books/repair?sel=${SALE}`);
    const insp = await screen.findByRole("complementary");
    await waitFor(() => expect(sync.consoleGetSaleSyncStatus).toHaveBeenCalled());
    await screen.findAllByText("POS-CAI-0042");
    expect(within(insp).queryByRole("button", { name: "Request repair" })).toBeNull();
  });

  test("the dialog names the sale; Cancel sends nothing", async () => {
    const dialog = await openSale();
    expect(dialog.textContent).toContain("POS-CAI-0042");
    expect(document.activeElement?.textContent).toBe("Cancel");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sync.consoleRepairSaleSync).not.toHaveBeenCalled();
  });

  test("a double click sends one request; the answer is final and offers only Close", async () => {
    let answer: (v: unknown) => void = () => {};
    sync.consoleRepairSaleSync.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    const dialog = await openSale();
    const confirm = within(dialog).getByRole("button", { name: "Confirm repair" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(sync.consoleRepairSaleSync).toHaveBeenCalledTimes(1);
    answer(ok(syncStatus({ syncStatus: "failed-retryable" })));
    expect(await within(dialog).findByRole("status")).toBeTruthy();
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Close"]);
  });

  test("after an unconfirmed answer, Confirm again replays the same key; a 429 keeps it too", async () => {
    sync.consoleRepairSaleSync
      .mockResolvedValueOnce({ status: 503, error: {} })
      .mockResolvedValueOnce({ status: 429, retryAfter: 5, error: {} })
      .mockResolvedValueOnce(ok(syncStatus({ syncStatus: "failed-retryable" })));
    const dialog = await openSale();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm repair" }));
    expect(
      await within(dialog).findByText(/Not confirmed: the server may have acted/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm again" }));
    await waitFor(() => expect(sync.consoleRepairSaleSync).toHaveBeenCalledTimes(2));
    await within(dialog).findByText(/5/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm again" }));
    await waitFor(() => expect(sync.consoleRepairSaleSync).toHaveBeenCalledTimes(3));
    const first = keyOf(sync.consoleRepairSaleSync, 0, 1);
    expect(first).toBeTruthy();
    expect(keyOf(sync.consoleRepairSaleSync, 1, 1)).toBe(first);
    expect(keyOf(sync.consoleRepairSaleSync, 2, 1)).toBe(first);
  });

  test("a key conflict shows the classic message; the next confirm takes a new key", async () => {
    sync.consoleRepairSaleSync.mockResolvedValueOnce({
      status: 409,
      error: { error: { code: "idempotency_key_conflict", message: "x", request_id: "req-9" } },
    });
    sync.consoleRepairSaleSync.mockResolvedValueOnce(
      ok(syncStatus({ syncStatus: "failed-retryable" })),
    );
    const dialog = await openSale();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm repair" }));
    expect(await within(dialog).findByText(/req-9/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm repair" }));
    await waitFor(() => expect(sync.consoleRepairSaleSync).toHaveBeenCalledTimes(2));
    expect(keyOf(sync.consoleRepairSaleSync, 1, 1)).not.toBe(
      keyOf(sync.consoleRepairSaleSync, 0, 1),
    );
    expect(await within(dialog).findByRole("status")).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Close"]);
  });

  test("Escape while the repair is in flight keeps the dialog and the inspector", async () => {
    let answer: (v: unknown) => void = () => {};
    sync.consoleRepairSaleSync.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    const dialog = await openSale();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm repair" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByRole("complementary")).toBeTruthy();
    answer(ok(syncStatus({ syncStatus: "failed-retryable" })));
    expect(await within(dialog).findByRole("status")).toBeTruthy();
  });
});

async function openItem(path = `/next/books/refused?sel=${QUARANTINE_REF}`) {
  mount(path);
  return screen.findByRole("button", { name: "Record the sale" });
}

describe("Books W1: record the sale", () => {
  test("offered only for an open item", async () => {
    const done = quarantined({ state: "captured" });
    quarantine.consoleListQuarantinedSales.mockResolvedValue(page([done]));
    quarantine.consoleGetQuarantinedSale.mockResolvedValue(ok(done));
    mount(`/next/books/refused?sel=${QUARANTINE_REF}`);
    await waitFor(() => expect(quarantine.consoleGetQuarantinedSale).toHaveBeenCalled());
    await screen.findAllByText("sale_tender_mismatch");
    expect(screen.queryByRole("button", { name: "Record the sale" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close without recording" })).toBeNull();
  });

  test("the dialog names store, till, POS reference and total; captured is recorded", async () => {
    quarantine.consoleRepairQuarantinedSale.mockResolvedValue(
      ok(
        quarantined({
          state: "captured",
          lastRepair: { at: "2026-11-20T10:00:00Z", outcome: "captured" } as never,
        }),
      ),
    );
    fireEvent.click(await openItem());
    const dialog = await screen.findByRole("alertdialog");
    for (const text of ["Nasr City", "POS-CAI-0042", "1,250.50"]) {
      expect(dialog.textContent).toContain(text);
    }
    fireEvent.click(
      within(dialog).getAllByRole("button", { name: "Record the sale" })[0] as HTMLElement,
    );
    await waitFor(() => expect(quarantine.consoleRepairQuarantinedSale).toHaveBeenCalledTimes(1));
    expect(await within(dialog).findByRole("status")).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Close"]);
  });

  test("a refused repair names the reason and the item stays open", async () => {
    quarantine.consoleRepairQuarantinedSale.mockResolvedValue(
      ok(
        quarantined({
          lastRepair: {
            at: "2026-11-20T10:00:00Z",
            outcome: "refused",
            errorCode: "repair_operator_unproven",
            httpStatus: 422,
          } as never,
        }),
      ),
    );
    fireEvent.click(await openItem());
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(dialog).getAllByRole("button", { name: "Record the sale" })[0] as HTMLElement,
    );
    await waitFor(() => expect(quarantine.consoleRepairQuarantinedSale).toHaveBeenCalled());
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    // The item stays open: a second ask starts clean and can be sent.
    fireEvent.click(await screen.findByRole("button", { name: "Record the sale" }));
    const again = await screen.findByRole("alertdialog");
    expect(within(again).queryByRole("alert")).toBeNull();
    fireEvent.click(
      within(again).getAllByRole("button", { name: "Record the sale" })[0] as HTMLElement,
    );
    await waitFor(() => expect(quarantine.consoleRepairQuarantinedSale).toHaveBeenCalledTimes(2));
    const fn = quarantine.consoleRepairQuarantinedSale;
    expect(keyOf(fn, 1, 1)).not.toBe(keyOf(fn, 0, 1));
  });
});

describe("Books W1: close without recording", () => {
  async function openSheet() {
    await openItem();
    fireEvent.click(screen.getByRole("button", { name: "Close without recording" }));
    return screen.findByRole("dialog");
  }

  test("the reason is required; nothing is sent without it", async () => {
    const sheet = await openSheet();
    expect(sheet.textContent).toContain("This cannot be undone.");
    fireEvent.click(within(sheet).getByRole("button", { name: "Close without recording" }));
    expect(await within(sheet).findByText("Enter the reason for closing.")).toBeTruthy();
    expect(quarantine.consoleWriteOffQuarantinedSale).not.toHaveBeenCalled();
  });

  test("a reason over 500 characters is refused at once", async () => {
    const sheet = await openSheet();
    fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "x".repeat(501) } });
    expect(await within(sheet).findByText(/longer than 500/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close without recording" }));
    expect(quarantine.consoleWriteOffQuarantinedSale).not.toHaveBeenCalled();
  });

  test("unconfirmed replays the key; a changed reason takes a new one; written-off offers only Close", async () => {
    quarantine.consoleWriteOffQuarantinedSale
      .mockResolvedValueOnce({ status: 500, error: {} })
      .mockResolvedValueOnce({ status: 500, error: {} })
      .mockResolvedValueOnce({ status: 500, error: {} })
      .mockResolvedValueOnce(ok(quarantined({ state: "written-off" })));
    const sheet = await openSheet();
    const box = within(sheet).getByRole("textbox");
    fireEvent.change(box, { target: { value: "Test sale at opening" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Close without recording" }));
    expect(await within(sheet).findByText(/Not confirmed/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm again" }));
    await waitFor(() => expect(quarantine.consoleWriteOffQuarantinedSale).toHaveBeenCalledTimes(2));
    await within(sheet).findByText(/Not confirmed/);
    fireEvent.change(box, { target: { value: "Duplicate of another sale" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Close without recording" }));
    await waitFor(() => expect(quarantine.consoleWriteOffQuarantinedSale).toHaveBeenCalledTimes(3));
    await within(sheet).findByText(/Not confirmed/);
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm again" }));
    await waitFor(() => expect(quarantine.consoleWriteOffQuarantinedSale).toHaveBeenCalledTimes(4));
    const fn = quarantine.consoleWriteOffQuarantinedSale;
    expect(fn.mock.calls[0]?.[1]).toBe("Test sale at opening");
    expect(keyOf(fn, 1, 2)).toBe(keyOf(fn, 0, 2));
    expect(fn.mock.calls[2]?.[1]).toBe("Duplicate of another sale");
    expect(keyOf(fn, 2, 2)).not.toBe(keyOf(fn, 0, 2));
    expect(keyOf(fn, 3, 2)).toBe(keyOf(fn, 2, 2));
    expect(await within(sheet).findByRole("status")).toBeTruthy();
    const footer = within(sheet)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(footer).not.toContain("Close without recording");
  });

  test("a rejected reason can be edited and sent again with a new key", async () => {
    quarantine.consoleWriteOffQuarantinedSale
      .mockResolvedValueOnce({
        status: 400,
        error: { error: { code: "validation_failed", message: "x", request_id: "req-4" } },
      })
      .mockResolvedValueOnce(ok(quarantined({ state: "written-off" })));
    const sheet = await openSheet();
    const box = within(sheet).getByRole("textbox");
    fireEvent.change(box, { target: { value: "Bad reason" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Close without recording" }));
    expect(await within(sheet).findByText(/req-4/)).toBeTruthy();
    fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "Better reason" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Close without recording" }));
    await waitFor(() => expect(quarantine.consoleWriteOffQuarantinedSale).toHaveBeenCalledTimes(2));
    const fn = quarantine.consoleWriteOffQuarantinedSale;
    expect(fn.mock.calls[1]?.[1]).toBe("Better reason");
    expect(keyOf(fn, 1, 2)).not.toBe(keyOf(fn, 0, 2));
    expect(await within(sheet).findByRole("status")).toBeTruthy();
  });
});

describe("RT-1750: the kept classic refused-sale page stays reachable", () => {
  const allowed = adapter.allowedPaths as Set<string>;
  afterEach(() => allowed.delete("/quarantined-sales"));
  const classicLink = () =>
    screen.queryByRole("link", { name: "Open the refused sale in the current console" });

  test.each([
    ["inspector", `/next/books/refused?sel=${QUARANTINE_REF}`],
    ["record page", `/next/books/refused/${QUARANTINE_REF}`],
  ])("the %s links to it when the role may open it", async (_, path) => {
    allowed.add("/quarantined-sales");
    mount(path);
    await screen.findAllByText("sale_tender_mismatch");
    expect(
      await screen.findByRole("link", { name: "Open the refused sale in the current console" }),
    ).toHaveProperty("href", expect.stringContaining(`/quarantined-sales/${QUARANTINE_REF}`));
  });

  test("no link when the role may not open the classic page", async () => {
    mount(`/next/books/refused/${QUARANTINE_REF}`);
    await screen.findAllByText("sale_tender_mismatch");
    expect(classicLink()).toBeNull();
  });
});
