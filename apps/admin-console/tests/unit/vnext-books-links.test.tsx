import type { ErpnextItemMapping, ErpnextWarehouseMapping } from "@/lib/erp-mapping-queries";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  PRODUCT_A,
  RUN_A,
  backlogItem,
  failure,
  ok,
  result,
  run,
  suggestionItem,
} from "./product-recon-fixtures";

const maps = vi.hoisted(() => ({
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
    Object.keys(maps).map((n) => [n, (...a: unknown[]) => maps[n as keyof typeof maps](...a)]),
  ),
);
const recon = vi.hoisted(() => ({
  listProductReconciliationBacklog: vi.fn(),
  listProductReconciliationRuns: vi.fn(),
  triggerProductReconciliationRun: vi.fn(),
  getProductReconciliationRunResults: vi.fn(),
  repairProductMapping: vi.fn(),
}));
vi.mock("@/lib/product-reconciliation-queries", () =>
  Object.fromEntries(
    Object.keys(recon).map((n) => [n, (...a: unknown[]) => recon[n as keyof typeof recon](...a)]),
  ),
);

import { getLocale, translate } from "@/i18n";
import { createQueryClient } from "@/lib/query";
import { Links } from "@/next/books/Links";
import { Reconcile, RunResults } from "@/next/books/Reconcile";
import { booksCopyFor } from "@/next/books/copy";

/**
 * RT-1787 (Books B2) the Links and Reconcile views on their classic reads: the three link sections,
 * a warehouse link for a store outside the caller's list ("unknown store" with its id), the backlog
 * line without a suggestion version (links to Links), a run's results page and its "not available"
 * case (a 404 and a malformed id read the same; a malformed id is never sent). Read only: no write
 * function is ever called.
 */
const c = () => booksCopyFor(getLocale());
const en = (k: Parameters<typeof translate>[1]) => translate(getLocale(), k);
const STORE = "0190f000-0000-7000-8000-0000000000a1";
const STRAY = "0190f000-0000-7000-8000-0000000000a9";
const scope = { tenantId: "t1", tenantName: "Northstar", role: "owner" };

function itemRow(over: Partial<ErpnextItemMapping> = {}): ErpnextItemMapping {
  return {
    id: "0190f000-0000-7000-8000-0000000000f1",
    tenant_product_id: PRODUCT_A,
    erpnext_item_ref: "ITEM-COLA-330",
    state: "suggested",
    suggestion_source: "manual",
    version: 3,
    suggested_by: null,
    suggested_at: "2026-10-18T09:00:00Z",
    confirmed_by: null,
    confirmed_at: null,
    retired_at: null,
    created_at: "2026-10-18T09:00:00Z",
    updated_at: "2026-10-18T09:00:00Z",
    ...over,
  };
}

function whRow(over: Partial<ErpnextWarehouseMapping> = {}): ErpnextWarehouseMapping {
  return {
    id: "0190f000-0000-7000-8000-0000000000f2",
    store_id: STORE,
    purpose: "stock",
    erpnext_warehouse_ref: "Maadi Stores - NS",
    version: 2,
    set_by: null,
    set_at: "2026-10-18T09:00:00Z",
    retired_at: null,
    created_at: "2026-10-18T09:00:00Z",
    updated_at: "2026-10-18T09:00:00Z",
    ...over,
  };
}

function wrap(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const set = vi.fn();

function mountLinks(search = "") {
  return wrap(
    <Links
      c={c()}
      tenantId="t1"
      stores={[{ id: STORE, name: "Maadi" }]}
      params={new URLSearchParams(search)}
      set={set}
    />,
  );
}

const WRITES = [
  maps.tenantAdminSuggestErpnextItemMapping,
  maps.tenantAdminConfirmErpnextItemMapping,
  maps.tenantAdminRetireErpnextItemMapping,
  maps.tenantAdminSetErpnextWarehouseMapping,
  maps.tenantAdminRetireErpnextWarehouseMapping,
  maps.tenantAdminSetErpnextTransitWarehouseMapping,
  maps.tenantAdminRetireErpnextTransitWarehouseMapping,
  recon.triggerProductReconciliationRun,
  recon.repairProductMapping,
];

beforeEach(() => {
  for (const fn of [...Object.values(maps), ...Object.values(recon)]) fn.mockReset();
  set.mockReset();
  maps.tenantAdminListErpnextItemMappings.mockResolvedValue(
    ok({ items: [itemRow()], nextCursor: null }),
  );
  maps.tenantAdminListErpnextWarehouseMappings.mockResolvedValue(
    ok({
      items: [whRow(), whRow({ id: "w9", store_id: STRAY, erpnext_warehouse_ref: "Far - NS" })],
    }),
  );
  maps.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(ok({ mapping: null }));
  recon.listProductReconciliationBacklog.mockResolvedValue(
    ok({ items: [backlogItem(), suggestionItem()], nextCursor: null }),
  );
  recon.listProductReconciliationRuns.mockResolvedValue(ok({ items: [run()], nextCursor: null }));
  recon.getProductReconciliationRunResults.mockResolvedValue(
    ok({ items: [result()], nextCursor: null }),
  );
});
afterEach(() => {
  cleanup();
  for (const fn of WRITES) expect(fn).not.toHaveBeenCalled();
});

describe("Books > Links", () => {
  test("shows item links, store warehouses and the transit warehouse", async () => {
    mountLinks();
    expect(await screen.findByText("ITEM-COLA-330")).toBeTruthy();
    expect(await screen.findByText("Maadi Stores - NS")).toBeTruthy();
    expect(await screen.findByText(c().transitNone)).toBeTruthy();
    expect(screen.getByText(PRODUCT_A)).toBeTruthy();
  });

  test("a warehouse link for a store outside the caller's list reads unknown store with its id", async () => {
    mountLinks();
    const row = (await screen.findByText("Far - NS")).closest("tr") as HTMLElement;
    expect(within(row).getByText(c().unknownStore, { exact: false })).toBeTruthy();
    expect(within(row).getByText(STRAY)).toBeTruthy();
  });

  test("the state filter is sent; a value the contract does not know is not", async () => {
    mountLinks("state=confirmed");
    await waitFor(() =>
      expect(maps.tenantAdminListErpnextItemMappings).toHaveBeenCalledWith("confirmed", {
        cursor: undefined,
        limit: 100,
      }),
    );
    cleanup();
    maps.tenantAdminListErpnextItemMappings.mockClear();
    mountLinks("state=retired");
    await waitFor(() =>
      expect(maps.tenantAdminListErpnextItemMappings).toHaveBeenCalledWith(undefined, {
        cursor: undefined,
        limit: 100,
      }),
    );
  });

  test("no item links: the empty state explains how to start; a filtered empty offers Clear", async () => {
    maps.tenantAdminListErpnextItemMappings.mockResolvedValue(ok({ items: [], nextCursor: null }));
    mountLinks();
    expect(await screen.findByText(c().itemsEmpty)).toBeTruthy();
    cleanup();
    mountLinks("state=suggested");
    (await screen.findByRole("button", { name: c().clearFilters })).click();
    expect(set).toHaveBeenCalledWith({ state: null });
  });

  test("a refused read is 'not available'; an active transit warehouse shows its reference", async () => {
    maps.tenantAdminListErpnextWarehouseMappings.mockResolvedValue(failure(404));
    maps.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: { ...whRow({ erpnext_warehouse_ref: "Transit - NS" }) } }),
    );
    mountLinks();
    expect(await screen.findByText("Transit - NS")).toBeTruthy();
    expect(await screen.findByText(c().notAvailable)).toBeTruthy();
  });
});

test("a failed transit re-read keeps the earlier answer and says so", async () => {
  maps.tenantAdminGetErpnextTransitWarehouseMapping
    .mockResolvedValueOnce(ok({ mapping: whRow({ erpnext_warehouse_ref: "Transit - NS" }) }))
    .mockResolvedValue({
      status: 503,
      error: { error: { code: "x", message: "x", request_id: "r1" } },
    });
  const qc = createQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Links c={c()} tenantId="t1" stores={[]} params={new URLSearchParams()} set={set} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Transit - NS")).toBeTruthy();
  await qc.refetchQueries({ queryKey: ["erp-mappings", "t1", "transit"] });
  expect(await screen.findByText("r1", { exact: false })).toBeTruthy();
  expect(screen.getByText("Transit - NS")).toBeTruthy();
});

describe("Books > Reconcile", () => {
  test("a backlog line without the suggestion version links to Links; a repairable one opens its repair", async () => {
    recon.listProductReconciliationBacklog.mockResolvedValue(
      ok({
        items: [
          backlogItem(),
          suggestionItem(),
          { ...suggestionItem(), tenantProductId: "p3", suggestionMappingVersion: null },
        ],
        nextCursor: null,
      }),
    );
    wrap(<Reconcile c={c()} scope={scope} params={new URLSearchParams()} set={set} />);
    const needs = await screen.findByRole("link", { name: c().needsVersion });
    expect(needs.getAttribute("href")).toBe("/next/books/links?state=suggested");
    expect(screen.getByRole("button", { name: en("productRecon.repair.open") })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: en("productRecon.repair.confirmOpen") }),
    ).toBeTruthy();
    expect(screen.getAllByText("ITEM-COLA-330")).toHaveLength(2);
  });

  test("runs open their results page; a run can be started", async () => {
    wrap(<Reconcile c={c()} scope={scope} params={new URLSearchParams()} set={set} />);
    const results = await screen.findAllByRole("link");
    expect(results.map((a) => a.getAttribute("href"))).toEqual([`/next/books/reconcile/${RUN_A}`]);
    expect(screen.getByRole("button", { name: en("productRecon.trigger.start") })).toBeTruthy();
  });

  test("the class filter is sent only for a known class", async () => {
    wrap(
      <Reconcile
        c={c()}
        scope={scope}
        params={new URLSearchParams("class=suggestion_unconfirmed")}
        set={set}
      />,
    );
    await waitFor(() =>
      expect(recon.listProductReconciliationBacklog).toHaveBeenCalledWith({
        class: "suggestion_unconfirmed",
      }),
    );
  });
});

describe("Books > a run's results", () => {
  const mountRun = (runId: string) =>
    wrap(
      <RunResults c={c()} scope={scope} params={new URLSearchParams()} set={set} runId={runId} />,
    );

  test("shows the classified lines with a button that opens the line's repair", async () => {
    mountRun(RUN_A);
    expect(
      await screen.findByRole("button", { name: en("productRecon.repair.open") }),
    ).toBeTruthy();
    expect(recon.getProductReconciliationRunResults).toHaveBeenCalledWith(RUN_A, {});
  });

  test("a 404 reads not available", async () => {
    recon.getProductReconciliationRunResults.mockResolvedValue(failure(404));
    mountRun(RUN_A);
    expect(await screen.findByText(c().notAvailable)).toBeTruthy();
  });

  test("a malformed run id is never sent and reads the same", async () => {
    mountRun("not-a-run");
    expect(screen.getByText(c().notAvailable)).toBeTruthy();
    expect(recon.getProductReconciliationRunResults).not.toHaveBeenCalled();
  });

  test("an unknown class reads Unknown with its raw value", async () => {
    recon.getProductReconciliationRunResults.mockResolvedValue(
      ok({ items: [result({ mismatchClass: "brand_new" as never })], nextCursor: null }),
    );
    mountRun(RUN_A);
    expect(await screen.findByText("brand_new")).toBeTruthy();
  });
});

describe("RTV-120: a store-limited member's transit warehouse", () => {
  const mountLimited = () =>
    wrap(
      <Links c={c()} tenantId="t1" stores={[]} params={new URLSearchParams()} set={set} limited />,
    );

  test("a linked warehouse is shown with the reason and no retire button", async () => {
    maps.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: whRow({ erpnext_warehouse_ref: "Transit - NS" }) }),
    );
    mountLimited();
    const value = await screen.findByText("Transit - NS");
    const panel = value.closest("section") as HTMLElement;
    expect(within(panel).getByText(/needs access to every store/)).toBeTruthy();
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  test("with none linked there is no set button", async () => {
    mountLimited();
    const none = await screen.findByText(c().transitNone);
    const panel = none.closest("section") as HTMLElement;
    expect(within(panel).queryByRole("button")).toBeNull();
  });
});
