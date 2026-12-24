import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { canSeeTeam, filterStores, storeFiltersOf, viewOf } from "@/next/network/logic";
import NetworkPage from "@/next/pages/NetworkPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1779 (N1) the VNext Stores & team workspace, read only: the Stores view (whole roster, band,
 * filters in the URL, inspector at ?sel=), the Store page (sections 01-05, classic links per role)
 * and the Team view (owner and organization admin only, grouped by role). Every read is the classic
 * one (`listStores`, `readStore`, `listMembers`); a 401 on a store read never signs out.
 */

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const S3 = "0190f000-0000-7000-8000-0000000000a3";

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
// RTV-20 B6: the store page's offline prices section has its own tests; here it reads "not available".
vi.mock("@/lib/pricing-offline-settings-queries", () => ({
  getStoreOfflineSettings: async () => ({ status: 404, data: undefined, error: undefined }),
}));

const listStores = vi.fn();
const readStore = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
  readStore: (...a: unknown[]) => readStore(...a),
}));
const listMembers = vi.fn();
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  listMembers: (...a: unknown[]) => listMembers(...a),
}));

const ok = (data: unknown) => ({ status: 200, data, error: undefined });
const fail = (status: number) => ({
  status,
  data: undefined,
  error: { error: { code: "x", message: "x", request_id: "req-7" } },
});
const store = (id: string, name: string, code: string, extra: object = {}) => ({
  id,
  code,
  name,
  timezone: "Africa/Cairo",
  is_active: true,
  ...extra,
});
const ROSTER = [
  store(S1, "Downtown", "DT-01"),
  store(S2, "فرع المعادي", "MA-02", { timezone: "Asia/Riyadh" }),
  store(S3, "Airport", "AP-03", { is_active: false }),
];
const member = (id: string, name: string | null, roleCode: string, extra: object = {}) => ({
  membership_id: id,
  user: { id: `u-${id}`, email: `${id}@example.test`, display_name: name },
  role_code: roleCode,
  store_access_kind: "all",
  revoked_at: null,
  ...extra,
});

let signOut = vi.fn();
function adapter(paths: string[] = ["/stores", "/operators", "/devices"]): VNextAdapter {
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
    signOut,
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

function mount(
  path = "/next/network",
  locale: "en" | "ar" = "en",
  paths: string[] = ["/stores", "/operators", "/devices"],
) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [
          { path: "/next/network/:view?/:item?", element: <NetworkPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  setLocale(locale);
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
  signOut = vi.fn();
  listStores.mockReset();
  listStores.mockResolvedValue(ok(ROSTER));
  readStore.mockReset();
  readStore.mockImplementation(async (id: string) => {
    const s = ROSTER.find((r) => r.id === id);
    return s ? ok(s) : fail(404);
  });
  listMembers.mockReset();
  listMembers.mockResolvedValue(
    ok([
      member("m1", "Salma", "owner"),
      member("m2", "Karim", "store_manager", {
        store_access_kind: "specific",
        accessible_store_ids: [S1, "0190f000-0000-7000-8000-0000000000ff"],
      }),
      member("m3", null, "mystery_role"),
      member("m4", "Old", "store_staff", { revoked_at: "2026-12-01T00:00:00Z" }),
    ]),
  );
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("logic", () => {
  test("the default view is Stores; a store id under Stores is its page", () => {
    expect(viewOf(undefined, undefined)).toBe("stores");
    expect(viewOf("stores", S1)).toBe("store");
    expect(viewOf("team", undefined)).toBe("team");
    expect(viewOf("nonsense", undefined)).toBe("stores");
  });
  test("Team is offered to the owner and the organization admin only (D10)", () => {
    expect(canSeeTeam("owner")).toBe(true);
    expect(canSeeTeam("tenant_admin")).toBe(true);
    for (const r of ["store_manager", "store_staff", "cashier", null]) {
      expect(canSeeTeam(r)).toBe(false);
    }
  });
  test("the search matches name or code; the state filter reads a missing flag as active", () => {
    const rows = [...ROSTER, { id: "x", code: "NF", name: "No flag" }];
    const f = (q: string) => filterStores(rows, storeFiltersOf(new URLSearchParams(q)));
    expect(f("q=dt-0").map((s) => s.id)).toEqual([S1]);
    expect(f("q=المعادي").map((s) => s.id)).toEqual([S2]);
    expect(f("state=suspended").map((s) => s.id)).toEqual([S3]);
    expect(f("state=active").map((s) => s.id)).toEqual([S1, S2, "x"]);
    expect(f("state=bogus")).toHaveLength(4);
  });
});

describe("Stores view", () => {
  test("lists the whole roster with the band counts after the read; names stay as authored", async () => {
    mount();
    const table = await screen.findByRole("table", { name: "Stores" });
    expect(within(table).getByText("فرع المعادي")).toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    const band = screen.getByLabelText("Store list summary");
    expect(band.textContent).toContain("3 stores");
    expect(band.textContent).toContain("2 active");
    expect(band.textContent).toContain("1 suspended");
    expect(listStores).toHaveBeenCalledTimes(1);
  });

  test("a failed read is never 'no stores': request id and a retry, and no band", async () => {
    listStores.mockResolvedValueOnce(fail(503));
    mount();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("req-7");
    expect(screen.queryByText("No stores yet.")).toBeNull();
    expect(screen.queryByLabelText("Store list summary")).toBeNull();
    fireEvent.click(within(alert).getByRole("button"));
    await screen.findByRole("table", { name: "Stores" });
  });

  test("a 401 on the store read asks for a scope and never signs out", async () => {
    listStores.mockResolvedValueOnce(fail(401));
    mount();
    await screen.findByText("Choose an organization");
    expect(signOut).not.toHaveBeenCalled();
  });

  test("an empty roster is the empty state, not an error", async () => {
    listStores.mockResolvedValueOnce(ok([]));
    mount();
    await screen.findByText("No stores yet.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("the search and status live in the URL; a row opens the inspector at ?sel= with no read", async () => {
    mount("/next/network/stores?state=suspended");
    const table = await screen.findByRole("table", { name: "Stores" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    fireEvent.click(within(table).getByRole("link", { name: "Airport" }));
    await waitFor(() => expect(where()).toBe(`/next/network/stores?state=suspended&sel=${S3}`));
    const insp = screen.getByRole("complementary");
    expect(within(insp).getByText("AP-03")).toBeTruthy();
    expect(within(insp).getByRole("link", { name: "Open store page" }).getAttribute("href")).toBe(
      `/next/network/stores/${S3}`,
    );
    expect(
      within(insp).getByRole("link", { name: "This store's devices" }).getAttribute("href"),
    ).toBe(`/next/network/devices?store=${S3}`);
    expect(readStore).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    await screen.findByText("No store matches");
  });

  test("the inspector offers no devices link without Devices access", async () => {
    mount(`/next/network/stores?sel=${S1}`, "en", ["/stores"]);
    const insp = await screen.findByRole("complementary");
    expect(within(insp).queryByRole("link", { name: "This store's devices" })).toBeNull();
  });

  test("a change of organization drops the selection", async () => {
    const router = mount(`/next/network/stores?state=all&sel=${S1}`);
    await screen.findByRole("complementary");
    tenant = "t2";
    router.rerender();
    await waitFor(() => expect(where()).toBe("/next/network/stores?state=all"));
  });

  test("a reader sees an empty roster without an add prompt", async () => {
    role = "store_staff";
    listStores.mockResolvedValueOnce(ok([]));
    mount("/next/network/stores");
    await screen.findByText("Your organization has no stores yet.");
  });
});

describe("Store page", () => {
  test("shows the sections, and the write controls for the owner (N3)", async () => {
    mount(`/next/network/stores/${S2}`);
    expect(await screen.findByRole("heading", { level: 1, name: "فرع المعادي" })).toBeTruthy();
    for (const h of [
      "01 · Store details",
      "02 · Timing",
      "03 · This store's devices",
      "04 · Store status",
    ]) {
      expect(screen.getByRole("heading", { name: h })).toBeTruthy();
    }
    expect(screen.getByText("Asia/Riyadh")).toBeTruthy();
    for (const name of ["Edit name", "Change time zone", "Suspend store"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(
      screen
        .getByRole("link", { name: /Open this store in the classic console/ })
        .getAttribute("href"),
    ).toBe(`/stores/${S2}`);
    expect(readStore).toHaveBeenCalledWith(S2);
  });

  test("a staff member reads the page with no write controls (D10)", async () => {
    role = "store_staff";
    mount(`/next/network/stores/${S1}`);
    await screen.findByRole("heading", { level: 1, name: "Downtown" });
    for (const name of ["Edit name", "Change time zone", "Suspend store"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  test("an organization admin gets the write controls too (D10)", async () => {
    role = "tenant_admin";
    mount(`/next/network/stores/${S1}`);
    await screen.findByRole("heading", { level: 1, name: "Downtown" });
    expect(screen.getByRole("button", { name: "Edit name" })).toBeTruthy();
  });

  test("with no Devices access there is no devices section or link (D10)", async () => {
    mount(`/next/network/stores/${S1}`, "en", ["/stores"]);
    await screen.findByRole("heading", { level: 1, name: "Downtown" });
    expect(screen.queryByRole("heading", { name: "03 · This store's devices" })).toBeNull();
    expect(screen.queryByRole("link", { name: "This store's devices" })).toBeNull();
  });

  test("a change of organization leaves a store's page for the roster", async () => {
    const router = mount(`/next/network/stores/${S1}`);
    await screen.findByRole("heading", { level: 1, name: "Downtown" });
    tenant = "t2";
    router.rerender();
    await waitFor(() => expect(where()).toBe("/next/network/stores"));
  });

  test("the tab title names the store", async () => {
    mount(`/next/network/stores/${S2}`);
    await screen.findByRole("heading", { level: 1, name: "فرع المعادي" });
    await waitFor(() => expect(document.title).toContain("فرع المعادي"));
  });

  test("a read that throws still offers a retry", async () => {
    // The query client retries a query once before it gives up.
    readStore.mockRejectedValue(new Error("offline"));
    mount(`/next/network/stores/${S1}`);
    const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
    readStore.mockImplementation(async () => ok(ROSTER[0]));
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { level: 1, name: "Downtown" });
  });

  test("a 404 is the uniform not available", async () => {
    mount("/next/network/stores/0190f000-0000-7000-8000-0000000000ee");
    await screen.findByText("This store isn't available to you.");
  });
});

describe("Team view", () => {
  test("groups by role, widest first, an unknown role last and never raw", async () => {
    mount("/next/network/team");
    const table = await screen.findByRole("table", { name: "Team" });
    const groups = within(table)
      .getAllByRole("rowheader")
      .map((h) => h.textContent?.replace(/\s+/g, " ").trim());
    expect(groups).toEqual(["Owner: 1", "Store manager: 1", "Store staff: 1", "Unknown role: 1"]);
    expect(table.textContent).not.toContain("mystery_role");
    expect(screen.getByLabelText("Team summary").textContent).toContain("4 users");
  });

  test("the inspector names the member's stores from the roster", async () => {
    mount("/next/network/team?sel=m2");
    const insp = await screen.findByRole("complementary");
    expect(within(insp).getByText("Downtown")).toBeTruthy();
    const items = within(insp)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items[0]).toBe("Downtown");
    expect(items[1]).toMatch(/^Store /);
    expect(within(insp).getByRole("button", { name: "Edit role and stores" })).toBeTruthy();
  });

  test("a store manager gets no Team tab and no member read", async () => {
    role = "store_manager";
    mount("/next/network/team");
    await screen.findByText("Only an owner or an organization admin can see the team.");
    expect(screen.queryByRole("link", { name: "Team" })).toBeNull();
    expect(listMembers).not.toHaveBeenCalled();
  });

  test("a failed member read never blames the role: request id and a retry that reads again", async () => {
    listMembers.mockResolvedValueOnce(fail(503));
    mount("/next/network/team");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("req-7");
    expect(alert.textContent).not.toContain("Only an owner");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByRole("table", { name: "Team" });
    expect(listMembers).toHaveBeenCalledTimes(2);
  });

  test("an organization admin sees the Team tab and the team", async () => {
    role = "tenant_admin";
    mount("/next/network/team");
    await screen.findByRole("table", { name: "Team" });
    expect(screen.getByRole("link", { name: "Team" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("Arabic", () => {
  test("the tabs and band use «المتجر» and the count forms", async () => {
    mount("/next/network", "ar");
    await screen.findByRole("table", { name: "المتاجر" });
    expect(screen.getByRole("link", { name: "الفريق" })).toBeTruthy();
    const band = screen.getByLabelText("ملخص قائمة المتاجر").textContent ?? "";
    expect(band).toContain("3 متاجر");
    expect(band).toContain("متجران نشطان");
    expect(band).toContain("متجر واحد موقوف");
  });
});
