import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { devicesOf, viewOf } from "@/next/network/logic";
import NetworkPage from "@/next/pages/NetworkPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1794 (N2) the VNext Devices, Device page and Pairing codes views, read only. Every read is the
 * classic one (`consoleListDevices`, `consoleGetDevice`, the device-health reads,
 * `consoleListPairingCodes`), through the hooks moved to `src/lib`.
 */

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const D1 = "0190f000-0000-7000-8000-0000000000d1";
const D2 = "0190f000-0000-7000-8000-0000000000d2";
const D3 = "0190f000-0000-7000-8000-0000000000d3";
const U1 = "0190f000-0000-7000-8000-0000000000e1";

let role = "owner";
let tenant = "t1";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: tenant, name: "Nile Mart" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: tenant, role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
}));
const listDevices = vi.fn();
const getDevice = vi.fn();
const listCodes = vi.fn();
vi.mock("@/lib/device-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-queries")>()),
  consoleListDevices: (...a: unknown[]) => listDevices(...a),
  consoleGetDevice: (...a: unknown[]) => getDevice(...a),
  consoleListPairingCodes: (...a: unknown[]) => listCodes(...a),
}));
const listHealth = vi.fn();
const getHealth = vi.fn();
vi.mock("@/lib/device-health-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-health-queries")>()),
  consoleListDeviceHealth: (...a: unknown[]) => listHealth(...a),
  consoleGetDeviceHealth: (...a: unknown[]) => getHealth(...a),
}));
const peopleNames = vi.fn();
vi.mock("@/lib/people-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/people-queries")>()),
  consoleListPeopleNames: (...a: unknown[]) => peopleNames(...a),
}));

const ok = (data: unknown) => ({ status: 200, data, error: undefined });
const fail = (status: number) => ({
  status,
  data: undefined,
  error: { error: { code: "x", message: "x", request_id: "req-9" } },
});
const device = (id: string, label: string | null, storeId: string, extra: object = {}) => ({
  deviceId: id,
  storeId,
  label,
  trustState: "active",
  createdAt: "2026-11-01T08:00:00Z",
  expiresAt: "2099-01-01T00:00:00Z",
  lastSeenAt: null,
  lastSeenSource: null,
  revokedAt: null,
  revokedByUserId: null,
  revokeReason: null,
  retiredAt: null,
  custodyExceptionShiftId: null,
  ...extra,
});
const detail = (id: string, extra: object = {}) => ({
  ...device(id, "Till 1", S1),
  replacesDeviceId: null,
  replacedByDeviceId: null,
  revokeNote: null,
  retiredByUserId: null,
  retireReason: null,
  ...extra,
});

function adapter(paths: string[]): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Nile Mart",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(paths),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: vi.fn(),
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>;
}

function mount(path: string, paths = ["/stores", "/operators", "/devices"]) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [{ path: "/next/network/:view?/:item?", element: <NetworkPage /> }],
      },
    ],
    { initialEntries: [path] },
  );
  setLocale("en");
  const qc = createQueryClient();
  const shell = { adapter: adapter(paths), workspaces: [], pickScope: async () => true };
  const tree = () => (
    <QueryClientProvider client={qc}>
      <ShellProvider value={{ ...shell }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  /** Re-render after a context change (the mocked active context is read on render). */
  const rerender = () => view.rerender(tree());
  return Object.assign(router, { rerender });
}

const where = () => screen.getByTestId("where").textContent ?? "";

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  tenant = "t1";
  listStores.mockReset();
  listStores.mockResolvedValue(
    ok([
      { id: S1, code: "DT-01", name: "Downtown", timezone: "Africa/Cairo", is_active: true },
      { id: S2, code: "MA-02", name: "فرع المعادي", timezone: "Asia/Riyadh", is_active: true },
    ]),
  );
  listDevices.mockReset();
  listDevices.mockResolvedValue(
    ok({
      items: [
        device(D1, "Till 1", S1, {
          custodyExceptionShiftId: "0190f000-0000-7000-8000-0000000000c1",
        }),
        device(D2, null, S2, { trustState: "revoked", revokedAt: "2026-12-01T00:00:00Z" }),
      ],
      nextCursor: null,
    }),
  );
  getDevice.mockReset();
  getDevice.mockImplementation(async (id: string) => (id === D1 ? ok(detail(D1)) : fail(404)));
  listCodes.mockReset();
  listCodes.mockResolvedValue(ok({ items: [], nextCursor: null }));
  listHealth.mockReset();
  listHealth.mockResolvedValue(ok({ items: [], nextCursor: null }));
  getHealth.mockReset();
  getHealth.mockResolvedValue(fail(404));
  peopleNames.mockReset();
  peopleNames.mockResolvedValue(ok({ items: [{ user_id: U1, display_name: "Mona Fathy" }] }));
});
afterEach(() => {
  cleanup();
});

describe("logic", () => {
  test("Devices, a device id under Devices, and Pairing codes are views", () => {
    expect(viewOf("devices", undefined)).toBe("devices");
    expect(viewOf("devices", D1)).toBe("device");
    expect(viewOf("pairing", undefined)).toBe("pairing");
    expect(devicesOf(S1)).toBe(`/next/network/devices?store=${S1}`);
  });
});

describe("Devices view", () => {
  test("lists the server's rows in its order, store names from the roster, never 'healthy'", async () => {
    mount("/next/network/devices");
    const table = await screen.findByRole("table", { name: /Point-of-sale devices/ });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.querySelector("td")?.textContent)).toEqual(["Till 1", "No label"]);
    expect(within(rows[0]).getByText("Downtown")).toBeTruthy();
    expect(within(rows[1]).getByText("فرع المعادي")).toBeTruthy();
    expect(within(rows[0]).getByText("Custody exception", { exact: false })).toBeTruthy();
    expect(table.textContent?.toLowerCase()).not.toContain("healthy");
    expect(within(rows[0]).getByRole("link").getAttribute("href")).toBe(
      `/next/network/devices/${D1}`,
    );
    // The owner sees system detail, so the unsent-sales column is read.
    expect(listHealth).toHaveBeenCalled();
    const tab = document.querySelector('a[href="/next/network/devices"]');
    expect(tab?.getAttribute("aria-current")).toBe("page");
  });

  test("the store filter is the classic ?store= and goes to the server", async () => {
    mount(`/next/network/devices?store=${S2}&state=revoked`);
    await screen.findByRole("table", { name: /Point-of-sale devices/ });
    expect(listDevices).toHaveBeenCalledWith(
      expect.objectContaining({ store_id: S2, trust_state: "revoked", page_size: 50 }),
    );
    fireEvent.change(screen.getByLabelText("Store"), { target: { value: S1 } });
    await waitFor(() => expect(where()).toBe(`/next/network/devices?store=${S1}&state=revoked`));
  });

  test("a 404 with a store filter is 'not available to you', never empty", async () => {
    listDevices.mockResolvedValue(fail(404));
    mount(`/next/network/devices?store=${S2}`);
    await screen.findByText("This store's devices are not available to you.");
    expect(screen.queryByText("No devices are paired.")).toBeNull();
  });

  test("a second page never repeats a device, and a failed page keeps the rows with a retry", async () => {
    listDevices
      .mockResolvedValueOnce(ok({ items: [device(D1, "Till 1", S1)], nextCursor: "c2" }))
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(
        ok({ items: [device(D1, "Till 1", S1), device(D3, "Till 3", S1)], nextCursor: null }),
      );
    mount("/next/network/devices");
    const table = await screen.findByRole("table", { name: /Point-of-sale devices/ });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("req-9");
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(3));
    expect(listDevices).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "c2" }));
  });

  test("a store manager reads devices without the unsent-sales read; no Team tab", async () => {
    role = "store_manager";
    mount("/next/network/devices");
    await screen.findByRole("table", { name: /Point-of-sale devices/ });
    expect(listHealth).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Team" })).toBeNull();
    expect(screen.getByRole("link", { name: "Pairing codes" })).toBeTruthy();
  });

  test("an unknown sale queue is never 0; last seen tells not recorded from an unknown source", async () => {
    listDevices.mockResolvedValue(
      ok({
        items: [
          device(D1, "Till 1", S1, {
            lastSeenAt: "2026-12-10T09:00:00Z",
            lastSeenSource: "something-new",
          }),
          device(D3, "Till 3", S1),
        ],
        nextCursor: null,
      }),
    );
    listHealth.mockResolvedValue(
      ok({
        items: [
          { deviceId: D1, heartbeatAt: null, saleQueue: null },
          { deviceId: D3, heartbeatAt: null, saleQueue: null },
        ],
        nextCursor: null,
      }),
    );
    mount("/next/network/devices");
    const table = await screen.findByRole("table", { name: /Point-of-sale devices/ });
    await waitFor(() => expect(within(table).getAllByText("Unknown")).toHaveLength(2));
    expect(within(table).queryByText("Pending: 0")).toBeNull();
    expect(table.textContent).not.toMatch(/Pending: 0/);
    fireEvent.click(screen.getByRole("button", { name: "Show expiry and last seen" }));
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Unknown source")).toBeTruthy();
    expect(within(rows[1]).getByText("Not recorded")).toBeTruthy();
  });

  test("a failed unsent-sales read is said, with the request id and a retry; rows stay", async () => {
    listHealth.mockResolvedValue(fail(503));
    mount("/next/network/devices");
    const table = await screen.findByRole("table", { name: /Point-of-sale devices/ });
    await screen.findByText(/Could not load the unsent sale counts/, {}, { timeout: 5000 });
    expect(document.body.textContent).toContain("req-9");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getAllByText("Unavailable").length).toBeGreaterThan(0);
  });

  test("Back from a device keeps the list's filters", async () => {
    mount(`/next/network/devices?store=${S1}&state=active`);
    const table = await screen.findByRole("table", { name: /Point-of-sale devices/ });
    fireEvent.click(within(table).getAllByRole("link")[0]);
    await waitFor(() => expect(where()).toBe(`/next/network/devices/${D1}`));
    const back = await screen.findByRole("link", { name: "Back to devices" });
    expect(back.getAttribute("href")).toBe(`/next/network/devices?store=${S1}&state=active`);
  });

  test("store staff get no device tabs and no device read", async () => {
    role = "store_staff";
    mount("/next/network/devices", ["/stores"]);
    await screen.findByText(/Only an owner, an organization admin or a store manager/);
    expect(document.querySelector('a[href="/next/network/devices"]')).toBeNull();
    expect(listDevices).not.toHaveBeenCalled();
  });
});

describe("Device page", () => {
  test("overview in the store's zone; history names the person who revoked it", async () => {
    getDevice.mockResolvedValue(
      ok(
        detail(D1, {
          trustState: "revoked",
          revokedAt: "2026-12-02T10:00:00Z",
          revokedByUserId: U1,
          revokeReason: "lost",
        }),
      ),
    );
    mount(`/next/network/devices/${D1}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Till 1" })).toBeTruthy();
    // The zone is an isolated LTR run inside the sentence, so the sentence spans two nodes.
    expect(document.querySelector("main, body")?.textContent).toContain(
      "Times are in Africa/Cairo.",
    );
    expect(screen.getByText("Downtown")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "History" }));
    await screen.findByText("Mona Fathy");
    expect(where()).toBe(`/next/network/devices/${D1}?tab=history`);
  });

  test("a store manager's device page reads no health and shows no device id", async () => {
    role = "store_manager";
    mount(`/next/network/devices/${D1}`);
    await screen.findByRole("heading", { level: 1, name: "Till 1" });
    expect(getHealth).not.toHaveBeenCalled();
    expect(screen.queryByText("Device ID")).toBeNull();
    // The test's own location probe prints the URL; read the page without it.
    const page = document.body.cloneNode(true) as HTMLElement;
    page.querySelector('[data-testid="where"]')?.remove();
    expect(page.textContent).not.toContain(D1);
  });

  test("the owner's device page shows the device id and reads its unsent sales", async () => {
    mount(`/next/network/devices/${D1}`);
    await screen.findByRole("heading", { level: 1, name: "Till 1" });
    expect(screen.getByText("Device ID")).toBeTruthy();
    await waitFor(() => expect(getHealth).toHaveBeenCalledWith(D1));
  });

  test("a change of organization leaves a device page for the Devices list, without its store", async () => {
    const router = mount(`/next/network/devices/${D1}`);
    await screen.findByRole("heading", { level: 1, name: "Till 1" });
    tenant = "t2";
    router.rerender();
    await waitFor(() => expect(where()).toBe("/next/network/devices"));
  });

  test("a change of organization drops the list's store filter", async () => {
    const router = mount(`/next/network/devices?store=${S1}&state=revoked`);
    await screen.findByRole("table", { name: /Point-of-sale devices/ });
    tenant = "t2";
    router.rerender();
    await waitFor(() => expect(where()).toBe("/next/network/devices?state=revoked"));
  });

  test("an empty label is no label; an open custody exception is an alert", async () => {
    getDevice.mockResolvedValue(
      ok(
        detail(D1, { label: "", custodyExceptionShiftId: "0190f000-0000-7000-8000-0000000000c1" }),
      ),
    );
    mount(`/next/network/devices/${D1}`);
    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.textContent?.trim()).not.toBe("");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Open custody exception");
  });

  test("a store zone the formatter does not know is named UTC, as the times are", async () => {
    listStores.mockResolvedValue(
      ok([{ id: S1, code: "DT-01", name: "Downtown", timezone: "Mars/Olympus", is_active: true }]),
    );
    mount(`/next/network/devices/${D1}`);
    await screen.findByRole("heading", { level: 1, name: "Till 1" });
    expect(document.body.textContent).toContain("Times are in UTC.");
  });

  test("a 404 is the uniform not available", async () => {
    mount(`/next/network/devices/${D2}`);
    await screen.findByText("This device is not available.");
  });
});

describe("Pairing codes view", () => {
  test("lists the live codes with store names; no code value is ever shown", async () => {
    listCodes.mockResolvedValue(
      ok({
        items: [
          {
            pairingCodeId: "0190f000-0000-7000-8000-0000000000f1",
            kind: "replace",
            storeId: S1,
            terminalId: "0190f000-0000-7000-8000-0000000000f2",
            terminalLabel: "Till 4",
            status: "pending",
            replacesDeviceId: null,
            expiresAt: "2026-12-12T00:00:00Z",
            createdAt: "2026-12-11T00:00:00Z",
            // Never part of the read contract; if a server ever sent it, it must not render.
            code: "482913",
            codeHash: "c0ffee-hash",
          },
        ],
        nextCursor: null,
      }),
    );
    mount("/next/network/pairing");
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    expect(within(table).getByText("Till 4")).toBeTruthy();
    expect(within(table).getByText("Downtown")).toBeTruthy();
    expect(within(table).getByText("A device outside your access")).toBeTruthy();
    expect(document.body.textContent).not.toContain("482913");
    expect(document.body.textContent).not.toContain("c0ffee-hash");
    // RT-1798 (N5a): issue and cancel are here now, not a link to the current console.
    expect(screen.getByRole("button", { name: "Issue pairing code" })).toBeTruthy();
    expect(within(table).getByRole("button", { name: "Cancel code" })).toBeTruthy();
  });

  test("no pending code is the empty state, not an error", async () => {
    mount("/next/network/pairing");
    await screen.findByText("No pairing codes are pending.");
  });
});

describe("Store links", () => {
  test("the Store page's devices link opens the VNext Devices view for that store", async () => {
    mount(`/next/network/stores?sel=${S1}`);
    const insp = await screen.findByRole("complementary");
    expect(
      within(insp).getByRole("link", { name: "This store's devices" }).getAttribute("href"),
    ).toBe(`/next/network/devices?store=${S1}`);
  });
});
