import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { settingsCopyFor } from "@/next/org/settingsCopy";
import OrgPage from "@/next/pages/OrgPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fullNone } from "./ai-plan-fixtures";

/**
 * RT-1790 (O2) Organization settings views in VNext: Shift variance policy, Tax, Features and Brand.
 * Each view sends its classic read once, only when it opens (several are audited reads), and
 * Overview sends none. A tenant_admin reads Tax but is told only the owner changes it; Features
 * shows the self-approval row to the owner only and the count switch only with all-store access;
 * a non-disclosing 404 says "not available", never "not found"; a failure shows its request id.
 */
const S1 = "0190f000-0000-7000-8000-0000000007a1";
const ACTOR = "0190f000-0000-7000-8000-0000000007b1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";
const s = settingsCopyFor("en");

let role = "owner";
let storeId: string | null = null;
let access: "all" | "specific" = "all";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: false },
      active_tenant: { id: "t1", name: "Nile Demo Retail" },
      active_store: storeId ? { id: storeId, name: "Maadi" } : null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: access }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map([[ACTOR, "Salma"]]) }));

const api = vi.hoisted(() => ({
  consoleGetTenantCashVariancePolicy: vi.fn(),
  consoleListTenantCashVariancePolicyRevisions: vi.fn(),
  consoleGetTenantVatSetting: vi.fn(),
  getTrackedSellingSetting: vi.fn(),
  getShipmentTransfersSetting: vi.fn(),
  getCountSessionsSetting: vi.fn(),
  getCountSelfApprovalSetting: vi.fn(),
  consoleGetTenantLogo: vi.fn(),
  listAuditEvents: vi.fn(),
}));
vi.mock("@/lib/cash-variance-policy-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/cash-variance-policy-queries")>()),
  consoleGetTenantCashVariancePolicy: api.consoleGetTenantCashVariancePolicy,
  consoleListTenantCashVariancePolicyRevisions: api.consoleListTenantCashVariancePolicyRevisions,
}));
vi.mock("@/lib/vat-setting-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/vat-setting-queries")>()),
  consoleGetTenantVatSetting: api.consoleGetTenantVatSetting,
}));
vi.mock("@/lib/tracked-selling-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracked-selling-queries")>()),
  getTrackedSellingSetting: api.getTrackedSellingSetting,
}));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  getShipmentTransfersSetting: api.getShipmentTransfersSetting,
}));
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: async () => ({ status: 200, data: fullNone }),
  consolePutTenantAiFeatureOptOut: vi.fn(),
}));
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  getCountSessionsSetting: api.getCountSessionsSetting,
  getCountSelfApprovalSetting: api.getCountSelfApprovalSetting,
}));
vi.mock("@/lib/tenant-branding-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tenant-branding-queries")>()),
  consoleGetTenantLogo: api.consoleGetTenantLogo,
}));
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  listAuditEvents: api.listAuditEvents,
}));

let allowed = ["/settings", "/audit", "/stores"];
let limited = false;
function adapter(): VNextAdapter {
  return {
    userId: "me",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "Owner",
    tenantName: "Nile Demo Retail",
    scope: {
      storeId,
      storeName: storeId ? "Maadi" : null,
      kind: limited ? "mine" : "tenant",
      limited,
      accessCount: null,
    },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: [{ id: S1, name: "Maadi" }], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (x) => x,
    salesAsk: null,
  };
}

function mount(path: string) {
  const client = createQueryClient();
  const router = createMemoryRouter(
    [
      {
        element: <Outlet />,
        children: [
          { path: "/next/org/:view?/:item?", element: <OrgPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return { client, router };
}

const ok = (data: unknown) => ({ status: 200, data, error: undefined, response: undefined });
const refused = (status: number) => ({
  status,
  data: undefined,
  error: { error: { code: "x", request_id: REQUEST_ID } },
});

const POLICY = {
  tenantDefault: {
    policyValue: { mode: "limit", limitAmount: "250.00", currencyCode: "EGP" },
    policySource: "tenant",
  },
  latestRevisionId: "r2",
  latestRevision: {
    revisionId: "r2",
    policyValue: { mode: "limit", limitAmount: "250.00", currencyCode: "EGP" },
    reason: "Tighter close for the holidays",
    effectiveFrom: "2026-12-01T08:00:00Z",
    createdByUserId: ACTOR,
  },
};
const revision = (i: number) => ({
  revisionId: `r${i}`,
  kind: "set",
  permanent: false,
  policyValue: { mode: "limit", limitAmount: `${i}00.00`, currencyCode: "EGP" },
  reason: `Revision ${i}`,
  effectiveFrom: `2026-11-0${i}T08:00:00Z`,
  effectiveUntil: null,
  createdByUserId: ACTOR,
  approvedByUserId: null,
  state: i === 2 ? "current" : "superseded",
});
const VAT = {
  tenantId: "t1",
  vatRegistered: true,
  latestRevisionId: "v1",
  latestRevision: {
    revisionId: "v1",
    vatRegistered: true,
    reason: "Registered with the tax authority",
    createdAt: "2026-11-20T10:00:00Z",
    createdByUserId: ACTOR,
  },
  apply: { status: "applied", appliedAt: "2026-11-20T10:05:00Z", failureCode: null },
};
const TRACKED = {
  enabled: false,
  changedAt: null,
  changedBy: null,
  preconditionsMet: false,
  unmetPreconditions: ["identity_anchor"],
};
const TRANSFERS = {
  enabled: false,
  changedAt: "2026-11-02T08:00:00Z",
  changedBy: ACTOR,
  delayedTransferThresholdDays: 3,
  readinessMet: false,
  unmetReadiness: [{ code: "transit_warehouse_unmapped", message: "server words" }],
};
const COUNTS = {
  enabled: false,
  changedAt: null,
  changedBy: null,
  readinessMet: false,
  unmetReadiness: [{ code: "store_warehouse_unmapped", storeId: S1, message: "server words" }],
};
const SELF = {
  enabled: true,
  reason: "One-person shop",
  changedAt: "2026-11-03T08:00:00Z",
  changedBy: ACTOR,
};

const settingsReads = () => [
  api.consoleGetTenantCashVariancePolicy,
  api.consoleListTenantCashVariancePolicyRevisions,
  api.consoleGetTenantVatSetting,
  api.getTrackedSellingSetting,
  api.getShipmentTransfersSetting,
  api.getCountSessionsSetting,
  api.getCountSelfApprovalSetting,
  api.consoleGetTenantLogo,
];

beforeEach(() => {
  access = "all";
  setLocale("en");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  // jsdom has no image decoder: the logo canvas stays blank, as for an undecodable rendition.
  globalThis.createImageBitmap = vi.fn(() => Promise.reject(new Error("no decoder")));
  role = "owner";
  allowed = ["/settings", "/audit", "/stores"];
  limited = false;
  storeId = null;
  for (const fn of Object.values(api)) fn.mockReset();
  api.consoleGetTenantCashVariancePolicy.mockResolvedValue(ok(POLICY));
  api.consoleListTenantCashVariancePolicyRevisions.mockResolvedValue(
    ok({ items: [revision(2), revision(1)], nextCursor: null }),
  );
  api.consoleGetTenantVatSetting.mockResolvedValue(ok(VAT));
  api.getTrackedSellingSetting.mockResolvedValue(ok(TRACKED));
  api.getShipmentTransfersSetting.mockResolvedValue(ok(TRANSFERS));
  api.getCountSessionsSetting.mockResolvedValue(ok(COUNTS));
  api.getCountSelfApprovalSetting.mockResolvedValue(ok(SELF));
  api.consoleGetTenantLogo.mockResolvedValue(
    ok({ revision: 4, tenant_display_name: "Nile Demo Retail", logo: null }),
  );
});
afterEach(() => cleanup());

/** Exactly these reads ran (each once), and no other settings read. */
function onlyReads(...called: ReturnType<typeof vi.fn>[]) {
  for (const fn of settingsReads()) {
    if (called.includes(fn)) expect(fn).toHaveBeenCalledTimes(1);
    else expect(fn).not.toHaveBeenCalled();
  }
}

describe("Organization settings views (O2)", () => {
  test("Overview sends no settings read (AC f)", async () => {
    mount("/next/org");
    await screen.findByRole("heading", { level: 1, name: "Organization" });
    onlyReads();
  });

  test("Shift variance policy: the classic reads once, the value, the author, the history", async () => {
    mount("/next/org/cash-policy");
    expect(await screen.findByText("Tighter close for the holidays")).toBeTruthy();
    expect(api.consoleGetTenantCashVariancePolicy).toHaveBeenCalledWith("t1");
    expect(screen.getByText("Tenant default")).toBeTruthy();
    expect(screen.getAllByText("Salma").length).toBeGreaterThan(0);
    await screen.findByText("Revision 1");
    expect(api.consoleListTenantCashVariancePolicyRevisions).toHaveBeenCalledWith("t1", {
      cursor: undefined,
    });
    onlyReads(
      api.consoleGetTenantCashVariancePolicy,
      api.consoleListTenantCashVariancePolicyRevisions,
    );
    expect(screen.getByRole("link", { name: /Stores/ }).getAttribute("href")).toBe(
      "/next/network/stores",
    );
    // O3: the owner changes the default here, not on the classic screen.
    expect(screen.getByRole("button", { name: "Change the default" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Change it in the classic console/ })).toBeNull();
  });

  test("history Load more sends the next cursor, and a failed policy read shows its request id", async () => {
    api.consoleListTenantCashVariancePolicyRevisions.mockResolvedValueOnce(
      ok({ items: [revision(2)], nextCursor: "c2" }),
    );
    mount("/next/org/cash-policy");
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await screen.findByText("Revision 1");
    expect(api.consoleListTenantCashVariancePolicyRevisions).toHaveBeenLastCalledWith("t1", {
      cursor: "c2",
    });
    cleanup();

    api.consoleGetTenantCashVariancePolicy.mockReset();
    api.consoleGetTenantCashVariancePolicy.mockResolvedValueOnce(refused(500));
    api.consoleGetTenantCashVariancePolicy.mockResolvedValueOnce(ok(POLICY));
    mount("/next/org/cash-policy");
    expect(
      await screen.findByText(/Couldn.t load Shift variance policy\. Try again\./),
    ).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Tighter close for the holidays")).toBeTruthy();
  });

  test("a 403 says not allowed and a 429 says wait; neither offers a retry", async () => {
    api.consoleGetTenantCashVariancePolicy.mockResolvedValue(refused(403));
    mount("/next/org/cash-policy");
    expect(await screen.findByText(/You don.t have access to this setting\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    cleanup();

    api.consoleGetTenantCashVariancePolicy.mockResolvedValue(refused(429));
    mount("/next/org/cash-policy");
    expect(await screen.findByText(/Too many requests\. Open this view again/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("Features: each switch opens here for the roles the server accepts (RT-1793)", async () => {
    mount("/next/org/features");
    for (const name of [
      "Switch batch selling on",
      "Switch on stock transfers",
      "Switch on Count Sessions",
      "Stop allowing self-approval",
    ]) {
      expect(await screen.findByRole("button", { name })).toBeTruthy();
    }
    expect(screen.queryByRole("link", { name: /Change it in the classic console/ })).toBeNull();
  });

  test("a failed history read says why by status; a 429 offers no retry (RT-1792)", async () => {
    api.consoleListTenantCashVariancePolicyRevisions.mockResolvedValue({
      status: 429,
      data: undefined,
      error: { error: { code: "rate_limited", request_id: REQUEST_ID } },
    });
    mount("/next/org/cash-policy");
    const history = (await screen.findByRole("heading", { name: "Revision history" })).closest(
      "section",
    ) as HTMLElement;
    expect(await within(history).findByText(/Too many requests/)).toBeTruthy();
    expect(within(history).getByText(REQUEST_ID)).toBeTruthy();
    expect(within(history).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("Copy says Copied only after the clipboard write succeeded", async () => {
    const writeText = vi.fn(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    api.consoleGetTenantCashVariancePolicy.mockResolvedValue(refused(500));
    mount("/next/org/cash-policy");
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(REQUEST_ID));
    expect(screen.queryByText("Copied")).toBeNull();
  });

  test("a non-disclosing 404 says not available, never not found", async () => {
    api.consoleGetTenantCashVariancePolicy.mockResolvedValue(refused(404));
    mount("/next/org/cash-policy");
    expect(await screen.findByText(s.unavailable)).toBeTruthy();
    expect(screen.queryByText(/not found/i)).toBeNull();
  });

  test("Tax: the owner changes it here (RT-1795); a tenant_admin is told only the owner changes it", async () => {
    mount("/next/org/tax");
    expect(await screen.findByText("Registered")).toBeTruthy();
    expect(screen.getByText("Registered with the tax authority")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel the registration…" })).toBeTruthy();
    onlyReads(api.consoleGetTenantVatSetting);
    cleanup();

    role = "tenant_admin";
    mount("/next/org/tax");
    expect(await screen.findByText(s.vatOwnerOnly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel the registration…" })).toBeNull();
  });

  test("Features (owner): four rows, each read once, unmet conditions in words with their codes", async () => {
    mount("/next/org/features");
    expect(await screen.findByText("Small-shop self-approval")).toBeTruthy();
    await screen.findByText("(identity_anchor)");
    await screen.findByText("(transit_warehouse_unmapped)");
    const counts = await screen.findByText("(store_warehouse_unmapped)");
    expect(within(counts.closest("li") as HTMLElement).getByText(/Maadi/)).toBeTruthy();
    expect(await screen.findByText("One-person shop")).toBeTruthy();
    onlyReads(
      api.getTrackedSellingSetting,
      api.getShipmentTransfersSetting,
      api.getCountSessionsSetting,
      api.getCountSelfApprovalSetting,
    );
    expect(screen.queryByText("server words")).toBeNull();
  });

  test("Features (store-limited tenant_admin): no self-approval row or read; the count switch is not offered", async () => {
    role = "tenant_admin";
    limited = true;
    allowed = ["/settings"];
    mount("/next/org/features");
    expect(await screen.findByText(s.countsLimited)).toBeTruthy();
    expect(screen.queryByText("Small-shop self-approval")).toBeNull();
    expect(await screen.findByRole("button", { name: "Switch on stock transfers" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch on Count Sessions" })).toBeNull();
    await waitFor(() => expect(api.getShipmentTransfersSetting).toHaveBeenCalledTimes(1));
    expect(api.getCountSelfApprovalSetting).not.toHaveBeenCalled();
  });

  test("Features: the batch-selling gate's 404 says not available", async () => {
    api.getTrackedSellingSetting.mockResolvedValue(refused(404));
    mount("/next/org/features");
    expect(await screen.findByText(s.unavailable)).toBeTruthy();
  });

  test("Brand: no logo yet, and the classic branding page for a change", async () => {
    mount("/next/org/brand");
    expect(await screen.findByText(/The tenant has no logo/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Change it in the classic console/ }).getAttribute("href"),
    ).toBe("/tenants/t1/branding");
    onlyReads(api.consoleGetTenantLogo);
  });

  test("Brand: a failed read keeps the classic change link (RT-1750); a refused read hides it", async () => {
    api.consoleGetTenantLogo.mockResolvedValue(refused(500));
    mount("/next/org/brand");
    expect(await screen.findByRole("button", { name: /Try again/ })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Change it in the classic console/ }).getAttribute("href"),
    ).toBe("/tenants/t1/branding");
    cleanup();
    api.consoleGetTenantLogo.mockResolvedValue(refused(404));
    mount("/next/org/brand");
    expect(await screen.findByText(s.unavailable)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Change it in the classic console/ })).toBeNull();
  });

  test("a direct link to a settings view without /settings explains why, and reads nothing", async () => {
    allowed = ["/audit"];
    mount("/next/org/tax");
    expect(await screen.findByText(s.settingsNoAccess)).toBeTruthy();
    onlyReads();
  });
});

describe("RTV-120: a store-limited tenant_admin", () => {
  test("Shift variance policy: the value and why, with no change button", async () => {
    role = "tenant_admin";
    access = "specific";
    mount("/next/org/cash-policy");
    expect(await screen.findByText(/needs access to every store/)).toBeTruthy();
    expect(document.getElementById("d-org-publish")).toBeNull();
  });

  test("Brand: the reason in place of the change link", async () => {
    role = "tenant_admin";
    access = "specific";
    mount("/next/org/brand");
    expect(await screen.findByText(/needs access to every store/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /classic console/ })).toBeNull();
  });
});
