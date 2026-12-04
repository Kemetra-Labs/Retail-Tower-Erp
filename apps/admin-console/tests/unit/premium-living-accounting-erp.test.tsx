import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { domain, healthView, instance, run } from "./erp-status-fixtures";
import {
  RUN_A,
  backlogItem,
  ok as reconOk,
  run as reconRun,
  result,
} from "./product-recon-fixtures";

/**
 * RT-1708 phase 4 (Premium Living, Accounting; DESIGN.md §13.5, §13.5a D10, §14.9): the ERP
 * connection and sync status, the ERPNext mappings and product reconciliation (list and run
 * results) opt into the scoped layer (`pl-scope pl-ops`) without changing a read, a gate or a
 * state. Pinned here: owner and tenant_admin read; store_manager and store_staff get the shared
 * no-access state on the pair and nothing is requested; every page state renders on the scoped
 * surface; a missing connector signal is not proof of disconnection and a cell with no report is
 * Unknown (never "Connected", never a zero); an unrecognised domain status is Unknown with its own
 * hollow pill and a failed run keeps its solid danger pill. Each test awaits the state's own text
 * before it judges the scope, because the loading surface carries the pair too.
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
const mapping = vi.hoisted(() => ({
  tenantAdminListErpnextItemMappings: vi.fn(),
  tenantAdminSuggestErpnextItemMapping: vi.fn(),
  tenantAdminConfirmErpnextItemMapping: vi.fn(),
  tenantAdminRetireErpnextItemMapping: vi.fn(),
  tenantAdminListErpnextWarehouseMappings: vi.fn(),
  tenantAdminSetErpnextWarehouseMapping: vi.fn(),
  tenantAdminRetireErpnextWarehouseMapping: vi.fn(),
  tenantAdminGetErpnextTransitWarehouseMapping: vi.fn(),
  tenantAdminSetErpnextTransitWarehouseMapping: vi.fn(),
  tenantAdminRetireErpnextTransitWarehouseMapping: vi.fn(),
}));
vi.mock("@/lib/erp-mapping-queries", () =>
  Object.fromEntries(
    Object.keys(mapping).map((name) => [
      name,
      (...a: unknown[]) => mapping[name as keyof typeof mapping](...a),
    ]),
  ),
);
const recon = {
  listProductReconciliationBacklog: vi.fn(),
  listProductReconciliationRuns: vi.fn(),
  triggerProductReconciliationRun: vi.fn(),
  getProductReconciliationRunResults: vi.fn(),
  repairProductMapping: vi.fn(),
};
vi.mock("@/lib/product-reconciliation-queries", () => ({
  listProductReconciliationBacklog: (...a: unknown[]) =>
    recon.listProductReconciliationBacklog(...a),
  listProductReconciliationRuns: (...a: unknown[]) => recon.listProductReconciliationRuns(...a),
  triggerProductReconciliationRun: (...a: unknown[]) => recon.triggerProductReconciliationRun(...a),
  getProductReconciliationRunResults: (...a: unknown[]) =>
    recon.getProductReconciliationRunResults(...a),
  repairProductMapping: (...a: unknown[]) => recon.repairProductMapping(...a),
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

import { ErpMappings } from "@/erp-mappings/ErpMappings";
import { ErpStatus } from "@/erp-status/ErpStatus";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { ProductReconciliation } from "@/product-reconciliation/ProductReconciliation";
import { RunResults } from "@/product-reconciliation/RunResults";

function ctx(role: string | null = "owner", withTenant = true) {
  return {
    context: {
      user: { id: "u1", display_name: "Amal Saleh" },
      active_tenant: withTenant ? { id: "t1", name: "Northstar Retail" } : null,
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role }],
    },
    switchTenant: vi.fn(),
    switchStore: vi.fn(),
    clearStore: vi.fn(),
  };
}
const ok = <T,>(data: T) => ({ status: 200, data });
const failure = (status: number) => ({
  status,
  error: { error: { code: "x", message: "x", request_id: "11111111-2222-4333-8444-555555555555" } },
});

function renderAt(entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/erp-connection" element={<ErpStatus />} />
          <Route path="/erp-connection/mappings" element={<ErpMappings />} />
          <Route path="/product-reconciliation" element={<ProductReconciliation />} />
          <Route path="/product-reconciliation/runs/:runId" element={<RunResults />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const scoped = (c: HTMLElement) => c.querySelector(".pl-scope.pl-ops");
const scopedSurface = (c: HTMLElement) => c.querySelector(".surface.pl-scope.pl-ops");
const everyRequest = [
  ...Object.values(erp),
  ...Object.values(mapping),
  ...Object.values(recon),
  listStores,
] as const;
const URLS = [
  "/erp-connection",
  "/erp-connection/mappings",
  "/product-reconciliation",
  `/product-reconciliation/runs/${RUN_A}`,
] as const;

beforeEach(() => {
  for (const fn of everyRequest) fn.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx());
  listStores.mockResolvedValue({
    status: 200,
    data: [{ id: "0190f000-0000-7000-8000-0000000000a1", name: "Maadi", is_active: true }],
  });
  erp.tenantAdminListConnectorInstances.mockResolvedValue(
    ok({ items: [instance({ display_name: "Cairo ERP" })] }),
  );
  erp.listConnectorHealth.mockResolvedValue(
    ok({ items: [healthView({ liveness: "never_seen" })] }),
  );
  erp.consoleGetSyncOpsSummary.mockResolvedValue(
    ok({
      domains: [
        domain({ domain: "posting", status: "ok", headlineCount: 0, detail: "No dead-letters" }),
        domain({ domain: "connector_health", status: "not_available", headlineCount: null }),
      ],
    }),
  );
  erp.consoleListPostingBacklog.mockResolvedValue(ok({ items: [], nextCursor: null }));
  erp.consoleListReconciliationRuns.mockResolvedValue(ok({ items: [run()], nextCursor: null }));
  for (const fn of Object.values(mapping)) fn.mockResolvedValue(ok({ items: [] }));
  mapping.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(failure(404));
  recon.listProductReconciliationBacklog.mockResolvedValue(
    reconOk({ items: [backlogItem()], nextCursor: null }),
  );
  recon.listProductReconciliationRuns.mockResolvedValue(
    reconOk({ items: [reconRun()], nextCursor: null }),
  );
  recon.getProductReconciliationRunResults.mockResolvedValue(
    reconOk({ items: [result()], nextCursor: null }),
  );
});
afterEach(cleanup);

describe("RT-1708 phase 4 ERP screens: owner and tenant_admin read, on the scoped surface", () => {
  test.each(["owner", "tenant_admin"])(
    "%s: connection status renders on the pair",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const c = renderAt("/erp-connection");
      expect(await screen.findByText("Cairo ERP")).toBeDefined();
      const root = scopedSurface(c) as HTMLElement;
      expect(root.classList.contains("erp-surface")).toBe(true);
      expect(c.querySelector(".list-band")).not.toBeNull();
    },
  );

  test.each(["owner", "tenant_admin"])(
    "%s: mappings and reconciliation render on the pair",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      const m = renderAt("/erp-connection/mappings");
      expect(await screen.findByRole("heading", { level: 1 })).toBeDefined();
      expect(scopedSurface(m)).not.toBeNull();
      expect(mapping.tenantAdminListErpnextItemMappings).toHaveBeenCalled();
      cleanup();
      const r = renderAt("/product-reconciliation");
      expect(await screen.findByRole("region", { name: "Reconciliation runs" })).toBeDefined();
      expect(scopedSurface(r)).not.toBeNull();
      cleanup();
      const results = renderAt(`/product-reconciliation/runs/${RUN_A}`);
      expect(
        await screen.findByRole("heading", { name: "Reconciliation run results" }),
      ).toBeDefined();
      expect(scopedSurface(results)).not.toBeNull();
    },
  );
});

describe("RT-1708 phase 4 ERP screens: other roles are refused on the pair and nothing is requested", () => {
  test.each(["store_manager", "store_staff"])(
    "%s: no-access on the pair at every ERP URL",
    async (role) => {
      activeContext.mockReturnValue(ctx(role));
      for (const url of URLS) {
        const c = renderAt(url);
        expect(await screen.findByRole("heading", { name: /no assigned access/i })).toBeDefined();
        expect(scoped(c)).not.toBeNull();
        cleanup();
      }
      for (const fn of everyRequest) expect(fn).not.toHaveBeenCalled();
    },
  );

  test.each(URLS)(
    "no active tenant at %s: the prompt is on the pair and nothing is requested",
    async (url) => {
      activeContext.mockReturnValue(ctx("owner", false));
      const c = renderAt(url);
      expect(await screen.findByText(/^Select a tenant to view /)).toBeDefined();
      expect(scopedSurface(c)).not.toBeNull();
      for (const fn of everyRequest) expect(fn).not.toHaveBeenCalled();
    },
  );
});

describe("RT-1708 phase 4 ERP screens: truth rules and states", () => {
  test("no connector signal reads «No signal», never Connected, and is not an error", async () => {
    const c = renderAt("/erp-connection");
    const row = (await screen.findByText("Cairo ERP")).closest("tr") as HTMLElement;
    expect(row.textContent).toContain("No signal");
    expect(row.textContent).not.toContain("Connected");
    expect(c.querySelector(".erp-surface [role='alert']")).toBeNull();
  });

  test("an instance with no health row reads Unknown on the unknown hook, never a value", async () => {
    erp.listConnectorHealth.mockResolvedValue(ok({ items: [] }));
    const c = renderAt("/erp-connection");
    const row = (await screen.findByText("Cairo ERP")).closest("tr") as HTMLElement;
    const unknowns = [...row.querySelectorAll(".erp-unknown")];
    expect(unknowns.length).toBeGreaterThan(0);
    for (const cell of unknowns) expect(cell.textContent).toMatch(/\S/);
    expect(row.textContent).not.toMatch(/\b0\b/);
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("an unrecognised domain status is an Unknown pill with a hollow dot; a failed run keeps its solid danger pill", async () => {
    erp.consoleGetSyncOpsSummary.mockResolvedValue(
      ok({
        domains: [domain({ domain: "posting", status: "mystery" as never, headlineCount: null })],
      }),
    );
    erp.consoleListReconciliationRuns.mockResolvedValue(
      ok({ items: [run({ status: "failed" })], nextCursor: null }),
    );
    const c = renderAt("/erp-connection");
    await screen.findAllByText("Unknown status");
    const pills = [...c.querySelectorAll(".erp-pill--danger")];
    const hollow = pills.filter((p) => p.querySelector(".erp-dot--hollow"));
    const solid = pills.filter((p) => !p.querySelector(".erp-dot--hollow"));
    expect(hollow.map((p) => p.textContent)).toEqual(["Unknown status"]);
    expect(solid.map((p) => p.textContent)).toEqual(["Failed"]);
  });

  test("a failed connection read is a stated error, never an empty or healthy panel, on the pair", async () => {
    erp.tenantAdminListConnectorInstances.mockResolvedValue(failure(500));
    const c = renderAt("/erp-connection");
    expect((await screen.findAllByRole("alert")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("an empty backlog says so with the read time and stays scoped", async () => {
    const c = renderAt("/erp-connection");
    expect(await screen.findByText("Cairo ERP")).toBeDefined();
    expect(await screen.findByText("No permanently rejected postings.")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
  });

  test("loading: every ERP surface already carries the pair", () => {
    for (const fn of [
      erp.tenantAdminListConnectorInstances,
      mapping.tenantAdminListErpnextItemMappings,
      recon.listProductReconciliationBacklog,
      recon.getProductReconciliationRunResults,
    ]) {
      fn.mockImplementation(() => new Promise(() => {}));
    }
    for (const url of URLS) {
      expect(scopedSurface(renderAt(url)), url).not.toBeNull();
      cleanup();
    }
  });

  test("a run-results address with a malformed run id is not found, on the pair, and reads nothing", async () => {
    const c = renderAt("/product-reconciliation/runs/not-a-run");
    expect(await screen.findByText("This run isn't available to you.")).toBeDefined();
    expect(scopedSurface(c)).not.toBeNull();
    expect(recon.getProductReconciliationRunResults).not.toHaveBeenCalled();
  });

  test("the run results page keeps its back link (a classed link) on the pair", async () => {
    const c = renderAt(`/product-reconciliation/runs/${RUN_A}`);
    await screen.findByRole("heading", { name: "Reconciliation run results" });
    expect(c.querySelector(".pl-scope.pl-ops .surface__back")).not.toBeNull();
    expect(recon.getProductReconciliationRunResults).toHaveBeenCalled();
  });
});
