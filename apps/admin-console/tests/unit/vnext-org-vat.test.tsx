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

/**
 * RT-1795 (O4) Organization > Tax: the owner changes the VAT registration (`?panel=vat-change`): the
 * accountant warning, a reason (1 to 200) and the required confirmation, Cancel as the safe default
 * focus, then the classic keyed publish. The body names the read's revision; a 409 or 422 re-reads
 * and shows the server's value; the owner-only 403 shows the owner message; the key is kept for a 425,
 * a 429 and no answer, also when the sheet is closed and opened again.
 */
const S1 = "0190f000-0000-7000-8000-0000000007a1";
const ACTOR = "0190f000-0000-7000-8000-0000000007b1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

let role = "owner";
let storeId: string | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: false },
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
  consolePublishTenantVatSetting: vi.fn(),
  setTrackedSellingSetting: vi.fn(),
  setShipmentTransfersSetting: vi.fn(),
  setCountSessionsSetting: vi.fn(),
  setCountSelfApprovalSetting: vi.fn(),
}));
vi.mock("@/lib/cash-variance-policy-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/cash-variance-policy-queries")>()),
  consoleGetTenantCashVariancePolicy: api.consoleGetTenantCashVariancePolicy,
  consoleListTenantCashVariancePolicyRevisions: api.consoleListTenantCashVariancePolicyRevisions,
}));
vi.mock("@/lib/vat-setting-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/vat-setting-queries")>()),
  consoleGetTenantVatSetting: api.consoleGetTenantVatSetting,
  consolePublishTenantVatSetting: api.consolePublishTenantVatSetting,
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
const OFF = {
  ...VAT,
  vatRegistered: false,
  latestRevisionId: "v2",
  apply: { status: "pending", appliedAt: null, failureCode: null },
};

beforeEach(() => {
  setLocale("en");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  allowed = ["/settings", "/audit", "/stores"];
  limited = false;
  storeId = null;
  for (const fn of Object.values(api)) fn.mockReset();
  api.consoleGetTenantVatSetting.mockResolvedValue(ok(VAT));
});
afterEach(() => cleanup());

const answer = (status: number, code?: string, data?: unknown) => ({
  status,
  data,
  error: code ? { error: { code, message: "server words", request_id: REQUEST_ID } } : undefined,
});
const keyOf = (i: number) => api.consolePublishTenantVatSetting.mock.calls[i]?.[2];
const OPEN = "Cancel the registration…";
const SEND = "Confirm cancelling the registration";

async function openSheet() {
  fireEvent.click(await screen.findByRole("button", { name: OPEN }));
  return screen.findByRole("dialog");
}

function fill(dialog: HTMLElement, reason = "Below the threshold now") {
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: reason } });
  const box = within(dialog).getByRole("checkbox");
  if (!(box as HTMLInputElement).checked) fireEvent.click(box);
}

function send(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole("button", { name: SEND }));
}

describe("Organization VAT registration change (O4)", () => {
  test("the owner: warning, Cancel focused, checks before sending, then the classic body once", async () => {
    api.consolePublishTenantVatSetting.mockResolvedValue(answer(201, undefined, OFF));
    const { router } = mount("/next/org/tax");
    const dialog = await openSheet();
    expect(router.state.location.search).toBe("?panel=vat-change");
    expect(within(dialog).getByText("Review this change with your accountant first")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" })),
    );
    send(dialog);
    expect(await within(dialog).findByText("Write a reason for the change.")).toBeTruthy();
    expect(within(dialog).getByText(/Confirm that the accountant reviewed/)).toBeTruthy();
    expect(api.consolePublishTenantVatSetting).not.toHaveBeenCalled();
    fill(dialog, "  Below the threshold now ");
    send(dialog);
    send(dialog);
    expect(await screen.findByText(/VAT registration is cancelled/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.consolePublishTenantVatSetting).toHaveBeenCalledTimes(1);
    expect(api.consolePublishTenantVatSetting).toHaveBeenCalledWith(
      "t1",
      {
        expectedRevisionId: "v1",
        vatRegistered: false,
        reason: "Below the threshold now",
        accountantConfirmed: true,
      },
      expect.any(String),
    );
  });

  test("a tenant_admin is offered no change, and the link opens nothing", async () => {
    role = "tenant_admin";
    mount("/next/org/tax?panel=vat-change");
    expect(await screen.findByText("Registered with the tax authority")).toBeTruthy();
    expect(screen.queryByRole("button", { name: OPEN })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a 409 re-reads and shows the server's value; nothing more is sent once it matches", async () => {
    api.consolePublishTenantVatSetting.mockResolvedValue(
      answer(409, "vat_setting_changed_concurrently"),
    );
    mount("/next/org/tax");
    const dialog = await openSheet();
    api.consoleGetTenantVatSetting.mockResolvedValue(ok(OFF));
    fill(dialog);
    send(dialog);
    expect(await within(dialog).findByText(/Someone else changed this setting/)).toBeTruthy();
    expect(within(dialog).getByText("(vat_setting_changed_concurrently)")).toBeTruthy();
    expect(await within(dialog).findByText(/already in this state/)).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: SEND }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("after a 409 with the same value, the sheet shows it and a resend names the new revision", async () => {
    api.consolePublishTenantVatSetting
      .mockResolvedValueOnce(answer(409, "vat_setting_changed_concurrently"))
      .mockResolvedValueOnce(answer(201, undefined, OFF));
    mount("/next/org/tax");
    const dialog = await openSheet();
    expect(within(dialog).getByText("Registered")).toBeTruthy();
    api.consoleGetTenantVatSetting.mockResolvedValue(ok({ ...VAT, latestRevisionId: "v9" }));
    fill(dialog);
    send(dialog);
    expect(await within(dialog).findByText(/Someone else changed this setting/)).toBeTruthy();
    await waitFor(() => expect(api.consoleGetTenantVatSetting).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (within(dialog).getByRole("button", { name: SEND }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    send(dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const second = api.consolePublishTenantVatSetting.mock.calls[1]?.[1];
    expect(second.expectedRevisionId).toBe("v9");
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test("a 422 unchanged and the owner-only 403 show their catalog words", async () => {
    api.consolePublishTenantVatSetting
      .mockResolvedValueOnce(answer(422, "vat_setting_unchanged"))
      .mockResolvedValueOnce(answer(403, "owner_required"));
    mount("/next/org/tax");
    const dialog = await openSheet();
    fill(dialog);
    send(dialog);
    expect(await within(dialog).findByText(/already has this value/)).toBeTruthy();
    await waitFor(() => expect(api.consoleGetTenantVatSetting).toHaveBeenCalledTimes(2));
    send(dialog);
    expect(
      await within(dialog).findByText(/Only the tenant owner changes this setting/),
    ).toBeTruthy();
    expect(within(dialog).getByText(REQUEST_ID)).toBeTruthy();
  });

  test("a 425, a 429 and no answer keep the key; the next send replays it", async () => {
    api.consolePublishTenantVatSetting
      .mockResolvedValueOnce(answer(425))
      .mockResolvedValueOnce(answer(429, "rate_limited"))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(answer(201, undefined, OFF));
    mount("/next/org/tax");
    const dialog = await openSheet();
    fill(dialog);
    send(dialog);
    expect(await within(dialog).findByText(/still being processed/)).toBeTruthy();
    send(dialog);
    expect(await within(dialog).findByText(/Too many requests/)).toBeTruthy();
    send(dialog);
    expect(await within(dialog).findByText(/whether the setting changed is unknown/)).toBeTruthy();
    await waitFor(() =>
      expect(
        (within(dialog).getByRole("button", { name: SEND }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    send(dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.consolePublishTenantVatSetting).toHaveBeenCalledTimes(4);
    expect(new Set([0, 1, 2, 3].map(keyOf)).size).toBe(1);
  });

  test("the key outlives the sheet: closed after no answer, the same change resends it", async () => {
    api.consolePublishTenantVatSetting
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(answer(201, undefined, OFF));
    mount("/next/org/tax");
    let dialog = await openSheet();
    fill(dialog);
    send(dialog);
    expect(await within(dialog).findByText(/whether the setting changed is unknown/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    const discard = await screen.findByRole("alertdialog");
    fireEvent.click(within(discard).getByRole("button", { name: /Discard/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await openSheet();
    fill(dialog);
    send(dialog);
    await waitFor(() => expect(api.consolePublishTenantVatSetting).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
  });
});

describe("VAT per product on the Tax view (RTV-135)", () => {
  const WAITING = { total: 0, needCategory: 0, beforeBooksStart: 0, creditHeld: 0 };
  const lines = (undecided: number, otherRate: number, waitingSales = WAITING) =>
    ok({
      ...OFF,
      lineTreatment: { productsWithoutCategory: { undecided, otherRate }, waitingSales },
    });
  const TURN_ON = "Register the tenant…";

  test("without `lineTreatment` the view is as before, and turning on stays offered", async () => {
    api.consoleGetTenantVatSetting.mockResolvedValue(ok(OFF));
    mount("/next/org/tax");
    const opener = await screen.findByRole("button", { name: TURN_ON });
    expect(opener.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText("Product VAT categories")).toBeNull();
    expect(screen.queryByText("Sales waiting to post")).toBeNull();
  });

  test("open products are counted, linked to their list, and hold the switch", async () => {
    allowed = ["/settings", "/catalog/products"];
    api.consoleGetTenantVatSetting.mockResolvedValue(lines(3, 1));
    mount("/next/org/tax");
    const undecided = await screen.findByRole("link", { name: /3 products have no VAT category/ });
    expect(undecided.getAttribute("href")).toBe("/next/products?tax=unclassified");
    const other = screen.getByRole("link", { name: /1 product is at another rate/ });
    expect(other.getAttribute("href")).toBe("/next/products?tax=other");
    const opener = screen.getByRole("button", { name: TURN_ON });
    expect(opener.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(opener);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("waiting sales are told with their reasons and never hold the switch", async () => {
    api.consoleGetTenantVatSetting.mockResolvedValue(
      lines(0, 0, { total: 5, needCategory: 2, beforeBooksStart: 0, creditHeld: 1 }),
    );
    mount("/next/org/tax");
    expect(await screen.findByText(/5 sales are waiting/)).toBeTruthy();
    expect(screen.getByText(/2 have a product without a usable/)).toBeTruthy();
    expect(screen.getByText(/1 is a credit sale on hold/)).toBeTruthy();
    expect(screen.queryByText(/before the books start/)).toBeNull();
    expect(screen.getByText(/Every active product has a VAT category/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: TURN_ON }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  test("turning VAT off is never held by the products", async () => {
    const { data } = lines(3, 0);
    api.consoleGetTenantVatSetting.mockResolvedValue(ok({ ...(data as object), ...VAT }));
    mount("/next/org/tax");
    expect(await openSheet()).toBeTruthy();
  });

  test("a refusal for a product that opened meanwhile says so", async () => {
    api.consoleGetTenantVatSetting.mockResolvedValue(lines(0, 0));
    api.consolePublishTenantVatSetting.mockResolvedValue(
      answer(409, "vat_products_without_category"),
    );
    mount("/next/org/tax");
    fireEvent.click(await screen.findByRole("button", { name: TURN_ON }));
    const dialog = await screen.findByRole("dialog");
    fill(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm registration" }));
    expect(await within(dialog).findByText(/VAT can't be turned on yet/)).toBeTruthy();
  });
});
