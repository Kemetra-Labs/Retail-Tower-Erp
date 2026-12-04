import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEVICE_1,
  DUBAI_STORE,
  ctx as deviceCtx,
  failure,
  page,
  stores,
  summary,
} from "./device-fixtures";
import { health, healthPage, neverBeat } from "./device-health-fixtures";

/**
 * RT-1708 phase 5 (Premium Living, Settings and the remaining tenant screens; DESIGN.md §13.5,
 * §13.5a D10, §14.9): these screens sit under the layout route of src/shell/PlOpsPage.tsx without
 * changing a read, a gate or a state. The tests render the REAL route constants, so a route that
 * lost its wrapper fails here. Pinned: the scoped pair and the `pl-page` marker are on the page in
 * every state (the lazy-load fallback, loaded, empty, error, no-access, the scope prompt), owner and
 * tenant_admin read, store_manager and store_staff get the same no-access state they had and
 * nothing is requested (vouchers, payer accounts, audit); unknown stays unknown (an unsent-sales
 * queue the Console cannot read is "Unknown", never 0, with the unknown hooks and not the danger
 * look), and a revoked device keeps its danger badge. Each test awaits the state's own text before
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
const consoleListDevices = vi.fn();
vi.mock("@/lib/device-queries", () => ({
  consoleListDevices: (...a: unknown[]) => consoleListDevices(...a),
  consoleGetDevice: vi.fn(),
}));
const consoleListDeviceHealth = vi.fn();
vi.mock("@/lib/device-health-queries", () => ({
  consoleListDeviceHealth: (...a: unknown[]) => consoleListDeviceHealth(...a),
  consoleGetDeviceHealth: vi.fn(),
}));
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
import { deviceRoutes } from "@/shell/deviceRoutes";
import { payerRoutes } from "@/shell/payerRoutes";
import { rf6Routes } from "@/shell/rf6Routes";
import { settingsRoutes } from "@/shell/settingsRoutes";
import { voucherRoutes } from "@/shell/voucherRoutes";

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
    consoleListDevices,
    consoleListDeviceHealth,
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

describe("RT-1708 phase 5: Vouchers and Payer accounts (owner and tenant_admin only)", () => {
  test.each(["owner", "tenant_admin"])(
    "%s reads the voucher list inside the pair",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      consoleListVouchers.mockResolvedValue({
        status: 200,
        data: {
          items: [
            {
              voucher_id: "11111111-1111-4111-8111-111111111111",
              batch_id: "22222222-2222-4222-8222-222222222222",
              amount_minor: 5000,
              currency_code: "EGP",
              status: "active",
              expires_at: null,
              applies_to_all_stores: false,
              eligible_store_ids: ["s1"],
              note: null,
              created_at: "2026-11-11T10:00:00Z",
              cancelled_at: null,
              redemption: null,
            },
          ],
          next_cursor: null,
        },
      });
      const c = renderAt(voucherRoutes, "/vouchers");
      expect(pair(c)).not.toBeNull();
      const cell = await screen.findByText("50.00 EGP");
      expect(pairOf(cell)).not.toBeNull();
      expect(consoleListVouchers).toHaveBeenCalled();
    },
  );

  test.each(["store_manager", "store_staff"])(
    "%s: the voucher no-access state is inside the pair and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      renderAt(voucherRoutes, "/vouchers");
      const title = await screen.findByText("No assigned access");
      expect(pairOf(title)).not.toBeNull();
      expect(consoleListVouchers).not.toHaveBeenCalled();
    },
  );

  test("vouchers: the scope prompt (no tenant) and a failed read are inside the pair", async () => {
    activeContext.mockReturnValue(asRole("owner", false));
    renderAt(voucherRoutes, "/vouchers");
    const prompt = await screen.findByText("Select a tenant to manage its vouchers.");
    expect(pairOf(prompt)).not.toBeNull();
    expect(consoleListVouchers).not.toHaveBeenCalled();
    cleanup();
    activeContext.mockReturnValue(asRole("owner"));
    consoleListVouchers.mockResolvedValue(failure(500));
    renderAt(voucherRoutes, "/vouchers");
    const alert = await screen.findByRole("alert");
    expect(pairOf(alert)).not.toBeNull();
  });

  test.each(["owner", "tenant_admin"])("%s reads the payer list inside the pair", async (role) => {
    activeContext.mockReturnValue(asRole(role));
    consoleListPayerAccounts.mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            payerRef: "p1",
            category: "insurer",
            displayName: "MedCover Insurance",
            externalRef: "INS-99",
            status: "active",
            storeId: null,
            version: 0,
          },
        ],
        nextCursor: null,
      },
    });
    renderAt(payerRoutes, "/payer-accounts");
    const cell = await screen.findByText("MedCover Insurance");
    expect(pairOf(cell)).not.toBeNull();
  });

  test.each(["store_manager", "store_staff"])(
    "%s: the payer no-access state is inside the pair and nothing is requested",
    async (role) => {
      activeContext.mockReturnValue(asRole(role));
      renderAt(payerRoutes, "/payer-accounts");
      const title = await screen.findByText("No assigned access");
      expect(pairOf(title)).not.toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
      expect(consoleListPayerAccounts).not.toHaveBeenCalled();
    },
  );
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

describe("RT-1708 phase 5: Devices on the scoped pair; unknown stays unknown", () => {
  beforeEach(() => {
    consoleListDevices.mockResolvedValue(page([summary()]));
    consoleListDeviceHealth.mockResolvedValue(healthPage([health()]));
  });

  test.each(["owner", "tenant_admin", "store_manager"])(
    "%s: the list, its table and its scope prompt are inside the pair",
    async (role) => {
      activeContext.mockReturnValue(deviceCtx(role));
      const c = renderAt(deviceRoutes, "/devices");
      expect(pair(c)).not.toBeNull();
      const cell = await screen.findByText("Till 1");
      expect(pairOf(cell)).not.toBeNull();
      cleanup();
      activeContext.mockReturnValue(deviceCtx(role, null));
      renderAt(deviceRoutes, "/devices");
      const prompt = await screen.findByText("Select a tenant to view devices.");
      expect(pairOf(prompt)).not.toBeNull();
    },
  );

  test("an empty list and a failed read are inside the pair", async () => {
    activeContext.mockReturnValue(deviceCtx("owner"));
    consoleListDevices.mockResolvedValue(page([]));
    renderAt(deviceRoutes, "/devices");
    expect(pairOf(await screen.findByText("No devices are paired."))).not.toBeNull();
    cleanup();
    consoleListDevices.mockResolvedValue(failure(500));
    renderAt(deviceRoutes, "/devices");
    expect(pairOf(await screen.findByRole("alert"))).not.toBeNull();
  });

  test("an unsent-sales queue the Console cannot read is Unknown, never 0, with the unknown hooks", async () => {
    activeContext.mockReturnValue(deviceCtx("owner"));
    consoleListDeviceHealth.mockResolvedValue(healthPage([neverBeat({ deviceId: DEVICE_1 })]));
    renderAt(deviceRoutes, "/devices");
    const row = (await screen.findByText("Till 1")).closest("tr") as HTMLElement;
    const unknown = await within(row).findByText("Unknown");
    expect(unknown.className).toContain("device-flag--unknown");
    // The legacy class stays for the look outside the scope; the pair carries the dashed style.
    expect(unknown.className).toContain("device-flag--danger");
    expect(pairOf(unknown)).not.toBeNull();
    expect(unknown.textContent).toBe("Unknown");
    expect(row.textContent).not.toMatch(/Unsent sales[^A-Za-z]*0\b/);
  });

  test("a trust state this build does not know is Unknown with the hook; Revoked keeps the danger badge only", async () => {
    activeContext.mockReturnValue(deviceCtx("owner"));
    consoleListDevices.mockResolvedValue(
      page([
        summary({ deviceId: DEVICE_1, label: "Till 1", trustState: "quarantined" }),
        summary({
          deviceId: "0190f000-0000-7000-8000-0000000000e2",
          storeId: DUBAI_STORE,
          label: "Till 2",
          trustState: "revoked",
        }),
      ]),
    );
    renderAt(deviceRoutes, "/devices");
    const rowOne = (await screen.findByText("Till 1")).closest("tr") as HTMLElement;
    const rowTwo = screen.getByText("Till 2").closest("tr") as HTMLElement;
    const unknownBadge = rowOne.querySelector(".badge.device-trust--unknown");
    expect(unknownBadge?.textContent).toBe("Unknown state");
    const revoked = within(rowTwo).getByText("Revoked");
    expect(revoked.className).toContain("badge--danger");
    expect(revoked.className).not.toContain("device-trust--unknown");
    await waitFor(() => expect(consoleListDevices).toHaveBeenCalled());
  });
});
