import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import OrgPage from "@/next/pages/OrgPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fullNone } from "./ai-plan-fixtures";

/**
 * RT-1793 (O5) Organization > Features switches: one confirm Sheet per switch (`?panel=feature:<id>`)
 * through the classic client function and classifier. An unmet readiness 409 reads the setting again
 * and lists the conditions by code in words; an answer that never arrived reads it again before the
 * switch is offered again; the count refusals show their catalog messages; self-approval is the
 * owner's, with a reason (1 to 500) when allowing it; a batch-selling change replaces the read the
 * shell's tracking signal uses.
 */
const S1 = "0190f000-0000-7000-8000-0000000007a1";
const ACTOR = "0190f000-0000-7000-8000-0000000007b1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

let role: string | null = "owner";
let platformAdmin = false;
let storeId: string | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: platformAdmin },
      active_tenant: { id: "t1", name: "Nile Demo Retail" },
      active_store: storeId ? { id: storeId, name: "Maadi" } : null,
      active_role_code: role,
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
  setTrackedSellingSetting: vi.fn(),
  setShipmentTransfersSetting: vi.fn(),
  setCountSessionsSetting: vi.fn(),
  setCountSelfApprovalSetting: vi.fn(),
  getPurchaseOrdersSetting: vi.fn(),
  setPurchaseOrdersSetting: vi.fn(),
}));
vi.mock("@/lib/purchase-order-queries", () => ({
  getPurchaseOrdersSetting: api.getPurchaseOrdersSetting,
  setPurchaseOrdersSetting: api.setPurchaseOrdersSetting,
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
  setTrackedSellingSetting: api.setTrackedSellingSetting,
}));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  getShipmentTransfersSetting: api.getShipmentTransfersSetting,
  setShipmentTransfersSetting: api.setShipmentTransfersSetting,
}));
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: async () => ({ status: 200, data: fullNone }),
  consolePutTenantAiFeatureOptOut: vi.fn(),
}));
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  getCountSessionsSetting: api.getCountSessionsSetting,
  getCountSelfApprovalSetting: api.getCountSelfApprovalSetting,
  setCountSessionsSetting: api.setCountSessionsSetting,
  setCountSelfApprovalSetting: api.setCountSelfApprovalSetting,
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
const SELF = { enabled: false, reason: null, changedAt: null, changedBy: null };
const ORDERS_OFF = { enabled: false, changedAt: null, changedBy: null };

beforeEach(() => {
  setLocale("en");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  platformAdmin = false;
  allowed = ["/settings", "/audit", "/stores"];
  limited = false;
  storeId = null;
  for (const fn of Object.values(api)) fn.mockReset();
  api.getTrackedSellingSetting.mockResolvedValue(ok(TRACKED));
  api.getShipmentTransfersSetting.mockResolvedValue(ok(TRANSFERS));
  api.getCountSessionsSetting.mockResolvedValue(ok(COUNTS));
  api.getCountSelfApprovalSetting.mockResolvedValue(ok(SELF));
  api.getPurchaseOrdersSetting.mockResolvedValue(ok(ORDERS_OFF));
});
afterEach(() => cleanup());

const answer = (status: number, code: string) => ({
  status,
  data: undefined,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});

async function openSwitch(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog");
}

/**
 * RT-1804: a switch whose conditions are unmet cannot be opened from its button, so the refusal
 * paths (a read that is stale by the time of Send) are reached by the sheet's own link.
 */
async function openLinked(panel: string) {
  mount(`/next/org/features?panel=feature:${panel}`);
  return screen.findByRole("dialog");
}

function send(dialog: HTMLElement, name: string) {
  fireEvent.click(within(dialog).getByRole("button", { name }));
}

describe("Organization feature switches (O5)", () => {
  test("a switch with unmet conditions is not offered as live; it says why and opens nothing (RT-1804)", async () => {
    const { router } = mount("/next/org/features");
    for (const name of [
      "Switch on stock transfers",
      "Switch on Count Sessions",
      "Switch batch selling on",
    ]) {
      const button = await screen.findByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      const note = document.getElementById(button.getAttribute("aria-describedby") ?? "");
      expect(note?.textContent).toBe("It can be switched on once every condition above is met.");
      fireEvent.click(button);
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.state.location.search).toBe("");
  });

  test("a not-ready read with no listed condition still blocks the switch (RT-1804)", async () => {
    api.getCountSessionsSetting.mockResolvedValue(
      ok({ ...COUNTS, readinessMet: false, unmetReadiness: [] }),
    );
    mount("/next/org/features");
    const button = await screen.findByRole("button", { name: "Switch on Count Sessions" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });

  test("once its conditions are met, the switch opens its sheet from the button", async () => {
    api.getShipmentTransfersSetting.mockResolvedValue(
      ok({ ...TRANSFERS, readinessMet: true, unmetReadiness: [] }),
    );
    const { router } = mount("/next/org/features");
    const button = await screen.findByRole("button", { name: "Switch on stock transfers" });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    await openSwitch("Switch on stock transfers");
    expect(router.state.location.search).toBe("?panel=feature%3Atransfers");
  });

  test("transfers: the sheet names the change and what is not met; Send sends once, then a toast", async () => {
    api.setShipmentTransfersSetting.mockResolvedValue(ok({ ...TRANSFERS, enabled: true }));
    const dialog = await openLinked("transfers");
    expect(within(dialog).getByText(/closes the old instant transfer/)).toBeTruthy();
    expect(within(dialog).getByText(/every store of Nile Demo Retail/)).toBeTruthy();
    expect(within(dialog).getByText("(transit_warehouse_unmapped)")).toBeTruthy();
    // The safe default focus is Cancel (RT-1795 aligned the switches with the VAT sheet).
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" })),
    );
    send(dialog, "Switch on stock transfers");
    send(dialog, "Switch on stock transfers");
    expect(await screen.findByText("Setting saved.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.setShipmentTransfersSetting).toHaveBeenCalledTimes(1);
    expect(api.setShipmentTransfersSetting).toHaveBeenCalledWith(true);
    await waitFor(() => expect(api.getShipmentTransfersSetting).toHaveBeenCalledTimes(2));
  });

  test("counts: an unmet readiness 409 reads the setting again and keeps the conditions by code", async () => {
    api.setCountSessionsSetting.mockResolvedValue(answer(409, "count_sessions_readiness_unmet"));
    const dialog = await openLinked("counts");
    send(dialog, "Switch on Count Sessions");
    expect(
      await within(dialog).findByText(/something they depend on is not proven ready/),
    ).toBeTruthy();
    expect(within(dialog).getByText("(count_sessions_readiness_unmet)")).toBeTruthy();
    expect(within(dialog).getByText(REQUEST_ID)).toBeTruthy();
    expect(within(dialog).getByText("(store_warehouse_unmapped)")).toBeTruthy();
    expect(api.getCountSessionsSetting.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(api.setCountSessionsSetting).toHaveBeenCalledWith({ enabled: true });
    expect(screen.queryByText("server words")).toBeNull();
  });

  test("counts: an open count refuses switching off with its catalog message", async () => {
    api.getCountSessionsSetting.mockResolvedValue(
      ok({ ...COUNTS, enabled: true, readinessMet: null, unmetReadiness: null }),
    );
    api.setCountSessionsSetting.mockResolvedValue(answer(409, "count_sessions_open"));
    mount("/next/org/features");
    const dialog = await openSwitch("Switch off Count Sessions");
    send(dialog, "Switch off Count Sessions");
    expect(await within(dialog).findByText(/a count is still in progress/)).toBeTruthy();
    expect(api.setCountSessionsSetting).toHaveBeenCalledWith({ enabled: false });
  });

  test("no answer: the setting is read again first; once it shows the change, nothing more is sent", async () => {
    api.setShipmentTransfersSetting.mockRejectedValue(new TypeError("offline"));
    const dialog = await openLinked("transfers");
    api.getShipmentTransfersSetting.mockResolvedValue(
      ok({ ...TRANSFERS, enabled: true, readinessMet: true, unmetReadiness: [] }),
    );
    send(dialog, "Switch on stock transfers");
    expect(await within(dialog).findByText(/No answer arrived/)).toBeTruthy();
    expect(await within(dialog).findByText(/already in this state/)).toBeTruthy();
    const button = within(dialog).getByRole("button", { name: "Switch on stock transfers" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(api.setShipmentTransfersSetting).toHaveBeenCalledTimes(1);
  });

  test("self-approval (owner): a reason is needed to allow it; the body carries it", async () => {
    api.setCountSelfApprovalSetting.mockResolvedValue(
      ok({ enabled: true, reason: "One-person shop", changedAt: null, changedBy: ACTOR }),
    );
    mount("/next/org/features");
    const dialog = await openSwitch("Allow self-approval");
    send(dialog, "Allow self-approval");
    expect(
      await within(dialog).findByText("Write the reason for allowing self-approval."),
    ).toBeTruthy();
    expect(api.setCountSelfApprovalSetting).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "  One-person shop " },
    });
    send(dialog, "Allow self-approval");
    expect(await screen.findByText("Setting saved.")).toBeTruthy();
    expect(api.setCountSelfApprovalSetting).toHaveBeenCalledWith({
      enabled: true,
      reason: "One-person shop",
    });
  });

  test("self-approval: the owner-only 403 shows its catalog message and code", async () => {
    api.getCountSelfApprovalSetting.mockResolvedValue(
      ok({ enabled: true, reason: "x", changedAt: null, changedBy: null }),
    );
    api.setCountSelfApprovalSetting.mockResolvedValue(
      answer(403, "count_self_approval_owner_only"),
    );
    mount("/next/org/features");
    const dialog = await openSwitch("Stop allowing self-approval");
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    send(dialog, "Stop allowing self-approval");
    expect(
      await within(dialog).findByText(/Only the owner of the business can change this setting/),
    ).toBeTruthy();
    expect(within(dialog).getByText("(count_self_approval_owner_only)")).toBeTruthy();
    expect(api.setCountSelfApprovalSetting).toHaveBeenCalledWith({ enabled: false });
  });

  test("batch selling: a saved change replaces the read the shell's tracking signal uses", async () => {
    const on = { ...TRACKED, enabled: true, preconditionsMet: true, unmetPreconditions: [] };
    api.setTrackedSellingSetting.mockResolvedValue(ok(on));
    const { client } = mount("/next/org/features?panel=feature:tracked-selling");
    const dialog = await screen.findByRole("dialog");
    send(dialog, "Switch batch selling on");
    expect(await screen.findByText("Batch selling is switched on.")).toBeTruthy();
    expect(client.getQueryData(["tracked-selling", "t1", "owner"])).toEqual({
      kind: "ok",
      setting: on,
    });
    expect(api.setTrackedSellingSetting).toHaveBeenCalledWith({ enabled: true });
  });

  test("batch selling: unmet conditions refuse with the classic words and read again", async () => {
    api.setTrackedSellingSetting.mockResolvedValue(
      answer(409, "tracked_selling_preconditions_unmet"),
    );
    const dialog = await openLinked("tracked-selling");
    send(dialog, "Switch batch selling on");
    expect(await within(dialog).findByText(/at least one condition is not met now/)).toBeTruthy();
    await waitFor(() => expect(api.getTrackedSellingSetting).toHaveBeenCalledTimes(2));
  });

  test("batch selling: a 404 answer whose re-read also fails keeps the sheet, its line, and blocks Send", async () => {
    api.setTrackedSellingSetting.mockResolvedValue(answer(404, "not_found"));
    const dialog = await openLinked("tracked-selling");
    api.getTrackedSellingSetting.mockResolvedValue(answer(404, "not_found"));
    send(dialog, "Switch batch selling on");
    expect(await within(dialog).findByText(/not available now/)).toBeTruthy();
    expect(await within(dialog).findByText(/could not be read/)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
    const button = within(dialog).getByRole("button", { name: "Switch batch selling on" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  test("batch selling: no answer reads again, and the line says the outcome is unknown", async () => {
    api.setTrackedSellingSetting.mockRejectedValue(new TypeError("offline"));
    const dialog = await openLinked("tracked-selling");
    send(dialog, "Switch batch selling on");
    expect(await within(dialog).findByText(/whether the setting changed is unknown/)).toBeTruthy();
    expect(api.getTrackedSellingSetting.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test("counts: a 5xx is unknown (read again first); count_sessions_active shows its catalog words", async () => {
    api.setCountSessionsSetting
      .mockResolvedValueOnce(answer(503, "unavailable"))
      .mockResolvedValueOnce(answer(409, "count_sessions_active"));
    const dialog = await openLinked("counts");
    send(dialog, "Switch on Count Sessions");
    expect(await within(dialog).findByText(/No answer arrived/)).toBeTruthy();
    await waitFor(() => expect(api.getCountSessionsSetting).toHaveBeenCalledTimes(2));
    send(dialog, "Switch on Count Sessions");
    expect(await within(dialog).findByText(/counts through Count Sessions/)).toBeTruthy();
    expect(within(dialog).getByText("(count_sessions_active)")).toBeTruthy();
  });

  test("a store-limited owner gets no count switch, and is told why", async () => {
    limited = true;
    mount("/next/org/features");
    expect(await screen.findByRole("button", { name: "Switch on stock transfers" })).toBeTruthy();
    expect(await screen.findByText(/all stores/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch on Count Sessions" })).toBeNull();
  });

  test("a tenant_admin gets no self-approval switch, and its link opens nothing", async () => {
    role = "tenant_admin";
    mount("/next/org/features?panel=feature:self-approval");
    expect(await screen.findByRole("button", { name: "Switch on stock transfers" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /self-approval/ })).toBeNull();
  });

  test("RTV-47: a platform admin reads self-approval and gets no switch, unless they own the shop", async () => {
    platformAdmin = true;
    role = null;
    api.getCountSelfApprovalSetting.mockResolvedValue(
      ok({ enabled: true, reason: "One-person shop", changedAt: null, changedBy: ACTOR }),
    );
    mount("/next/org/features?panel=feature:self-approval");
    expect(await screen.findByText("One-person shop")).toBeTruthy();
    expect(screen.getByText("Only the owner of the business can change this.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Switch on stock transfers" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /self-approval/ })).toBeNull();
    cleanup();
    role = "owner";
    mount("/next/org/features");
    expect(await screen.findByRole("button", { name: "Stop allowing self-approval" })).toBeTruthy();
  });

  test("a store manager is offered no switch", async () => {
    role = "store_manager";
    mount("/next/org/features");
    await waitFor(() => expect(api.getCountSessionsSetting).toHaveBeenCalled());
    await screen.findByText("Batch selling");
    expect(screen.queryByRole("button", { name: /^Switch/ })).toBeNull();
  });
});

describe("Purchase orders switch (RTV-59)", () => {
  const panel = () => screen.findByRole("region", { name: "Purchase orders" });
  const NOT_SENT = "Purchase orders are kept in Retail Tower and are not sent to ERPNext.";

  test("an owner with every store switches it on after the confirm", async () => {
    api.setPurchaseOrdersSetting.mockResolvedValue(ok({ ...ORDERS_OFF, enabled: true }));
    mount("/next/org/features");
    const dialog = await openSwitch("Switch on purchase orders");
    expect(within(dialog).getByText(/are not sent to ERPNext, and change no stock/)).toBeTruthy();
    expect(api.setPurchaseOrdersSetting).not.toHaveBeenCalled();
    send(dialog, "Switch on purchase orders");
    expect(await screen.findByText("Purchase orders are on.")).toBeTruthy();
    expect(api.setPurchaseOrdersSetting).toHaveBeenCalledWith(true);
  });

  test("switching off while orders are open is refused and explained in words", async () => {
    role = "tenant_admin";
    api.getPurchaseOrdersSetting.mockResolvedValue(ok({ ...ORDERS_OFF, enabled: true }));
    api.setPurchaseOrdersSetting.mockResolvedValue(answer(409, "purchase_orders_open"));
    mount("/next/org/features");
    const dialog = await openSwitch("Switch off purchase orders");
    send(dialog, "Switch off purchase orders");
    expect(
      await within(dialog).findByText(/Receive, close or cancel them first, in every store\./),
    ).toBeTruthy();
    expect(screen.queryByText(/server words/)).toBeNull();
  });

  test("a store-limited admin sees on or off only, with no switch and no error", async () => {
    role = "tenant_admin";
    limited = true;
    mount("/next/org/features");
    const region = await panel();
    expect(await within(region).findByText("Off")).toBeTruthy();
    expect(
      within(region).getByText(/Only an owner or organization admin with access/),
    ).toBeTruthy();
    expect(within(region).queryByRole("button")).toBeNull();
    expect(within(region).getByText(NOT_SENT)).toBeTruthy();
    // The server sends no last change to someone who cannot change it: nothing is claimed.
    expect(within(region).queryByText("Last change")).toBeNull();
  });

  test("a 404 on the change says it is not available to change", async () => {
    api.setPurchaseOrdersSetting.mockResolvedValue(answer(404, "not_found"));
    mount("/next/org/features");
    const dialog = await openSwitch("Switch on purchase orders");
    send(dialog, "Switch on purchase orders");
    expect(await within(dialog).findByText(/not available for you to change/)).toBeTruthy();
  });

  test("Arabic", async () => {
    setLocale("ar");
    mount("/next/org/features");
    expect(await screen.findByRole("button", { name: "تشغيل أوامر الشراء" })).toBeTruthy();
    expect(
      screen.getByText("تُحفظ أوامر الشراء في Retail Tower ولا تُرسل إلى ERPNext."),
    ).toBeTruthy();
  });
});
