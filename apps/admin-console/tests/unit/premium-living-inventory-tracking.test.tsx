import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1708 phase 3 (Premium Living, Inventory; DESIGN.md §13.5, §14.9): the tracking holds screen,
 * the identity detail and the tracked-selling gate opt into the scoped layer (`pl-scope pl-ops`)
 * without changing a read, a gate or a state. Pinned here, per role: owner and tenant_admin read the
 * holds and the identity, store_manager reads findings only (no hold or recall list, no identity),
 * store_staff and a null role get the no-access view; every state (no access, no tenant, gate
 * loading, switch off, failed switch read, no tracked products, loading, error, not available,
 * loaded) renders on the scoped surface; an unknown count or quantity is never drawn as zero. Each
 * test awaits the state's own text or test id before it judges the scope.
 */
const api = {
  getTenantTrackingSummary: vi.fn(),
  listSafetyFindings: vi.fn(),
  listTrackingHolds: vi.fn(),
  getTrackingHold: vi.fn(),
  listInventoryRecalls: vi.fn(),
  getInventoryRecall: vi.fn(),
  getTrackingIdentity: vi.fn(),
  getTrackingIdentityPositions: vi.fn(),
  listExpiryCorrections: vi.fn(),
  listTrackingResolutionQueue: vi.fn(),
  listSaleLineFindings: vi.fn(),
};
vi.mock("@/lib/tracking-queries", () => ({
  getTenantTrackingSummary: (...a: unknown[]) => api.getTenantTrackingSummary(...a),
  listSafetyFindings: (...a: unknown[]) => api.listSafetyFindings(...a),
  listTrackingHolds: (...a: unknown[]) => api.listTrackingHolds(...a),
  getTrackingHold: (...a: unknown[]) => api.getTrackingHold(...a),
  listInventoryRecalls: (...a: unknown[]) => api.listInventoryRecalls(...a),
  getInventoryRecall: (...a: unknown[]) => api.getInventoryRecall(...a),
  getTrackingIdentity: (...a: unknown[]) => api.getTrackingIdentity(...a),
  getTrackingIdentityPositions: (...a: unknown[]) => api.getTrackingIdentityPositions(...a),
  listExpiryCorrections: (...a: unknown[]) => api.listExpiryCorrections(...a),
  listTrackingResolutionQueue: (...a: unknown[]) => api.listTrackingResolutionQueue(...a),
  listSaleLineFindings: (...a: unknown[]) => api.listSaleLineFindings(...a),
}));
// RT-455 part 1 (OD-T4): the tracking pages show only while the switch is on.
const getTrackedSelling = vi.fn();
vi.mock("@/lib/tracked-selling-queries", () => ({
  getTrackedSellingSetting: (...a: unknown[]) => getTrackedSelling(...a),
}));
const SWITCH_ON = {
  status: 200,
  data: {
    enabled: true,
    changedAt: "2026-11-08T18:00:00Z",
    changedBy: null,
    preconditionsMet: true,
    unmetPreconditions: [],
  },
};
const getProduct = vi.fn();
vi.mock("@/lib/catalog-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/catalog-queries")>();
  return { ...actual, consoleGetCatalogProduct: (...a: unknown[]) => getProduct(...a) };
});
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});
const listMembers = vi.fn();
vi.mock("@/lib/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client")>();
  return { ...actual, listMembers: (...a: unknown[]) => listMembers(...a) };
});
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { TrackingHolds } from "@/tracking/TrackingHolds";
import { TrackingIdentityDetail } from "@/tracking/TrackingIdentityDetail";

const STORE = "0190f000-0000-7000-8000-0000000007a1";
const PRODUCT = "0190f000-0000-7000-8000-0000000007c1";
const IDENTITY = "0190f000-0000-7000-8000-0000000007b1";
const HOLD = "0190f000-0000-7000-8000-0000000007e1";
const RECALL = "0190f000-0000-7000-8000-0000000007f1";
const OMAR = "0190f000-0000-7000-8000-0000000000c1";
const FORMER = "0190f000-0000-7000-8000-0000000000c9";

function ctx(role: string | null = "owner") {
  return {
    context: {
      user: { id: "u1", display_name: "Amal Saleh" },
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
const failure = (status: number) => ({
  status,
  error: { error: { code: "x", message: "x", request_id: "req-1" } },
});
const page = (items: unknown[], nextCursor: string | null = null) => ok({ items, nextCursor });

const activeHold = {
  kind: "active_tracking_hold",
  severity: "critical",
  holdId: HOLD,
  holdKind: "quality_hold",
  recallId: null,
  trackingIdentityId: IDENTITY,
  tenantProductRef: PRODUCT,
  identityKind: "batch",
  identityCode: "LOT-2026-0912",
  expiryDate: "2027-03-12",
  placedAt: "2026-10-30T09:14:00Z",
  storeIds: [STORE],
};
const expiredRow = {
  kind: "expired_lot_sellable",
  severity: "critical",
  trackingIdentityId: IDENTITY,
  tenantProductRef: PRODUCT,
  identityKind: "batch",
  identityCode: "LOT-2026-0418",
  expiryDate: "2026-10-29",
  storeId: STORE,
  storeBusinessDate: "2026-10-31",
  sellableQuantity: "14",
  stockingUnit: "pcs",
};
const holdRecord = {
  id: HOLD,
  trackingIdentityId: IDENTITY,
  tenantProductRef: PRODUCT,
  kind: "quality_hold",
  reasonCode: "label_misprint",
  note: "Unreadable label",
  recallId: null,
  placedBy: OMAR,
  placedAt: "2026-10-30T09:14:00Z",
  releasedBy: null,
  releasedAt: null,
  releaseNote: null,
  active: true,
};
const releasedHold = {
  ...holdRecord,
  id: "0190f000-0000-7000-8000-0000000007e2",
  reasonCode: "legacy_reason",
  active: false,
  releasedBy: FORMER,
  releasedAt: "2026-10-31T10:00:00Z",
};
const recallSummary = {
  id: RECALL,
  tenantProductRef: PRODUCT,
  reasonCode: "authority_notice",
  reference: "EDA-2026-1182",
  note: null,
  effectiveAt: "2026-10-29T18:02:00Z",
  createdBy: OMAR,
  createdAt: "2026-10-29T18:02:00Z",
  holdCount: 2,
  activeHoldCount: 1,
};
const identity = {
  id: IDENTITY,
  productId: PRODUCT,
  kind: "batch",
  code: "LOT-2026-1004",
  expiryDate: "2027-04-04",
  manufacturedOn: "2026-10-04",
  origin: "erp_external",
};
const statuses = (sellable: string) =>
  ["sellable", "return_inspection", "quality_hold", "damaged", "expired", "recall_hold"].map(
    (s) => ({ inventoryStatus: s, quantity: s === "sellable" ? sellable : "0" }),
  );

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/tracking" element={<TrackingHolds />} />
          <Route path="/tracking/identities/:identityId" element={<TrackingIdentityDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  getProduct.mockReset();
  listStores.mockReset();
  listMembers.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  getTrackedSelling.mockReset();
  getTrackedSelling.mockResolvedValue(SWITCH_ON);
  api.getTenantTrackingSummary.mockResolvedValue(ok({ hasTrackedProducts: true }));
  api.listTrackingResolutionQueue.mockResolvedValue(
    ok({ items: [], nextCursor: null, unresolvedCount: 0 }),
  );
  api.listSaleLineFindings.mockResolvedValue(ok({ items: [], nextCursor: null }));
  api.listSafetyFindings.mockResolvedValue(
    ok({ findings: [activeHold, expiredRow], generatedAt: "2026-11-03T12:32:00Z" }),
  );
  api.listTrackingHolds.mockResolvedValue(page([releasedHold]));
  api.getTrackingHold.mockResolvedValue(ok(holdRecord));
  api.listInventoryRecalls.mockResolvedValue(page([recallSummary]));
  api.getInventoryRecall.mockResolvedValue(
    ok({ ...recallSummary, holds: [{ ...holdRecord, kind: "recall_hold", recallId: RECALL }] }),
  );
  api.getTrackingIdentity.mockResolvedValue(ok(identity));
  api.getTrackingIdentityPositions.mockResolvedValue(
    ok({
      trackingIdentityId: IDENTITY,
      tenantProductRef: PRODUCT,
      stores: [
        {
          storeId: STORE,
          stockingUnit: "pcs",
          quantity: "-1",
          sellableQuantity: "-1",
          statusQuantities: statuses("-1"),
        },
      ],
    }),
  );
  api.listExpiryCorrections.mockResolvedValue(page([]));
  getProduct.mockResolvedValue(ok({ summary: { name: "Mango juice 1 L" } }));
  listStores.mockResolvedValue({
    status: 200,
    data: [{ id: STORE, tenant_id: "t1", code: "MAA", name: "Maadi", is_active: true }],
  });
  listMembers.mockResolvedValue({
    status: 200,
    data: [
      {
        membership_id: "m1",
        user: { id: OMAR, email: "omar@x.eg", display_name: "Omar Nabil" },
        role_code: "tenant_admin",
        store_access_kind: "all",
        revoked_at: null,
      },
    ],
  });
});

afterEach(cleanup);

const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");

describe("RT-1708 tracking holds: access states are on the scoped layer", () => {
  test.each(["store_staff", "cashier", null])(
    "%s: the no-access view is on the pair and nothing is asked",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt("/tracking");
      expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
      expect(scoped(c)).not.toBeNull();
      expect(c.querySelector("table")).toBeNull();
      expect(api.listSafetyFindings).not.toHaveBeenCalled();
      expect(api.getTenantTrackingSummary).not.toHaveBeenCalled();
      expect(getTrackedSelling).not.toHaveBeenCalled();
    },
  );

  test("no active tenant: the prompt is on the scoped surface and nothing is asked", async () => {
    activeContext.mockReturnValue({
      ...ctx("owner"),
      context: { ...ctx("owner").context, active_tenant: null },
    });
    const c = renderAt("/tracking");
    expect(await screen.findByText(/Choose a tenant/)).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
    expect(api.listSafetyFindings).not.toHaveBeenCalled();
  });

  test("the switch read in flight: the loading surface already carries the pair", () => {
    getTrackedSelling.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt("/tracking"))).not.toBeNull();
    expect(api.listSafetyFindings).not.toHaveBeenCalled();
  });

  test("the tracked-selling switch off: the screen says it is not available, on the scoped surface", async () => {
    getTrackedSelling.mockResolvedValue({
      ...SWITCH_ON,
      data: { ...SWITCH_ON.data, enabled: false },
    });
    const c = renderAt("/tracking");
    expect(await screen.findByTestId("tracking-selling-off")).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
    expect(c.querySelector(".list-band")).not.toBeNull();
    expect(api.listSafetyFindings).not.toHaveBeenCalled();
  });

  test("a failed switch read fails closed with the request id, on the scoped surface", async () => {
    getTrackedSelling.mockResolvedValue({
      status: 500,
      error: { error: { code: "internal", request_id: "req_ts_1" } },
    });
    const c = renderAt("/tracking");
    expect(await screen.findByText("req_ts_1")).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
    expect(api.listSafetyFindings).not.toHaveBeenCalled();
  });

  test("TR-6: a tenant with no tracked products sees why, on the scoped surface", async () => {
    api.getTenantTrackingSummary.mockResolvedValue(ok({ hasTrackedProducts: false }));
    const c = renderAt("/tracking");
    expect(await screen.findByTestId("tracking-not-tracked")).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
    expect(api.listSafetyFindings).not.toHaveBeenCalled();
  });
});

describe("RT-1708 tracking holds: loaded, per role", () => {
  test.each(["owner", "tenant_admin"])(
    "%s: holds and findings render on the scoped surface",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt("/tracking");
      const table = await screen.findByTestId("tracking-active-table");
      expect(within(table).getByText("LOT-2026-0912")).toBeTruthy();
      expect(scopedSurface(c)).not.toBeNull();
      expect(c.querySelector(".list-band")).not.toBeNull();
      // Hold actions (the recall button in the band) are for these roles.
      expect(screen.getByRole("button", { name: /recall/i })).toBeTruthy();
    },
  );

  test("store_manager: findings only, no hold or recall list, no member read, on the scoped surface", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    const c = renderAt("/tracking");
    const table = await screen.findByTestId("tracking-active-table");
    expect(within(table).queryByRole("button")).toBeNull();
    expect(within(table).queryByRole("link")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Released holds" })).toBeNull();
    expect(screen.queryByRole("button", { name: /recall/i })).toBeNull();
    expect(api.listTrackingHolds).not.toHaveBeenCalled();
    expect(api.listInventoryRecalls).not.toHaveBeenCalled();
    expect(listMembers).not.toHaveBeenCalled();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("empty findings: the empty copy, and the consistency check is unavailable, never zero", async () => {
    api.listSafetyFindings.mockResolvedValue(
      ok({ findings: [], generatedAt: "2026-11-03T12:32:00Z" }),
    );
    const c = renderAt("/tracking");
    expect(await screen.findByText("No active holds.")).toBeTruthy();
    expect(screen.getByTestId("tracking-consistency-unavailable")).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("a failed findings read: the band counts are unknown, not zero", async () => {
    api.listSafetyFindings.mockResolvedValue(failure(500));
    const c = renderAt("/tracking");
    expect(await screen.findByTestId("tracking-band-unknown")).toBeTruthy();
    expect(within(screen.getByRole("banner")).queryByText("Active holds")).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });
});

describe("RT-1708 tracking identity detail, per role", () => {
  test.each(["owner", "tenant_admin"])(
    "%s: the identity renders on the scoped surface with positions as sent",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      api.listTrackingHolds.mockResolvedValue(page([holdRecord]));
      const c = renderAt(`/tracking/identities/${IDENTITY}?store=${STORE}`);
      expect(await screen.findByTestId("tracking-identity-fields")).toBeTruthy();
      const positions = await screen.findByTestId("tracking-identity-positions");
      // A negative position is shown negative, never raised to zero.
      expect(within(positions).getAllByText("-1").length).toBeGreaterThan(0);
      expect(scopedSurface(c)).not.toBeNull();
    },
  );

  test.each(["store_manager", "store_staff"])(
    "%s: the non-disclosing answer is on the scoped surface and nothing is asked",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt(`/tracking/identities/${IDENTITY}`);
      expect(await screen.findByTestId("tracking-identity-unavailable")).toBeTruthy();
      expect(scopedSurface(c)).not.toBeNull();
      expect(api.getTrackingIdentity).not.toHaveBeenCalled();
    },
  );

  test("a 404 reads not available, on the scoped surface", async () => {
    api.getTrackingIdentity.mockResolvedValue(failure(404));
    const c = renderAt(`/tracking/identities/${IDENTITY}`);
    expect(await screen.findByTestId("tracking-identity-unavailable")).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("loading: the identity page already carries the pair", () => {
    api.getTrackingIdentity.mockImplementation(() => new Promise(() => {}));
    expect(scopedSurface(renderAt(`/tracking/identities/${IDENTITY}`))).not.toBeNull();
  });

  test("a failed positions read: quantities are unknown, not zero", async () => {
    api.getTrackingIdentityPositions.mockResolvedValue(failure(500));
    const c = renderAt(`/tracking/identities/${IDENTITY}`);
    await waitFor(() =>
      expect(
        screen.getByText("The batch's stock could not be loaded. Quantities are unknown."),
      ).toBeTruthy(),
    );
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("the tracked-selling switch off hides the identity too, on the scoped surface", async () => {
    getTrackedSelling.mockResolvedValue({
      ...SWITCH_ON,
      data: { ...SWITCH_ON.data, enabled: false },
    });
    const c = renderAt(`/tracking/identities/${IDENTITY}`);
    expect(await screen.findByTestId("tracking-selling-off")).toBeTruthy();
    expect(scopedSurface(c)).not.toBeNull();
    expect(api.getTrackingIdentity).not.toHaveBeenCalled();
  });
});
