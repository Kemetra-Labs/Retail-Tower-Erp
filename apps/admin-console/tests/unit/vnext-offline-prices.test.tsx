import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import NetworkPage from "@/next/pages/NetworkPage";
import OrgPage from "@/next/pages/OrgPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-20 B6: Organization > Offline prices and the store page's section: who reads and who changes,
 * what is sent (the whole value over the revision the sheet opened with, a fresh key each time), and
 * what stays after a refusal or a lost answer.
 */
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const R1 = "0190f000-0000-7000-8000-0000000000c1";
const R2 = "0190f000-0000-7000-8000-0000000000c2";
const ACTOR = "0190f000-0000-7000-8000-0000000007b1";

let role = "owner";
let access = "all";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: false },
      active_tenant: { id: "t1", name: "Nile Mart" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: access }],
    },
  }),
}));
let limited = false;
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: limited }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map([[ACTOR, "Salma"]]) }));

const api = vi.hoisted(() => ({
  getTenantOfflineSettings: vi.fn(),
  publishTenantOfflineSettings: vi.fn(),
  getStoreOfflineSettings: vi.fn(),
  publishStoreOfflineSettings: vi.fn(),
}));
vi.mock("@/lib/pricing-offline-settings-queries", () => api);

const STORE = {
  id: S1,
  code: "DT-01",
  name: "Downtown",
  timezone: "Africa/Cairo",
  is_active: true,
};
const listStores = vi.fn();
const readStore = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: () => listStores(),
  readStore: () => readStore(),
}));

const SYSTEM = {
  offlineMode: "allow_cached",
  maxStalenessSeconds: 86_400,
  warnAfterSeconds: 43_200,
  onlineWindowSeconds: 360,
  pollIntervalSeconds: 300,
};
const tenantData = (patch: object = {}, revision: string | null = R1) => ({
  tenantLevel: {
    policySource: "tenant",
    policyRevisionId: revision,
    value: { ...SYSTEM, ...patch },
  },
  latestChange: { reason: "slow line", createdByUserId: ACTOR, createdAt: "2026-12-20T10:00:00Z" },
  latestRevisionId: revision,
});
const storeData = (own: object | null, revision: string | null = null) => ({
  storeId: S1,
  effective: {
    policySource: own ? "store" : "tenant",
    policyRevisionId: own ? revision : R1,
    value: { ...SYSTEM, ...own },
  },
  tenantLevel: { policySource: "tenant", policyRevisionId: R1, value: SYSTEM },
  latestChange: own
    ? { kind: "set", reason: "r", createdByUserId: ACTOR, createdAt: "2026-12-20T10:00:00Z" }
    : null,
  latestRevisionId: revision,
});

const ok = (data: unknown, status = 200) => ({ status, data, error: undefined });
const refused = (status: number, code: string, details?: unknown) => ({
  status,
  data: undefined,
  error: { error: { code, message: "x", request_id: "req-7", details } },
});

function adapter(): VNextAdapter {
  return {
    userId: "me",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Nile Mart",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(["/settings", "/stores"]),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (x) => x,
    salesAsk: null,
  };
}

function mount(path: string, locale: "en" | "ar" = "en") {
  setLocale(locale);
  const router = createMemoryRouter(
    [
      {
        element: <Outlet />,
        children: [
          { path: "/next/org/:view?/:item?", element: <OrgPage /> },
          { path: "/next/network/:view?/:item?", element: <NetworkPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return { router, client };
}

const ORG = "/next/org/offline-prices";
const STORE_PAGE = `/next/network/stores/${S1}`;
const field = (name: RegExp) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = (name: RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const confirmDialog = () => screen.findByRole("alertdialog");

/** Open the sheet from its button, once the value is read. */
async function openSheet(button: string) {
  const opener = (await screen.findByRole("button", { name: button })) as HTMLButtonElement;
  await waitFor(() => expect(opener.disabled).toBe(false));
  fireEvent.click(opener);
  await screen.findByRole("dialog");
}

async function send() {
  click("Review the change");
  fireEvent.click(within(await confirmDialog()).getByRole("button", { name: "Save" }));
}

beforeEach(() => {
  role = "owner";
  access = "all";
  limited = false;
  for (const fn of Object.values(api)) fn.mockReset();
  api.getTenantOfflineSettings.mockResolvedValue(ok(tenantData()));
  api.getStoreOfflineSettings.mockResolvedValue(ok(storeData(null)));
  listStores.mockResolvedValue(ok([STORE]));
  readStore.mockResolvedValue(ok(STORE));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  setLocale("en");
});

describe("Organization > Offline prices", () => {
  test("shows the value, its source and last change, and that it has no effect yet", async () => {
    mount(ORG);
    expect(await screen.findByText("Organization setting")).toBeTruthy();
    expect(screen.getByText("Keep selling, and mark the price as old")).toBeTruthy();
    expect(screen.getByText("Salma")).toBeTruthy();
    expect(screen.getByText(/take effect only once/)).toBeTruthy();
  });

  test("a failed or malformed read never draws the values", async () => {
    api.getTenantOfflineSettings.mockResolvedValue(ok({}));
    mount(ORG);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't load Offline prices",
    );
    const change = screen.getByRole("button", {
      name: "Change offline prices",
    }) as HTMLButtonElement;
    expect(change.disabled).toBe(true);
  });

  test("sends the whole value over the revision read, with a new key each time", async () => {
    api.publishTenantOfflineSettings
      .mockResolvedValueOnce(refused(429, "rate_limited"))
      .mockResolvedValue(ok(tenantData({ maxStalenessSeconds: 172_800 }, R2), 201));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/count as old/, "48");
    type(/Reason/, "  weekend trading  ");
    await send();
    expect((await screen.findByText(/Too many requests/)).textContent).toContain(
      "Nothing was saved",
    );
    await send();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [first, second] = api.publishTenantOfflineSettings.mock.calls;
    expect(second?.[1]).toEqual({
      expectedRevisionId: R1,
      value: { ...SYSTEM, maxStalenessSeconds: 172_800 },
      reason: "weekend trading",
    });
    expect(first?.[2]).not.toBe(second?.[2]);
    expect(await screen.findByText("48")).toBeTruthy();
  });

  test("a form that breaks a bound sends nothing", async () => {
    mount(ORG);
    await openSheet("Change offline prices");
    type(/count as old/, "1");
    click("Review the change");
    expect(await screen.findByText("The warning can't come after prices are old.")).toBeTruthy();
    expect(screen.getByText("Enter a reason.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.publishTenantOfflineSettings).not.toHaveBeenCalled();
  });

  test("after someone else's change, typed fields stay and the others take the new value", async () => {
    api.getTenantOfflineSettings
      .mockResolvedValueOnce(ok(tenantData()))
      .mockResolvedValue(ok(tenantData({ offlineMode: "deny_if_stale" }, R2)));
    api.publishTenantOfflineSettings.mockResolvedValueOnce(
      refused(409, "pricing_offline_settings_changed_concurrently"),
    );
    api.publishTenantOfflineSettings.mockResolvedValue(ok(tenantData({}, R2), 201));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/count as old/, "48");
    type(/Reason/, "weekend");
    await send();
    expect((await screen.findByText(/Someone else changed/)).textContent).toContain("req-7");
    expect(field(/count as old/).value).toBe("48");
    const stop = screen.getByRole("radio", { name: "Stop adding items" }) as HTMLInputElement;
    expect(stop.checked).toBe(true);
    await send();
    await waitFor(() => expect(api.publishTenantOfflineSettings).toHaveBeenCalledTimes(2));
    expect(api.publishTenantOfflineSettings.mock.calls[1]?.[1]).toMatchObject({
      expectedRevisionId: R2,
      value: { offlineMode: "deny_if_stale", maxStalenessSeconds: 172_800 },
    });
  });

  test.each([
    ["nothing changed", R1, /is not saved so far/],
    ["the setting moved", R2, /has changed since/],
  ])("a lost answer reads again and says %s", async (_, after, words) => {
    api.getTenantOfflineSettings
      .mockResolvedValueOnce(ok(tenantData()))
      .mockResolvedValue(ok(tenantData({}, after)));
    api.publishTenantOfflineSettings.mockRejectedValue(new TypeError("offline"));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "weekend");
    await send();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(api.publishTenantOfflineSettings).toHaveBeenCalledTimes(1);
  });

  test("when the value can't be read again, Send waits for it", async () => {
    api.getTenantOfflineSettings
      .mockResolvedValueOnce(ok(tenantData()))
      .mockResolvedValueOnce(refused(500, "internal_error"))
      .mockResolvedValue(ok(tenantData({}, R2)));
    api.publishTenantOfflineSettings.mockResolvedValue(refused(500, "internal_error"));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "weekend");
    await send();
    expect(await screen.findByText("We got no answer.")).toBeTruthy();
    const review = screen.getByRole("button", { name: "Review the change" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    click("Read again");
    await waitFor(() => expect(review.disabled).toBe(false));
    expect(screen.getByText(/has changed since/)).toBeTruthy();
  });

  test("a newer value read behind the open sheet is never published over unseen", async () => {
    api.getTenantOfflineSettings
      .mockResolvedValueOnce(ok(tenantData()))
      .mockResolvedValue(ok(tenantData({ offlineMode: "deny_if_stale" }, R2)));
    api.publishTenantOfflineSettings.mockResolvedValue(ok(tenantData({}, R2), 201));
    const { router, client } = mount(ORG);
    await openSheet("Change offline prices");
    type(/count as old/, "48");
    type(/Reason/, "weekend");
    await act(() => client.invalidateQueries({ queryKey: ["pricing-offline"] }));
    // Back closes the panel; it comes back with the question, what was typed and what it was over.
    await act(() => router.navigate(-1));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(field(/count as old/).value).toBe("48");
    await send();
    await waitFor(() => expect(api.publishTenantOfflineSettings).toHaveBeenCalled());
    expect(api.publishTenantOfflineSettings.mock.calls[0]?.[1]).toMatchObject({
      expectedRevisionId: R1,
      value: { offlineMode: "allow_cached" },
    });
  });

  test("offline: the save says there was no answer and lets go of the dialog", async () => {
    api.publishTenantOfflineSettings.mockImplementation(async () => {
      onlineManager.setOnline(false);
      throw new TypeError("offline");
    });
    api.getTenantOfflineSettings
      .mockResolvedValueOnce(ok(tenantData()))
      .mockRejectedValue(new TypeError("offline"));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "weekend");
    await send();
    expect(await screen.findByText("We got no answer.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a try read as not saved that landed late is not blamed on someone else", async () => {
    api.publishTenantOfflineSettings
      .mockRejectedValueOnce(new TypeError("slow"))
      .mockResolvedValue(refused(409, "pricing_offline_settings_changed_concurrently"));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "weekend");
    await send();
    expect(await screen.findByText(/is not saved so far/)).toBeTruthy();
    await send();
    expect(await screen.findByText(/your earlier try/)).toBeTruthy();
    expect(screen.queryByText(/Someone else changed/)).toBeNull();
  });

  test("once the revision moved, a later conflict is someone else's again", async () => {
    api.getTenantOfflineSettings
      .mockResolvedValueOnce(ok(tenantData()))
      .mockResolvedValue(ok(tenantData({}, R2)));
    api.publishTenantOfflineSettings
      .mockRejectedValueOnce(new TypeError("slow"))
      .mockResolvedValue(refused(409, "pricing_offline_settings_changed_concurrently"));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "weekend");
    await send();
    expect(await screen.findByText(/has changed since/)).toBeTruthy();
    await send();
    expect(await screen.findByText(/Someone else changed/)).toBeTruthy();
  });

  test("a page that could not load offline reads again on reconnect", async () => {
    api.getTenantOfflineSettings.mockRejectedValueOnce(new TypeError("offline"));
    onlineManager.setOnline(false);
    mount(ORG);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load");
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText("Organization setting")).toBeTruthy();
  });

  test("one request for a double confirm, and none inside a rate-limit window", async () => {
    api.publishTenantOfflineSettings.mockReturnValue(new Promise(() => {}));
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "weekend");
    click("Review the change");
    const save = within(await confirmDialog()).getByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(api.publishTenantOfflineSettings).toHaveBeenCalledTimes(1);
    cleanup();
    limited = true;
    mount(ORG);
    await openSheet("Change offline prices");
    const review = screen.getByRole("button", { name: "Review the change" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
  });

  test("names the stores with a looser setting", async () => {
    api.publishTenantOfflineSettings.mockResolvedValue(
      refused(422, "store_overrides_looser_than_tenant", { storeIds: [S1, R2] }),
    );
    mount(ORG);
    await openSheet("Change offline prices");
    type(/Reason/, "stricter");
    await send();
    expect(await screen.findByText(/looser setting of their own/)).toBeTruthy();
    expect(await screen.findByText("Downtown")).toBeTruthy();
    expect(screen.getByText(R2)).toBeTruthy();
  });
});

describe("a store's offline prices", () => {
  test("the owner sets the store's own value against the store's revision", async () => {
    api.publishStoreOfflineSettings.mockResolvedValue(
      ok(storeData({ offlineMode: "online_only" }, R2), 201),
    );
    mount(STORE_PAGE);
    await openSheet("Set for this store");
    fireEvent.click(screen.getByRole("radio", { name: "Add items only when connected" }));
    type(/Reason/, "new till");
    await send();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.publishStoreOfflineSettings.mock.calls[0]?.[1]).toEqual({
      expectedRevisionId: null,
      kind: "set",
      value: { ...SYSTEM, offlineMode: "online_only" },
      reason: "new till",
    });
    expect(await screen.findByText("This store's own setting")).toBeTruthy();
    expect(screen.getByText(/Organization's value: Keep selling/)).toBeTruthy();
  });

  test("the owner goes back to the organization's setting with a reason and no value", async () => {
    api.getStoreOfflineSettings.mockResolvedValue(
      ok(storeData({ offlineMode: "online_only" }, R2)),
    );
    api.publishStoreOfflineSettings.mockResolvedValue(ok(storeData(null, R1), 201));
    mount(STORE_PAGE);
    await openSheet("Use the organization's setting");
    expect(screen.queryByRole("radio")).toBeNull();
    type(/Reason/, "back to normal");
    await send();
    // The organization's value is followed again, with nothing of the store's own to remove.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.publishStoreOfflineSettings.mock.calls[0]?.[1]).toEqual({
      expectedRevisionId: R2,
      kind: "clear",
      reason: "back to normal",
    });
  });

  test("a clear that landed without an answer says there is nothing left to send", async () => {
    api.getStoreOfflineSettings
      .mockResolvedValueOnce(ok(storeData({ offlineMode: "online_only" }, R2)))
      .mockResolvedValue(ok(storeData(null, R1)));
    api.publishStoreOfflineSettings.mockRejectedValue(new TypeError("slow"));
    mount(STORE_PAGE);
    await openSheet("Use the organization's setting");
    type(/Reason/, "back to normal");
    await send();
    expect(await screen.findByText(/has changed since/)).toBeTruthy();
    expect(screen.getByText("This store already follows the organization.")).toBeTruthy();
  });

  test("a linked clear with nothing to remove can't be sent", async () => {
    mount(`${STORE_PAGE}?panel=store-offline-clear`);
    expect(await screen.findByText("This store already follows the organization.")).toBeTruthy();
    const review = screen.getByRole("button", { name: "Review the change" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
  });

  test.each(["tenant_admin", "store_manager"])("%s reads and can't change", async (as) => {
    role = as;
    mount(`${STORE_PAGE}?panel=store-offline-set`);
    expect(await screen.findByText("Only the owner can change a store's setting.")).toBeTruthy();
    expect(await screen.findByText("Organization setting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Set for this store" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("another role sends no request and sees no section", async () => {
    role = "store_staff";
    mount(STORE_PAGE);
    expect(await screen.findByRole("heading", { level: 1, name: "Downtown" })).toBeTruthy();
    expect(screen.queryByText(/Offline prices/)).toBeNull();
    expect(api.getStoreOfflineSettings).not.toHaveBeenCalled();
  });

  test("Arabic: the section and the sheet", async () => {
    mount(STORE_PAGE, "ar");
    await openSheet("اضبط لهذا المتجر");
    expect(screen.getByRole("radio", { name: "أوقف إضافة الأصناف" })).toBeTruthy();
    expect(screen.getAllByText(/تسري هذه الإعدادات فقط/).length).toBeGreaterThan(0);
  });
});

describe("RTV-120: a store-limited tenant_admin", () => {
  test("reads the organization's value and why, with no change button", async () => {
    role = "tenant_admin";
    access = "specific";
    mount(ORG);
    expect(await screen.findByText("Organization setting")).toBeTruthy();
    expect(screen.getByText(/needs access to every store/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change offline prices" })).toBeNull();
  });
});
