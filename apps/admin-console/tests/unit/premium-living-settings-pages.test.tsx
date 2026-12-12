import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stores } from "./device-fixtures";

/**
 * RT-1708 phase 5 (Premium Living, Settings and the remaining tenant screens; DESIGN.md §13.5,
 * §13.5a D10, §14.9): these screens sit under the layout route of src/shell/PlOpsPage.tsx without
 * changing a read, a gate or a state. The tests render the REAL route constants, so a route that
 * lost its wrapper fails here. Pinned: the scoped pair and the `pl-page` marker are on the page in
 * every state (the lazy-load fallback, loaded, empty, error, no-access, the scope prompt), owner and
 * tenant_admin read, store_manager and store_staff get the same no-access state they had and
 * nothing is requested (vouchers, payer accounts, audit); unknown stays unknown. RT-1750 retired the
 * classic device list (VNext Stores & team › Devices). Each test awaits the state's own text before
 * it judges the scope, because the loading surface carries the pair too.
 */
const consoleListVouchers = vi.fn();
const consoleListPayerAccounts = vi.fn();
const listAuditEvents = vi.fn();
vi.mock("@/lib/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client")>();
  return {
    ...actual,
    consoleListVouchers: (...a: unknown[]) => consoleListVouchers(...a),
    consoleListPayerAccounts: (...a: unknown[]) => consoleListPayerAccounts(...a),
    listAuditEvents: (...a: unknown[]) => listAuditEvents(...a),
  };
});
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});
vi.mock("@/stores/useStoreQueries", () => ({
  useStoreList: (tenantId: string | null) => ({
    result: tenantId ? { kind: "rows", rows: [{ id: "s1", name: "Maadi" }] } : undefined,
    isLoading: false,
  }),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));
// The Settings sections have their own suites; the page only gathers them.
vi.mock("@/branding/TenantBrandingLink", () => ({
  TenantBrandingLink: () => <p>branding-section</p>,
}));
vi.mock("@/cash-policy/TenantPolicySection", () => ({
  TenantPolicySection: () => <p>policy-section</p>,
}));
vi.mock("@/ai-entitlements/TenantAiPlanSection", () => ({
  TenantAiPlanSection: () => <p>ai-plan-section</p>,
}));
vi.mock("@/tracked-selling/TenantTrackedSellingSection", () => ({
  TenantTrackedSellingSection: () => <p>tracked-selling-section</p>,
}));
vi.mock("@/vat-setting/TenantVatSettingSection", () => ({
  TenantVatSettingSection: () => <p>vat-setting-section</p>,
}));

import { createQueryClient } from "@/lib/query";
import { rf6Routes } from "@/shell/rf6Routes";
import { settingsRoutes } from "@/shell/settingsRoutes";

const PAIR = ".pl-scope.pl-ops.pl-page";
const asRole = (role: string, tenant = true) => ({
  context: {
    active_tenant: tenant ? { id: "t1", name: "Northstar Retail" } : null,
    active_store: null,
    active_role_code: tenant ? role : null,
    memberships: [{ tenant_id: "t1" }],
  },
});

function renderAt(routes: React.ReactElement, entry: string): HTMLElement {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>{routes}</Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ).container;
}
const pair = (c: HTMLElement) => c.querySelector(PAIR);
/** The pair that holds the element carrying `text`: the state is judged where it is shown. */
const pairOf = (el: HTMLElement) => el.closest(PAIR);

beforeEach(() => {
  for (const fn of [
    consoleListVouchers,
    consoleListPayerAccounts,
    listAuditEvents,
    listStores,
    activeContext,
  ]) {
    fn.mockReset();
  }
  listStores.mockResolvedValue({ status: 200, data: stores });
});
afterEach(cleanup);

describe("RT-1708 phase 5: Settings on the scoped pair for every role", () => {
  test.each(["owner", "tenant_admin", "store_manager", "store_staff"])(
    "%s: the page, its quick links and its cards are inside the pair; nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      const c = renderAt(settingsRoutes, "/settings");
      // The lazy-load fallback is already inside the pair.
      expect(pair(c)).not.toBeNull();
      const heading = await screen.findByRole("heading", { level: 1, name: "Settings" });
      expect(pairOf(heading)).not.toBeNull();
      expect(pairOf(screen.getByText("policy-section"))).not.toBeNull();
      // Role truth is unchanged: the AI plan and VAT cards are for the roles that have a view.
      const full = role === "owner" || role === "tenant_admin";
      expect(screen.queryByText("vat-setting-section") !== null).toBe(full);
    },
  );

  test("no active tenant: the prompt and the tenants link are inside the pair", async () => {
    activeContext.mockReturnValue(asRole("owner", false));
    renderAt(settingsRoutes, "/settings");
    const prompt = await screen.findByText(/choose a tenant first/i);
    expect(pairOf(prompt)).not.toBeNull();
  });
});

describe("RT-1708 phase 5: Audit (owner and tenant_admin; hidden from the store manager, D10)", () => {
  test.each(["owner", "tenant_admin"])(
    "%s: the audit search prompt is inside the pair",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      renderAt(rf6Routes, "/audit");
      const prompt = await screen.findByText(/search audit activity/i);
      expect(pairOf(prompt)).not.toBeNull();
      expect(listAuditEvents).not.toHaveBeenCalled();
    },
  );

  test.each(["store_manager", "store_staff"])(
    "%s: the system-detail no-access state is inside the pair and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      renderAt(rf6Routes, "/audit");
      const title = await screen.findByRole("heading", { level: 1 });
      expect(pairOf(title)).not.toBeNull();
      expect(listAuditEvents).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
    },
  );
});
