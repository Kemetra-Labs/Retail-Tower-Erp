import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { metaText } from "@/next/org/AuditRecord";
import { orgCopyFor } from "@/next/org/copy";
import {
  auditFiltersOf,
  auditProblems,
  auditQueryOf,
  orgViewOf,
  orgViewsFor,
  utcInstant,
} from "@/next/org/orgLogic";
import OrgPage from "@/next/pages/OrgPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { visibleWorkspaces } from "@/next/workspaces";
import { navigatorNav } from "@/shell/nav-model";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1788 (O1) Organization in VNext: the shell, Overview and the Audit log. Overview reads
 * nothing. The audit read is the classic `listAuditEvents`, only after Apply or `run=1` (D8), with
 * `kind=change` for "Changes only" (D3) and explicit UTC instants (D9). The record panel never
 * fetches and renders metadata as text. A store-limited admin is not offered the Audit log.
 */

const S1 = "0190f000-0000-7000-8000-0000000007a1";
const ACTOR = "0190f000-0000-7000-8000-0000000007b1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";

let role = "owner";
let activeStore: { id: string; name: string } | null = null;
let tenant: { id: string; name: string } | null = { id: "t1", name: "Nile Demo Retail" };
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: false },
      active_tenant: tenant,
      active_store: activeStore,
      active_role_code: role,
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({
  usePeopleNames: () => new Map([[ACTOR, "Omar Khaled"]]),
}));

const api = vi.hoisted(() => ({ listAuditEvents: vi.fn() }));
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  ...api,
}));

let allowed = ["/settings", "/audit"];
function adapter(): VNextAdapter {
  return {
    userId: "me",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "Owner",
    tenantName: "Nile Demo Retail",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: [{ id: S1, name: "Maadi" }], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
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

/** Rerenders the layout as the shell does after a scope switch, without a navigation. */
let rerenderShell: () => void = () => {};

/** The VNext shell keys its outlet by scope, so a scope switch remounts the view (VNextShell). */
function KeyedByScope() {
  const [, setTick] = useState(0);
  rerenderShell = () => setTick((n) => n + 1);
  return (
    <>
      <Outlet key={activeStore?.id ?? "all"} />
      <Where />
    </>
  );
}

let client: ReturnType<typeof createQueryClient>;
function mount(path: string, keyed = false) {
  client = createQueryClient();
  const router = createMemoryRouter(
    [
      {
        element: keyed ? (
          <KeyedByScope />
        ) : (
          <>
            <Outlet />
            <Where />
          </>
        ),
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
  return router;
}
const where = () => screen.getByTestId("where").textContent ?? "";

function row(i: number, over: Record<string, unknown> = {}) {
  return {
    id: `e${i}`,
    occurred_at: `2026-12-10T09:0${i % 10}:00.000Z`,
    actor_user_id: ACTOR,
    actor_label: null,
    store_id: S1,
    action: "shift.close.submitted",
    target_type: "shift",
    target_id: `s-${i}`,
    request_id: REQUEST_ID,
    metadata: { reason: "end of day" },
    ...over,
  };
}
const page = (items: unknown[], next: string | null = null) => ({
  status: 200,
  data: { items, next_cursor: next },
  error: undefined,
});
const refused = (status: number) => ({
  status,
  data: undefined,
  error: { error: { code: "x", request_id: REQUEST_ID } },
});

beforeEach(() => {
  setLocale("en");
  // A desktop: the record panel is an inspector, not a sheet.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  activeStore = null;
  tenant = { id: "t1", name: "Nile Demo Retail" };
  allowed = ["/settings", "/audit"];
  api.listAuditEvents.mockReset();
});
afterEach(() => cleanup());

describe("orgLogic", () => {
  test("UTC wall times become explicit UTC instants; impossible dates are refused (D9)", () => {
    expect(utcInstant("2026-12-11T09:30")).toBe("2026-12-11T09:30:00Z");
    expect(utcInstant("2026-12-11T09:30:15")).toBe("2026-12-11T09:30:15Z");
    expect(utcInstant("2026-02-30T09:30")).toBeNull();
    expect(utcInstant("2026-12-11")).toBeNull();
    // `to` is inclusive on the server, so the end of a range keeps its whole minute.
    expect(utcInstant("2026-12-11T09:30", true)).toBe("2026-12-11T09:30:59.999Z");
    expect(utcInstant("2026-12-11T09:30:15", true)).toBe("2026-12-11T09:30:15.999Z");
    expect(
      auditProblems(
        auditFiltersOf(new URLSearchParams("from=2026-12-11T09:30&to=2026-12-11T09:30")),
      ),
    ).toEqual([]);
  });

  test("problems: a partial user id, a bad time and a reversed range stop the search", () => {
    const f = auditFiltersOf(
      new URLSearchParams("actor=abc&from=2026-12-11T10:00&to=2026-12-11T09:00"),
    );
    expect(auditProblems(f)).toEqual(["actor", "range"]);
    expect(auditProblems(auditFiltersOf(new URLSearchParams("to=nope")))).toEqual(["to"]);
    expect(auditProblems(auditFiltersOf(new URLSearchParams()))).toEqual([]);
  });

  test("the query carries only the contract's names, and only what is set", () => {
    const f = auditFiltersOf(
      new URLSearchParams(`action=auth.&kind=change&store=${S1}&from=2026-12-01T00:00`),
    );
    expect(auditQueryOf(f)).toEqual({
      action: "auth.",
      kind: "change",
      store_id: S1,
      from: "2026-12-01T00:00:00Z",
    });
  });

  test("views come from allowedPaths only; an unknown view is a stale link", () => {
    expect(orgViewsFor(new Set(["/settings", "/audit"]))).toEqual([
      "overview",
      "setup",
      "cash-policy",
      "write-offs",
      "offline-prices",
      "tax",
      "features",
      "brand",
      "audit",
    ]);
    expect(orgViewsFor(new Set(["/settings"]))).toEqual([
      "overview",
      "setup",
      "cash-policy",
      "write-offs",
      "offline-prices",
      "tax",
      "features",
      "brand",
    ]);
    expect(orgViewOf(undefined)).toBe("overview");
    expect(orgViewOf("nope")).toBeNull();
  });

  test("roles (plan 2.3), from the real nav model: who gets Organization and its Audit view", () => {
    const viewsOf = (role: string, opts: Parameters<typeof navigatorNav>[1] = {}) => {
      const paths = new Set(navigatorNav(role, opts).flatMap((g) => g.entries.map((e) => e.to)));
      const shown = visibleWorkspaces(paths).some((w) => w.id === "org");
      return shown ? orgViewsFor(paths) : null;
    };
    const all = [
      "overview",
      "setup",
      "cash-policy",
      "write-offs",
      "offline-prices",
      "tax",
      "features",
      "brand",
      "audit",
    ];
    expect(viewsOf("owner", { storeAccess: "all" })).toEqual(all);
    expect(viewsOf("tenant_admin", { storeAccess: "all" })).toEqual(all);
    expect(viewsOf("tenant_admin", { storeAccess: "specific" })).toEqual([
      "overview",
      "setup",
      "cash-policy",
      "write-offs",
      "offline-prices",
      "tax",
      "features",
      "brand",
    ]);
    expect(viewsOf("store_manager")).toBeNull();
    expect(viewsOf("store_staff")).toBeNull();
    expect(viewsOf("tenant_admin", { platformAdmin: true, storeAccess: "all" })).toEqual(all);
  });

  test("Organization is not offered without /settings or /audit (store_manager, store_staff)", () => {
    const ids = (paths: string[]) => visibleWorkspaces(new Set(paths)).map((w) => w.id);
    expect(ids(["/sales"])).not.toContain("org");
    expect(ids(["/settings"])).toContain("org");
  });

  test("metadata values are text, never markup", () => {
    expect(metaText("<b>x</b>")).toBe("<b>x</b>");
    expect(metaText({ a: 1 })).toBe('{"a":1}');
    expect(metaText(null)).toBe("null");
  });

  test("Arabic copy follows the glossary: «المتجر», «الفلاتر», never «الفرع»", () => {
    const ar = orgCopyFor("ar");
    expect(ar.store).toBe("المتجر");
    expect(ar.filters).toBe("الفلاتر");
    expect(JSON.stringify(Object.values(ar).filter((v) => typeof v === "string"))).not.toContain(
      "الفرع",
    );
  });
});

describe("Organization page", () => {
  test("Overview shows the facts and the Audit card, and reads nothing (AC f)", async () => {
    mount("/next/org");
    expect(await screen.findByRole("heading", { level: 1, name: "Organization" })).toBeTruthy();
    expect(screen.getByText("Nile Demo Retail", { selector: "bdi" })).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: /Open/ }).map((a) => a.getAttribute("href")),
    ).toEqual([
      "/next/org/setup",
      "/next/org/cash-policy",
      "/next/org/write-offs",
      "/next/org/offline-prices",
      "/next/org/tax",
      "/next/org/features",
      "/next/org/brand",
      "/next/org/audit",
    ]);
    const tabs = screen.getByRole("navigation", { name: "Organization views" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual([
      "Overview",
      "Shop setup",
      "Shift variance policy",
      "Write-off approval",
      "Offline prices",
      "Tax",
      "Features",
      "Brand",
      "Audit log",
      "Settings",
      "Audit",
    ]);
    expect(api.listAuditEvents).not.toHaveBeenCalled();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  test("a store-limited admin gets no Audit tab, and a direct link explains why", async () => {
    role = "tenant_admin";
    allowed = ["/settings"];
    mount("/next/org/audit?run=1");
    expect(
      await screen.findByText("The audit log is for people with access to all stores."),
    ).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Organization views" });
    expect(within(tabs).queryByText("Audit log")).toBeNull();
    expect(api.listAuditEvents).not.toHaveBeenCalled();
  });

  test("a store manager opening an audit link sees no access, and nothing is read (D10)", async () => {
    role = "store_manager";
    allowed = [];
    mount("/next/org/audit?run=1");
    expect(
      await screen.findByText("The audit log is for people with access to all stores."),
    ).toBeTruthy();
    expect(api.listAuditEvents).not.toHaveBeenCalled();
  });

  test("a row with no actor label shows the person's name, not the id (RT-1070)", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    mount("/next/org/audit?run=1");
    expect(await screen.findByText("Omar Khaled")).toBeTruthy();
    expect(screen.queryByText(ACTOR)).toBeNull();
  });

  test("no active tenant: a prompt, and no read", async () => {
    tenant = null;
    mount("/next/org/audit?run=1");
    expect(await screen.findByText("No organization chosen")).toBeTruthy();
    expect(api.listAuditEvents).not.toHaveBeenCalled();
  });

  test("an unknown view or a deeper level is a stale link", async () => {
    mount("/next/org/nope");
    await waitFor(() => expect(where()).toBe("/next/org"));
    cleanup();
    mount("/next/org/audit/e1");
    await waitFor(() => expect(where()).toBe("/next/org/audit"));
  });
});

describe("Audit log", () => {
  test("nothing is read before Apply; Apply sends the classic read with D3 and D9 (AC b)", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    mount("/next/org/audit");
    expect(
      await screen.findByText(
        /Choose filters, then Apply to search the audit log of Nile Demo Retail/,
      ),
    ).toBeTruthy();
    expect(api.listAuditEvents).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "shift." } });
    fireEvent.change(screen.getByLabelText("Store"), { target: { value: S1 } });
    fireEvent.change(screen.getByLabelText("From (UTC)"), {
      target: { value: "2026-12-01T00:00" },
    });
    fireEvent.click(screen.getByLabelText("Changes only"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await screen.findByText("shift.close.submitted");
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
    expect(api.listAuditEvents).toHaveBeenCalledWith({
      action: "shift.",
      kind: "change",
      store_id: S1,
      from: "2026-12-01T00:00:00Z",
      cursor: undefined,
    });
    expect(where()).toContain("run=1");
    expect(screen.getAllByText("Events loaded: 1").length).toBeGreaterThan(0);
  });

  test("an invalid user id is caught on the screen and never sent", async () => {
    mount("/next/org/audit");
    fireEvent.change(await screen.findByLabelText("Person (user id)"), {
      target: { value: "abc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText("Enter a full user id, or leave it empty.")).toBeTruthy();
    expect(api.listAuditEvents).not.toHaveBeenCalled();
    expect(where()).not.toContain("run=1");
  });

  test("a link with run=1 re-runs that search; Clear goes back to the pre-query state", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    mount("/next/org/audit?action=shift.&run=1");
    await screen.findByText("shift.close.submitted");
    expect(api.listAuditEvents).toHaveBeenCalledWith({ action: "shift.", cursor: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await screen.findByText(/Choose filters, then Apply/);
    expect(where()).toBe("/next/org/audit");
  });

  test("403 says no access with a request id; 500 offers a retry of the same search", async () => {
    api.listAuditEvents.mockResolvedValueOnce(refused(403));
    mount("/next/org/audit?run=1");
    expect(
      await screen.findByText(/You don't have access to the audit log for this scope\./),
    ).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
    cleanup();

    api.listAuditEvents.mockResolvedValueOnce(refused(500)).mockResolvedValueOnce(page([row(2)]));
    mount("/next/org/audit?run=1");
    await screen.findByText(/Couldn't load the audit log\./);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("shift.close.submitted");
  });

  test("empty after filters offers Clear filters", async () => {
    api.listAuditEvents.mockResolvedValue(page([]));
    mount("/next/org/audit?action=zzz&run=1");
    expect(await screen.findByText("No events match these filters.")).toBeTruthy();
  });

  test("a failed Load more keeps the rows and retries only that page, from its cursor", async () => {
    api.listAuditEvents
      .mockResolvedValueOnce(page([row(1)], "c2"))
      .mockResolvedValueOnce(refused(500))
      .mockResolvedValueOnce(page([row(2)]));
    mount("/next/org/audit?run=1");
    await screen.findByText("Load more");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(
      await screen.findByText(/Couldn't load more\. The events shown are unchanged\./),
    ).toBeTruthy();
    expect(screen.getAllByText("shift.close.submitted")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByText("shift.close.submitted")).toHaveLength(2));
    expect(api.listAuditEvents.mock.calls.map((c) => c[0].cursor)).toEqual([undefined, "c2", "c2"]);
  });

  test("the record panel shows the loaded row, metadata as text, and never fetches", async () => {
    api.listAuditEvents.mockResolvedValue(
      page([row(1, { metadata: { note: "<img src=x onerror=alert(1)>" } })]),
    );
    mount("/next/org/audit?run=1");
    fireEvent.click(await screen.findByRole("link", { name: /2026-12-10/ }));
    const panel = await screen.findByRole("complementary", { name: "Audit event" });
    expect(within(panel).getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(panel.querySelector("img")).toBeNull();
    expect(within(panel).getByText(REQUEST_ID)).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(where()).toContain("sel=e1");
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => expect(where()).not.toContain("sel="));
  });

  test("an event that is not in the loaded pages says so (no single-event read)", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    mount("/next/org/audit?run=1&sel=old-event");
    expect(
      await screen.findByText(
        "This event is not in the loaded results. Search again or load more.",
      ),
    ).toBeTruthy();
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
  });

  test("a support-session row shows its label beside the verbatim code", async () => {
    api.listAuditEvents.mockResolvedValue(
      page([
        row(1, { action: "platform.support_session.opened", actor_label: "Platform support" }),
      ]),
    );
    mount("/next/org/audit?run=1");
    expect(await screen.findByText("Support session opened")).toBeTruthy();
    expect(screen.getByText("platform.support_session.opened")).toBeTruthy();
    expect(screen.getByText("Platform support")).toBeTruthy();
  });

  test("a scope change clears the filters, the results and the open record (S6)", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    const router = mount("/next/org/audit?action=shift.&run=1&sel=e1");
    await screen.findByRole("complementary", { name: "Audit event" });
    activeStore = { id: S1, name: "Maadi" };
    await act(async () => {
      await router.navigate("/next/org/audit?action=shift.&run=1&sel=e1&x=1");
    });
    await waitFor(() => expect(where()).toBe("/next/org/audit?x=1"));
    expect(
      await screen.findByText("The scope changed, so filters and results were cleared."),
    ).toBeTruthy();
    // The old filters are never searched under the new store (D8-A).
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
  });

  test("a scope switch that remounts the view still clears what the old scope applied (RT-1750)", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    mount("/next/org/audit", true);
    await screen.findByText(/Choose filters, then Apply/);
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "shift." } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("shift.close.submitted");
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
    activeStore = { id: S1, name: "Maadi" };
    act(() => rerenderShell());
    await waitFor(() => expect(where()).toBe("/next/org/audit"));
    expect(
      await screen.findByText("The scope changed, so filters and results were cleared."),
    ).toBeTruthy();
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
  });

  test("a link from elsewhere keeps its filters, and a later scope switch clears them", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    activeStore = { id: S1, name: "Maadi" };
    mount("/next/org/audit?action=shift.&run=1", true);
    await screen.findByText("shift.close.submitted");
    expect(where()).toBe("/next/org/audit?action=shift.&run=1");
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
    // The link is marked for this scope on open, so a later switch still clears it.
    activeStore = null;
    act(() => rerenderShell());
    await waitFor(() => expect(where()).toBe("/next/org/audit"));
    expect(
      await screen.findByText("The scope changed, so filters and results were cleared."),
    ).toBeTruthy();
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
  });

  test("a tenant switch goes back to Overview without an audit read under the new tenant", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    const router = mount(`/next/org/audit?store=${S1}&run=1`);
    await screen.findByText("shift.close.submitted");
    tenant = { id: "t2", name: "Other Retail" };
    await act(async () => {
      await router.navigate(`/next/org/audit?store=${S1}&run=1&x=1`);
    });
    await waitFor(() => expect(where()).toBe("/next/org"));
    expect(api.listAuditEvents).toHaveBeenCalledTimes(1);
  });

  test("a run=1 link with a bad filter says why nothing was searched", async () => {
    mount("/next/org/audit?from=bad&run=1");
    expect(await screen.findByText(/Choose filters, then Apply/)).toBeTruthy();
    expect(screen.getByLabelText(/^From \(UTC\)/).getAttribute("aria-invalid")).toBe("true");
    expect(api.listAuditEvents).not.toHaveBeenCalled();
  });

  test("Apply on the search already shown searches again", async () => {
    api.listAuditEvents.mockResolvedValue(page([row(1)]));
    mount("/next/org/audit?action=shift.&run=1");
    await screen.findByText("shift.close.submitted");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.listAuditEvents).toHaveBeenCalledTimes(2));
  });
});
