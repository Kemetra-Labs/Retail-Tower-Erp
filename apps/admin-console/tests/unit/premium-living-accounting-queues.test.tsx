import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  OTHER_STORE,
  QUARANTINE_REF,
  REQUEST_ID,
  STORE,
  ctx,
  failure,
  ok,
  quarantined,
} from "./sale-quarantine-fixtures";
import { repairItem } from "./sale-sync-fixtures";

/**
 * RT-1708 phase 4 (Premium Living, Accounting; DESIGN.md §13.5, §13.5a D10, §14.9): the sales
 * needing repair queue and the sale quarantine queue (list and item) opt into the scoped layer
 * (`pl-scope pl-ops`) without changing a read, a gate or a state. Pinned here: owner and
 * tenant_admin read; store_manager and store_staff get the shared no-access state on the pair and
 * make no data request; every page state (no tenant, loading, error, not found, empty, loaded)
 * renders on the scoped surface; a state this build does not know is shown as Unknown and offers
 * nothing; the queues invent no count. Each test awaits the state's own text before it judges the
 * scope, because the loading surface carries the pair too.
 */
const sync = {
  consoleGetSaleSyncStatus: vi.fn(),
  consoleGetSaleAuditTimeline: vi.fn(),
  consoleListNeedsRepair: vi.fn(),
  consoleRepairSaleSync: vi.fn(),
};
vi.mock("@/lib/sale-sync-ops-queries", () => ({
  consoleGetSaleSyncStatus: (...a: unknown[]) => sync.consoleGetSaleSyncStatus(...a),
  consoleGetSaleAuditTimeline: (...a: unknown[]) => sync.consoleGetSaleAuditTimeline(...a),
  consoleListNeedsRepair: (...a: unknown[]) => sync.consoleListNeedsRepair(...a),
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
const listStores = vi.fn();
const readStore = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return {
    ...actual,
    listStores: (...a: unknown[]) => listStores(...a),
    readStore: (...a: unknown[]) => readStore(...a),
  };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { QuarantineDetail } from "@/sale-quarantine/QuarantineDetail";
import { QuarantineList } from "@/sale-quarantine/QuarantineList";
import { NeedsRepairList } from "@/sale-sync/NeedsRepairList";

const stores = [
  { id: STORE, code: "CAI", name: "Cairo Festival", timezone: "Africa/Cairo", is_active: true },
  { id: OTHER_STORE, code: "ALX", name: "Alexandria", timezone: "Africa/Cairo", is_active: true },
];
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/sales-needing-repair" element={<NeedsRepairList />} />
          <Route path="/quarantined-sales" element={<QuarantineList />} />
          <Route path="/quarantined-sales/:quarantineRef" element={<QuarantineDetail />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");
const allRequests = [
  ...Object.values(sync),
  ...Object.values(quarantine),
  listStores,
  readStore,
] as const;

beforeEach(() => {
  for (const fn of allRequests) fn.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  listStores.mockResolvedValue({ status: 200, data: stores });
  readStore.mockResolvedValue({ status: 200, data: stores[0] });
  sync.consoleListNeedsRepair.mockResolvedValue(page([repairItem()]));
  quarantine.consoleListQuarantinedSales.mockResolvedValue(page([quarantined()]));
  quarantine.consoleGetQuarantinedSale.mockResolvedValue(ok(quarantined()));
});
afterEach(cleanup);

const URLS = [
  "/sales-needing-repair",
  "/quarantined-sales",
  `/quarantined-sales/${QUARANTINE_REF}`,
] as const;

describe("RT-1708 phase 4 queues: owner and tenant_admin read, on the scoped surface", () => {
  test.each(["owner", "tenant_admin"])("%s: the repair queue renders on the pair", async (role) => {
    activeContext.mockReturnValue(ctx(role));
    const c = renderAt("/sales-needing-repair");
    expect(await screen.findByRole("table")).toBeDefined();
    expect(scopedSurface(c)?.classList.contains("sale-sync-surface")).toBe(true);
    expect(c.querySelector(".list-band")).not.toBeNull();
    expect(sync.consoleListNeedsRepair).toHaveBeenCalled();
  });

  test.each(["owner", "tenant_admin"])(
    "%s: the quarantine list and the item render on the pair",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const list = renderAt("/quarantined-sales");
      expect(await screen.findByRole("link", { name: "Open item POS-CAI-0042" })).toBeDefined();
      expect(scopedSurface(list)?.classList.contains("sale-sync-surface")).toBe(true);
      cleanup();
      const item = renderAt(`/quarantined-sales/${QUARANTINE_REF}`);
      expect(await screen.findByRole("heading", { level: 1, name: /POS-CAI-0042/ })).toBeDefined();
      expect(scopedSurface(item)?.classList.contains("quarantine-surface")).toBe(true);
    },
  );

  test("the intro link to the other queue is a plain link inside the scoped, marked surface (sage role)", async () => {
    const c = renderAt("/sales-needing-repair");
    await screen.findByRole("table");
    const link = screen.getByRole("link", { name: /sales the till could not send/i });
    expect(link.getAttribute("class")).toBeNull();
    expect(link.closest(".pl-scope.pl-ops.sale-sync-surface")).not.toBeNull();
    expect(scoped(c)).not.toBeNull();
  });
});

describe("RT-1708 phase 4 queues: other roles are refused on the pair and nothing is requested", () => {
  test.each(["store_manager", "store_staff"])(
    "%s: the shared no-access state is on the pair at every queue URL",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      for (const url of URLS) {
        const c = renderAt(url);
        expect(await screen.findByRole("heading", { name: /no assigned access/i })).toBeDefined();
        expect(scoped(c)).not.toBeNull();
        cleanup();
      }
      for (const fn of allRequests) expect(fn).not.toHaveBeenCalled();
    },
  );

  test.each(URLS)(
    "no active tenant at %s: the prompt is on the pair and nothing is requested",
    async (url) => {
      activeContext.mockReturnValue(ctx("owner", false));
      const c = renderAt(url);
      expect(await screen.findByText(/^Select a tenant to view /)).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      for (const fn of allRequests) expect(fn).not.toHaveBeenCalled();
    },
  );
});

describe("RT-1708 phase 4 queues: every state is on the scoped surface", () => {
  test("loading: the queue surface already carries the pair", () => {
    sync.consoleListNeedsRepair.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt("/sales-needing-repair"))).not.toBeNull();
    cleanup();
    quarantine.consoleGetQuarantinedSale.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt(`/quarantined-sales/${QUARANTINE_REF}`))).not.toBeNull();
  });

  test("empty: the repair queue says nothing needs repair, never a zero count, and stays scoped", async () => {
    sync.consoleListNeedsRepair.mockResolvedValue(page([]));
    const c = renderAt("/sales-needing-repair");
    expect(await screen.findByText("No open sales need repair.")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("empty: the quarantine list says so and stays scoped", async () => {
    quarantine.consoleListQuarantinedSales.mockResolvedValue(page([]));
    const c = renderAt("/quarantined-sales");
    expect(await screen.findByText("No open sales the till could not send.")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("a failed read is a stated error with the request id, not an empty queue", async () => {
    sync.consoleListNeedsRepair.mockResolvedValue(failure(500));
    const a = renderAt("/sales-needing-repair");
    expect(await screen.findByText("Sales needing repair could not be loaded.")).toBeDefined();
    expect(screen.queryByText("No open sales need repair.")).toBeNull();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    quarantine.consoleListQuarantinedSales.mockResolvedValue(failure(500));
    const b = renderAt("/quarantined-sales");
    expect(
      await screen.findByText("Sales the till could not send could not be loaded."),
    ).toBeDefined();
    expect(screen.queryByText("No open sales the till could not send.")).toBeNull();
    expect(scopedSurface(b)).not.toBeNull();
    expect(document.body.textContent).toContain(REQUEST_ID);
  });

  test("an item that is gone or out of scope reads as not found, on the pair, with no action", async () => {
    quarantine.consoleGetQuarantinedSale.mockResolvedValue(failure(404));
    const c = renderAt(`/quarantined-sales/${QUARANTINE_REF}`);
    expect(await screen.findByText(/was not found or is not available to you/)).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Close without recording" })).toBeNull();
  });

  test("an invalid item reference reads as not found and requests nothing", async () => {
    const c = renderAt("/quarantined-sales/not-a-uuid");
    expect(await screen.findByText(/was not found or is not available to you/)).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(quarantine.consoleGetQuarantinedSale).not.toHaveBeenCalled();
  });

  test("a state this build does not know is Unknown, drawn on the marked surface, and offers no action", async () => {
    quarantine.consoleGetQuarantinedSale.mockResolvedValue(
      ok(quarantined({ state: "reopened" as never })),
    );
    const c = renderAt(`/quarantined-sales/${QUARANTINE_REF}`);
    expect(await screen.findByRole("heading", { level: 1, name: /POS-CAI-0042/ })).toBeDefined();
    const root = scopedSurface(c) as HTMLElement;
    expect(root.classList.contains("quarantine-surface")).toBe(true);
    // The words stay «Unknown state»; the dashed style is the layer's rule for this badge.
    // Every danger badge on this surface is the unknown state's (a known state has another tone).
    const badges = [...root.querySelectorAll(".badge--danger")];
    expect(badges.length).toBeGreaterThan(0);
    for (const badge of badges) expect(badge.textContent).toBe("Unknown state");
    expect(within(root).queryByRole("button", { name: "Close without recording" })).toBeNull();
    expect(within(root).queryByRole("button", { name: "Record the sale" })).toBeNull();
  });

  test("a known open item keeps its two actions for the owner", async () => {
    const c = renderAt(`/quarantined-sales/${QUARANTINE_REF}`);
    expect(await screen.findByRole("heading", { level: 1, name: /POS-CAI-0042/ })).toBeDefined();
    expect(screen.getByRole("button", { name: "Close without recording" })).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
  });
});

describe("RT-1708 phase 4 queues: only the unknown state is drawn as the danger badge on the item page", () => {
  test.each(["open", "captured", "already-captured", "written-off"])(
    "known state %s has no danger badge, so the dashed unknown rule never matches it",
    async (state) => {
      quarantine.consoleGetQuarantinedSale.mockResolvedValue(
        ok(quarantined({ state: state as never })),
      );
      const c = renderAt(`/quarantined-sales/${QUARANTINE_REF}`);
      expect(await screen.findByRole("heading", { level: 1, name: /POS-CAI-0042/ })).toBeDefined();
      expect(c.querySelector(".badge--danger")).toBeNull();
    },
  );
});
