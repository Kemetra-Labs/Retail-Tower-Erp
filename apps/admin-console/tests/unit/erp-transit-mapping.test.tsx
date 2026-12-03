import type { ErpnextTransitWarehouseMapping } from "@/lib/erp-mapping-queries";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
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
    Object.keys(api).map((name) => [
      name,
      (...a: unknown[]) => api[name as keyof typeof api](...a),
    ]),
  ),
);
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
import { createQueryClient } from "@/lib/query";

/**
 * RT-1648: the tenant transit warehouse panel. Read, set and retire, each
 * change behind an explicit confirm, sent once, with the version on screen.
 */
const TRANSIT = "0190f000-0000-7000-8000-0000000000e1";
const REQ = "11111111-2222-4333-8444-555555555555";

function transitRow(
  over: Partial<ErpnextTransitWarehouseMapping> = {},
): ErpnextTransitWarehouseMapping {
  return {
    id: TRANSIT,
    erpnext_warehouse_ref: "Goods In Transit - RTL",
    version: 4,
    set_by: null,
    set_at: "2026-12-03T07:00:00Z",
    retired_at: null,
    created_at: "2026-12-03T07:00:00Z",
    updated_at: "2026-12-03T07:00:00Z",
    ...over,
  };
}

function ctx(role: string | null = "owner", tenant: { id: string; name: string } | null = null) {
  return {
    context: {
      user: { id: "u1", display_name: "Amal Saleh" },
      active_tenant: tenant ?? { id: "t1", name: "Northstar Retail" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role }],
    },
    switchTenant: vi.fn(),
    switchStore: vi.fn(),
    clearStore: vi.fn(),
  };
}

const ok = <T,>(data: T, status = 200) => ({ status, data });
const failure = (status: number, retryAfter?: number) => ({
  status,
  error: { error: { code: "x", message: "x", request_id: REQ } },
  ...(retryAfter === undefined ? {} : { retryAfter }),
});

function renderPage(entry = "/erp-connection/mappings"): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/erp-connection/mappings" element={<ErpMappings />} />
          <Route path="/erp-connection" element={<p>status page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const panel = () => screen.getByRole("region", { name: "Transit warehouse" });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  listStores.mockReset();
  activeContext.mockReset();
  activeContext.mockReturnValue(ctx());
  listStores.mockResolvedValue({ status: 200, data: [] });
  api.tenantAdminListErpnextItemMappings.mockResolvedValue(ok({ items: [] }));
  api.tenantAdminListErpnextWarehouseMappings.mockResolvedValue(ok({ items: [] }));
  api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(ok({ mapping: null }));
});

describe("transit warehouse (RT-1648)", () => {
  test("a store_manager gets NoAccess and the transit mapping is never read", async () => {
    activeContext.mockReturnValue(ctx("store_manager"));
    renderPage();
    await waitFor(() =>
      expect(api.tenantAdminGetErpnextTransitWarehouseMapping).not.toHaveBeenCalled(),
    );
  });

  test("with none mapped, the reference is set only after the confirm, once, trimmed", async () => {
    api.tenantAdminSetErpnextTransitWarehouseMapping.mockResolvedValue(ok(transitRow(), 201));
    renderPage();
    expect(await within(panel()).findByTestId("transit-mapping-none")).toBeTruthy();
    const field = within(panel()).getByLabelText(/ERPNext transit Warehouse reference/);
    fireEvent.click(within(panel()).getByRole("button", { name: "Review" }));
    expect(await within(panel()).findByText("Enter the ERPNext reference.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "  Goods In Transit - RTL " } });
    fireEvent.click(within(panel()).getByRole("button", { name: "Review" }));
    expect(api.tenantAdminSetErpnextTransitWarehouseMapping).not.toHaveBeenCalled();
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: transitRow() }),
    );
    fireEvent.click(within(panel()).getByRole("button", { name: "Set transit warehouse" }));
    expect(await within(panel()).findByText("Transit warehouse set.")).toBeTruthy();
    expect(api.tenantAdminSetErpnextTransitWarehouseMapping).toHaveBeenCalledTimes(1);
    expect(api.tenantAdminSetErpnextTransitWarehouseMapping).toHaveBeenCalledWith(
      "Goods In Transit - RTL",
    );
    expect((await within(panel()).findByTestId("transit-mapping-active")).textContent).toContain(
      "Goods In Transit - RTL",
    );
  });

  test("a 409 on set names the conflict, is not re-sent, and re-reads the mapping", async () => {
    api.tenantAdminSetErpnextTransitWarehouseMapping.mockResolvedValue(failure(409));
    renderPage();
    await within(panel()).findByTestId("transit-mapping-none");
    fireEvent.change(within(panel()).getByLabelText(/ERPNext transit Warehouse reference/), {
      target: { value: "Goods In Transit - RTL" },
    });
    fireEvent.click(within(panel()).getByRole("button", { name: "Review" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Set transit warehouse" }));
    expect(await within(panel()).findByText(/A transit warehouse is already set/)).toBeTruthy();
    expect(api.tenantAdminSetErpnextTransitWarehouseMapping).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(api.tenantAdminGetErpnextTransitWarehouseMapping).toHaveBeenCalledTimes(2),
    );
  });

  test("an active mapping is retired with the version on screen, after the confirm", async () => {
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: transitRow() }),
    );
    api.tenantAdminRetireErpnextTransitWarehouseMapping.mockResolvedValue(
      ok(transitRow({ retired_at: "2026-12-03T08:00:00Z" })),
    );
    renderPage();
    const active = await within(panel()).findByTestId("transit-mapping-active");
    fireEvent.click(within(active).getByRole("button", { name: "Retire" }));
    expect(api.tenantAdminRetireErpnextTransitWarehouseMapping).not.toHaveBeenCalled();
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(ok({ mapping: null }));
    const confirm = within(panel()).getByRole("region", {
      name: "Retire the transit warehouse mapping",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "Retire" }));
    expect(await within(panel()).findByText("Transit warehouse mapping retired.")).toBeTruthy();
    expect(api.tenantAdminRetireErpnextTransitWarehouseMapping).toHaveBeenCalledWith(TRANSIT, 4);
    expect(await within(panel()).findByTestId("transit-mapping-none")).toBeTruthy();
  });

  test("a failed read shows the failure and offers no set form", async () => {
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(failure(500));
    renderPage();
    expect(await within(panel()).findByRole("button", { name: /Retry|Try again/ })).toBeTruthy();
    expect(within(panel()).queryByTestId("transit-mapping-none")).toBeNull();
    expect(within(panel()).queryByRole("button", { name: "Review" })).toBeNull();
  });
  test("a 409 on set stays readable after the re-read finds a mapping", async () => {
    api.tenantAdminSetErpnextTransitWarehouseMapping.mockResolvedValue(failure(409));
    renderPage();
    await within(panel()).findByTestId("transit-mapping-none");
    fireEvent.change(within(panel()).getByLabelText(/ERPNext transit Warehouse reference/), {
      target: { value: "Goods In Transit - RTL" },
    });
    fireEvent.click(within(panel()).getByRole("button", { name: "Review" }));
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: transitRow() }),
    );
    fireEvent.click(within(panel()).getByRole("button", { name: "Set transit warehouse" }));
    await within(panel()).findByTestId("transit-mapping-active");
    expect(within(panel()).getByText(/A transit warehouse is already set/)).toBeTruthy();
  });

  test("a 404 on retire stays readable after the re-read finds none", async () => {
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(
      ok({ mapping: transitRow() }),
    );
    api.tenantAdminRetireErpnextTransitWarehouseMapping.mockResolvedValue(failure(404));
    renderPage();
    const active = await within(panel()).findByTestId("transit-mapping-active");
    fireEvent.click(within(active).getByRole("button", { name: "Retire" }));
    api.tenantAdminGetErpnextTransitWarehouseMapping.mockResolvedValue(ok({ mapping: null }));
    const confirm = within(panel()).getByRole("region", {
      name: "Retire the transit warehouse mapping",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "Retire" }));
    await within(panel()).findByTestId("transit-mapping-none");
    expect(within(panel()).getByRole("alert")).toBeTruthy();
    expect(api.tenantAdminRetireErpnextTransitWarehouseMapping).toHaveBeenCalledTimes(1);
  });
});
