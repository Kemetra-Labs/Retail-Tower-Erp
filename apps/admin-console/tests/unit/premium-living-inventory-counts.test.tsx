import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const count = vi.hoisted(() => ({
  listCountSessions: vi.fn(),
  getCountSession: vi.fn(),
  createCountSession: vi.fn(),
  recordCountObservations: vi.fn(),
  takeCountCut: vi.fn(),
  submitCountSession: vi.fn(),
  listCountVarianceLines: vi.fn(),
  requestCountRecount: vi.fn(),
  approveCountSession: vi.fn(),
  cancelCountSession: vi.fn(),
  listCountLateEventFindings: vi.fn(),
  getCountSelfApprovalSetting: vi.fn(),
  setCountSelfApprovalSetting: vi.fn(),
  getCountSessionsSetting: vi.fn(),
  setCountSessionsSetting: vi.fn(),
}));
vi.mock("@/lib/count-session-queries", () => count);
const inv = {
  listStockLocations: vi.fn(),
  getOnHand: vi.fn(),
  listStoreMovements: vi.fn(),
  listTrackingIdentities: vi.fn(),
};
vi.mock("@/lib/inventory-queries", () => ({
  listStockLocations: (...a: unknown[]) => inv.listStockLocations(...a),
  getOnHand: (...a: unknown[]) => inv.getOnHand(...a),
  listStoreMovements: (...a: unknown[]) => inv.listStoreMovements(...a),
  listTrackingIdentities: (...a: unknown[]) => inv.listTrackingIdentities(...a),
}));
const catalog = { consoleListCatalogProducts: vi.fn(), consoleGetCatalogProduct: vi.fn() };
vi.mock("@/lib/catalog-queries", () => ({
  consoleListCatalogProducts: (...a: unknown[]) => catalog.consoleListCatalogProducts(...a),
  consoleGetCatalogProduct: (...a: unknown[]) => catalog.consoleGetCatalogProduct(...a),
}));
const people = vi.fn();
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: (...a: unknown[]) => people(...a),
}));
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { CountSessionDetail } from "@/count-sessions/CountSessionPage";
import { CountSessions } from "@/count-sessions/CountSessions";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";

/**
 * RT-1708 phase 3 (Premium Living, Inventory; DESIGN.md §13.5, §14.9): the count sessions list and
 * the session page opt into the scoped layer (`pl-scope pl-ops`) without changing a read, a gate or
 * a state. Pinned here, per role (owner, tenant_admin, store_manager; store_staff has no Console
 * read access): every state (no access, no tenant, malformed id, loading, empty, error, not found,
 * loaded) renders on the scoped surface, a refused role makes no count read, the list never carries
 * an expected quantity (the count stays blind), and the owner-only setting stays owner-only. Each
 * test awaits the state's own text before it judges the scope.
 */

const STORE = "0190f000-0000-7000-8000-0000000007a1";
const SESSION = "0190f000-0000-7000-8000-0000000008a1";
const P1 = "0190f000-0000-7000-8000-0000000009a1";
const P2 = "0190f000-0000-7000-8000-0000000009a2";
const ME = "0190f000-0000-7000-8000-0000000000a1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

function ctx(role: string | null = "owner") {
  return {
    context: {
      user: { id: ME, display_name: "Amal Saleh" },
      active_tenant: { id: "t1", name: "Northstar Retail" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role }],
    },
    switchTenant: () => {},
    switchStore: () => {},
    clearStore: () => {},
  };
}

const ok = <T,>(data: T) => ({ status: 200, data });
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });
const failure = (status: number) => ({
  status,
  error: { error: { code: "x", message: "x", request_id: REQUEST_ID } },
});

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION,
    storeId: STORE,
    state: "open",
    scope: { kind: "products", productIds: [P1, P2] },
    note: null,
    cut: null,
    openedBy: ME,
    openedAt: "2026-11-16T08:00:00Z",
    counterIds: [],
    submittedBy: null,
    submittedAt: null,
    approval: null,
    cancellation: null,
    lateEventFindingCount: 0,
    updatedAt: "2026-11-16T08:00:00Z",
    ...overrides,
  };
}

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/inventory/stores/:storeId/counts" element={<CountSessions />} />
          <Route
            path="/inventory/stores/:storeId/counts/:sessionId"
            element={<CountSessionDetail />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const LIST = `/inventory/stores/${STORE}/counts`;
const DETAIL = `/inventory/stores/${STORE}/counts/${SESSION}`;
const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");
const READERS = ["owner", "tenant_admin", "store_manager"];

beforeEach(() => {
  for (const fn of [...Object.values(count), ...Object.values(inv)]) fn.mockReset();
  for (const fn of Object.values(catalog)) fn.mockReset();
  people.mockReset();
  listStores.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  listStores.mockResolvedValue({ status: 200, data: [] });
  people.mockResolvedValue(ok({ items: [] }));
  inv.listStockLocations.mockResolvedValue(ok({ items: [] }));
  catalog.consoleGetCatalogProduct.mockImplementation(async (id: string) =>
    ok({ summary: { productId: id, name: id === P1 ? "Olive oil" : "Rice" } }),
  );
  catalog.consoleListCatalogProducts.mockResolvedValue(page([]));
  count.listCountSessions.mockResolvedValue(page([session({ state: "submitted" })]));
  count.getCountSession.mockResolvedValue(ok(session()));
  count.listCountVarianceLines.mockResolvedValue(page([]));
  count.listCountLateEventFindings.mockResolvedValue(page([]));
  count.getCountSelfApprovalSetting.mockResolvedValue(
    ok({ enabled: false, reason: null, changedAt: null, changedBy: null }),
  );
  count.getCountSessionsSetting.mockResolvedValue(
    ok({
      enabled: false,
      changedAt: null,
      changedBy: null,
      readinessMet: true,
      unmetReadiness: [],
    }),
  );
});
afterEach(cleanup);

const noCountReads = () => {
  for (const fn of Object.values(count)) expect(fn).not.toHaveBeenCalled();
};

describe("RT-1708 count sessions: access and scope states are on the scoped layer", () => {
  test.each(["store_staff", "cashier", null])(
    "%s: the no-access view is on the pair and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      for (const url of [LIST, DETAIL]) {
        const c = renderAt(url);
        expect(await screen.findByRole("heading", { level: 1 })).toBeDefined();
        expect(scoped(c)).not.toBeNull();
        expect(c.querySelector("table")).toBeNull();
        cleanup();
      }
      noCountReads();
    },
  );

  test.each([LIST, DETAIL])(
    "no active tenant at %s: the prompt is scoped and nothing is requested",
    async (url) => {
      const withoutTenant = ctx("owner");
      activeContext.mockReturnValue({
        ...withoutTenant,
        context: { ...withoutTenant.context, active_tenant: null },
      });
      const c = renderAt(url);
      expect(
        await screen.findByText("Choose a tenant from the scope bar to see stock counts."),
      ).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      noCountReads();
    },
  );

  test("a malformed store or session id is never sent and reads as not available, scoped", async () => {
    const a = renderAt("/inventory/stores/not-a-uuid/counts");
    expect(await screen.findByText(/not available/i)).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    const b = renderAt(`/inventory/stores/${STORE}/counts/nope`);
    expect(await screen.findByText(/not available/i)).toBeDefined();
    expect(scopedSurface(b)).not.toBeNull();
    noCountReads();
  });
});

describe("RT-1708 count sessions: states, per role", () => {
  test.each(READERS)(
    "%s: the list renders on the scoped surface under the ivory band",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt(LIST);
      expect(
        await screen.findByText("Awaiting approval", { selector: "span.badge" }),
      ).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      expect(c.querySelector(".list-band")).not.toBeNull();
      // The list never carries an expected quantity (the count stays blind).
      expect(c.textContent).not.toMatch(/Expected at the cut/);
    },
  );

  test.each(READERS)("%s: the session page renders on the scoped surface", async (role) => {
    activeContext.mockReturnValue(ctx(role));
    const c = renderAt(DETAIL);
    await screen.findByRole("heading", { level: 1 });
    expect(count.getCountSession).toHaveBeenCalled();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("the self-approval setting is the owner's alone: other roles never read it", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    renderAt(LIST);
    await screen.findByText("Awaiting approval", { selector: "span.badge" });
    expect(count.getCountSelfApprovalSetting).not.toHaveBeenCalled();
    cleanup();
    activeContext.mockReturnValue(ctx("owner"));
    renderAt(LIST);
    await screen.findByText("Awaiting approval", { selector: "span.badge" });
    expect(count.getCountSelfApprovalSetting).toHaveBeenCalled();
  });

  test("loading: both pages already carry the pair", () => {
    count.listCountSessions.mockImplementation(() => new Promise(() => {}));
    count.getCountSession.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt(LIST))).not.toBeNull();
    cleanup();
    expect(scopedSurface(renderAt(DETAIL))).not.toBeNull();
  });

  test("empty and failed reads are each said plainly on the scoped surface; a failure is not an empty list", async () => {
    count.listCountSessions.mockResolvedValue(page([]));
    const a = renderAt(LIST);
    expect(await screen.findByText(/No count sessions in this store yet/)).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    count.listCountSessions.mockResolvedValue(failure(500));
    const b = renderAt(LIST);
    expect(await screen.findByText("Count sessions could not be loaded.")).toBeDefined();
    expect(screen.queryByText(/No count sessions in this store yet/)).toBeNull();
    expect(scopedSurface(b)).not.toBeNull();
  });

  test("a failed or missing session read is a stated state on the scoped surface", async () => {
    count.getCountSession.mockResolvedValue(failure(500));
    const a = renderAt(DETAIL);
    expect(await screen.findByText("The count session could not be loaded.")).toBeDefined();
    expect(scopedSurface(a)).not.toBeNull();
    cleanup();
    count.getCountSession.mockResolvedValue(failure(404));
    const b = renderAt(DETAIL);
    expect(await screen.findByText(/not available/i)).toBeDefined();
    expect(scopedSurface(b)).not.toBeNull();
  });
});
