import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: (...a: unknown[]) => listStores(...a) };
});

const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

// The sidebar status block, the limited-access banner and the tracking reads have their own tests.
vi.mock("@/shell/SystemStatus", () => ({ SystemStatus: () => null }));
vi.mock("@/shell/AccessLimitedBanner", () => ({ AccessLimitedBanner: () => null }));
const trackingSummary = vi.fn();
vi.mock("@/tracking/useTracking", () => ({
  useTrackingSummary: () => trackingSummary(),
}));
const trackedSelling = vi.fn();
vi.mock("@/tracked-selling/useTrackedSelling", () => ({
  useTrackedSellingQuery: () => ({ data: trackedSelling() }),
}));

import { tFor } from "@/i18n";
import { createQueryClient } from "@/lib/query";
import { PlatformShell } from "@/platform/PlatformShell";
import { AppShell } from "@/shell/AppShell";
import { DirtyGuardProvider } from "@/shell/dirty-guard";
import { type NavSignals, navigatorNav, tenantNav } from "@/shell/nav-model";

/**
 * RT-1708 phase 1: the navigation inventory. The shell moved from four groups to the seven areas
 * of DESIGN.md §13.5, and this file proves that nothing else moved: every destination that `main`
 * (8facf90, before this change) offered a role is still offered to it, at the same URL, behind the
 * same gate, in the sidebar or only in Ctrl K as before, and the compact drawer and the Ctrl K
 * palette list the same destinations. `BASELINE` is the pre-change inventory, captured from
 * `main`'s `nav-model.ts` for every role and every signal state; it is a frozen table on purpose,
 * not derived from the model under test.
 *
 * Roles: owner, tenant_admin, store_manager, store_staff (no Console read access on `main`),
 * cashier and auditor (not Console roles), and a signed-in user with no role (null).
 */

const OWNER = ["owner", "tenant_admin"] as const;
const MANAGER_UP = ["owner", "tenant_admin", "store_manager"] as const;
const EVERYONE = [
  "owner",
  "tenant_admin",
  "store_manager",
  "store_staff",
  "cashier",
  "auditor",
  null,
] as const;
type Role = (typeof EVERYONE)[number];

interface Baseline {
  readonly to: string;
  /** Who could reach it on `main`, in the sidebar or Ctrl K. */
  readonly roles: readonly Role[];
  /** The sidebar and drawer list it; false = Ctrl K only (a `navigatorOnly` entry). */
  readonly sidebar: boolean;
  /** Needs both tracking signals (tracked products and tracked selling on). */
  readonly needsTracking?: true;
  /** The area (group id) §13.5 places it in; "management" is the held-back INVENTED group. */
  readonly area: string;
}

const BASELINE: readonly Baseline[] = [
  { to: "/", roles: EVERYONE, sidebar: true, area: "home" },
  { to: "/alerts", roles: EVERYONE, sidebar: true, area: "home" },
  { to: "/search", roles: EVERYONE, sidebar: true, area: "home" },
  { to: "/sales", roles: MANAGER_UP, sidebar: true, area: "sales" },
  { to: "/shift-closes", roles: MANAGER_UP, sidebar: true, area: "sales" },
  { to: "/sales-daily", roles: MANAGER_UP, sidebar: false, area: "sales" },
  { to: "/sales-by-store", roles: MANAGER_UP, sidebar: false, area: "sales" },
  { to: "/catalog/products", roles: MANAGER_UP, sidebar: true, area: "items" },
  { to: "/catalog/import", roles: OWNER, sidebar: false, area: "items" },
  { to: "/unknown-items", roles: MANAGER_UP, sidebar: true, area: "items" },
  { to: "/catalog/brands", roles: MANAGER_UP, sidebar: true, area: "items" },
  { to: "/inventory", roles: MANAGER_UP, sidebar: true, area: "stock" },
  { to: "/purchasing", roles: MANAGER_UP, sidebar: false, area: "stock" },
  { to: "/inventory/redistribution", roles: OWNER, sidebar: false, area: "stock" },
  { to: "/tracking", roles: MANAGER_UP, sidebar: true, needsTracking: true, area: "stock" },
  { to: "/stock-discrepancies", roles: OWNER, sidebar: true, area: "stock" },
  { to: "/reports", roles: MANAGER_UP, sidebar: true, area: "reports" },
  // RT-1835: lost demand joined after phase 1, navigator-only (it opens VNext Insights).
  { to: "/lost-demand", roles: MANAGER_UP, sidebar: false, area: "reports" },
  // RT-1838: cashier exceptions joined after phase 1, navigator-only (it opens VNext Insights).
  { to: "/cashier-exceptions", roles: MANAGER_UP, sidebar: false, area: "reports" },
  // RTV-144: cash differences, navigator-only (it opens VNext Insights).
  { to: "/cash-differences", roles: MANAGER_UP, sidebar: false, area: "reports" },
  { to: "/erp-connection", roles: OWNER, sidebar: true, area: "accounting" },
  { to: "/sales-needing-repair", roles: OWNER, sidebar: true, area: "accounting" },
  { to: "/quarantined-sales", roles: OWNER, sidebar: true, area: "accounting" },
  { to: "/product-reconciliation", roles: OWNER, sidebar: true, area: "accounting" },
  { to: "/stores", roles: EVERYONE, sidebar: true, area: "settings" },
  { to: "/operators", roles: EVERYONE, sidebar: true, area: "settings" },
  { to: "/devices", roles: MANAGER_UP, sidebar: true, area: "settings" },
  { to: "/devices/pairing-codes", roles: MANAGER_UP, sidebar: false, area: "settings" },
  { to: "/devices/download-pos", roles: MANAGER_UP, sidebar: false, area: "settings" },
  { to: "/audit", roles: OWNER, sidebar: true, area: "settings" },
  // RT-1704: the books cutover joined after phase 1, navigator-only (lab and synthetic tenants).
  { to: "/books-cutover", roles: OWNER, sidebar: false, area: "settings" },
  { to: "/settings", roles: OWNER, sidebar: true, area: "settings" },
  { to: "/tenants", roles: EVERYONE, sidebar: true, area: "management" },
  { to: "/payer-accounts", roles: OWNER, sidebar: true, area: "management" },
  { to: "/vouchers", roles: OWNER, sidebar: true, area: "management" },
  { to: "/offers", roles: MANAGER_UP, sidebar: true, area: "management" },
];

const SIGNAL_STATES: Record<string, NavSignals> = {
  "no signals": {},
  "tracked products, tracked selling off": { hasTrackedProducts: true, trackedSellingOn: false },
  "tracked products and tracked selling on": { hasTrackedProducts: true, trackedSellingOn: true },
  // RT-1726 (RT-1725 C2): an undefined access signal is today's behaviour; "all" changes nothing.
  "store access all": { storeAccess: "all" },
  // RT-1726: the only change a store-limited member sees is the Audit link that always ended in 403.
  "store access specific": { storeAccess: "specific" },
};

/** What `main` offered `role` under `signals`: the sidebar paths and the Ctrl K paths. */
function expectedFor(
  role: Role,
  tracking: boolean,
  storeAccess?: "all" | "specific",
): { sidebar: string[]; navigator: string[] } {
  const reach = BASELINE.filter(
    (d) =>
      d.roles.includes(role) &&
      (!d.needsTracking || tracking) &&
      // RT-1720 answers /audit 403 to a store-limited member, so the link is not offered (narrowing only).
      !(d.to === "/audit" && storeAccess === "specific"),
  );
  return {
    sidebar: reach.filter((d) => d.sidebar).map((d) => d.to),
    navigator: reach.map((d) => d.to),
  };
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort();
const pathsOf = (groups: ReturnType<typeof tenantNav>): string[] =>
  groups.flatMap((g) => g.entries.map((e) => e.to));

describe("RT-1708 phase 1: every pre-existing destination is still reachable, per role", () => {
  const cases = EVERYONE.flatMap((role) =>
    Object.entries(SIGNAL_STATES).map(([name, signals]) => [role, name, signals] as const),
  );

  test.each(cases)(
    "%s, %s: the sidebar and Ctrl K offer what main offered",
    (role, _n, signals) => {
      const tracking = signals.hasTrackedProducts === true && signals.trackedSellingOn === true;
      const want = expectedFor(role, tracking, signals.storeAccess);
      // Same URLs, same gates: the sets are equal, so nothing was dropped and nothing was added.
      expect(sorted(pathsOf(tenantNav(role, signals)))).toEqual(sorted(want.sidebar));
      expect(sorted(pathsOf(navigatorNav(role, signals)))).toEqual(sorted(want.navigator));
    },
  );

  test("no destination is listed twice, and every old URL is kept verbatim", () => {
    const all = pathsOf(
      navigatorNav("owner", SIGNAL_STATES["tracked products and tracked selling on"]),
    );
    expect(new Set(all).size).toBe(all.length);
    expect(sorted(all)).toEqual(sorted(BASELINE.map((d) => d.to)));
  });

  test("navigator-only destinations (purchasing, redistribution, import, reports shortcuts, device helpers) stay out of the sidebar", () => {
    const sidebar = pathsOf(
      tenantNav("owner", SIGNAL_STATES["tracked products and tracked selling on"]),
    );
    for (const d of BASELINE.filter((b) => !b.sidebar)) {
      expect(sidebar, d.to).not.toContain(d.to);
    }
    // Purchasing and redistribution stay findable in Ctrl K for the roles that read them.
    const palette = (role: Role) => pathsOf(navigatorNav(role));
    expect(palette("owner")).toEqual(
      expect.arrayContaining(["/purchasing", "/inventory/redistribution"]),
    );
    expect(palette("store_manager")).toContain("/purchasing");
    expect(palette("store_manager")).not.toContain("/inventory/redistribution");
  });

  test("each destination sits in the area DESIGN.md §13.5 places it (held-back ones stay in Management)", () => {
    const groups = navigatorNav("owner", SIGNAL_STATES["tracked products and tracked selling on"]);
    const areaOf = new Map(groups.flatMap((g) => g.entries.map((e) => [e.to, g.id] as const)));
    for (const d of BASELINE) expect(areaOf.get(d.to), d.to).toBe(d.area);
  });

  test("the roles' gates are unchanged: owner and tenant_admin see the same set; the manager has no system plumbing (D10)", () => {
    const tracked = SIGNAL_STATES["tracked products and tracked selling on"];
    expect(sorted(pathsOf(navigatorNav("tenant_admin", tracked)))).toEqual(
      sorted(pathsOf(navigatorNav("owner", tracked))),
    );
    const manager = pathsOf(navigatorNav("store_manager", tracked));
    for (const to of [
      "/audit",
      "/stock-discrepancies",
      "/erp-connection",
      "/sales-needing-repair",
      "/quarantined-sales",
      "/product-reconciliation",
      "/settings",
      "/payer-accounts",
      "/vouchers",
      "/catalog/import",
      "/inventory/redistribution",
      "/books-cutover",
    ]) {
      expect(manager, to).not.toContain(to);
    }
    // D10a: the manager keeps till management.
    expect(manager).toEqual(
      expect.arrayContaining(["/devices", "/devices/pairing-codes", "/devices/download-pos"]),
    );
  });

  test("store_staff is denied: no Console read destination, only the ungated ones main always offered", () => {
    const staff = sorted(
      pathsOf(
        navigatorNav("store_staff", SIGNAL_STATES["tracked products and tracked selling on"]),
      ),
    );
    expect(staff).toEqual(sorted(["/", "/alerts", "/search", "/stores", "/operators", "/tenants"]));
  });

  test("RT-1468: the platform directory is still the last group for a platform admin, and only for one", () => {
    const withPlatform = navigatorNav("owner", { platformAdmin: true });
    expect(withPlatform.at(-1)?.id).toBe("platform");
    expect(withPlatform.at(-1)?.entries.map((e) => e.to)).toEqual(["/platform/tenants"]);
    expect(navigatorNav("owner").some((g) => g.id === "platform")).toBe(false);
  });
});

describe("RT-1708 phase 1: the area headings", () => {
  test("the seven areas carry the Arabic names of §13.5, in that order", () => {
    const ar = tFor("ar");
    const groups = tenantNav("owner", SIGNAL_STATES["tracked products and tracked selling on"]);
    expect(groups.slice(0, 7).map((g) => (g.heading ? ar(g.heading) : ""))).toEqual([
      "الرئيسية",
      "المبيعات",
      "الأصناف",
      "المخزون",
      "التقارير",
      "المحاسبة",
      "الإعدادات",
    ]);
  });

  test("the held-back group keeps the heading it has on main", () => {
    const groups = tenantNav("owner");
    expect(groups.at(-1)?.id).toBe("management");
    expect(groups.at(-1)?.heading).toBe("shell.nav.section.management");
  });
});

/* ---- Rendered: sidebar, compact drawer and the Ctrl K palette ------------------------------------- */

function renderShell(
  role: Role,
  signals: { tracked?: boolean; access?: "all" | "specific" } = {},
): void {
  trackingSummary.mockReturnValue(signals.tracked ? true : undefined);
  trackedSelling.mockReturnValue(
    signals.tracked ? { kind: "ok", setting: { enabled: true } } : undefined,
  );
  activeContext.mockReturnValue({
    switchStore: vi.fn(),
    clearStore: vi.fn(),
    context: {
      user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
      active_tenant: { id: "t1", name: "Northstar Retail" },
      active_store: null,
      active_role_code: role,
      memberships: [
        {
          tenant_id: "t1",
          tenant_name: "Northstar Retail",
          store_access_kind: signals.access ?? "all",
        },
      ],
    },
  });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={["/"]}>
        <DirtyGuardProvider>
          <AppShell onSignOut={vi.fn()} />
        </DirtyGuardProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const hrefs = (root: Element): string[] =>
  Array.from(root.querySelectorAll("a.nav-entry")).map((a) => a.getAttribute("href") ?? "");

beforeEach(() => {
  listStores.mockReset();
  listStores.mockResolvedValue({ status: 200, data: [] });
  activeContext.mockReset();
  trackingSummary.mockReset();
  trackedSelling.mockReset();
});
afterEach(cleanup);

describe("RT-1726: the legacy sidebar and the audit entry", () => {
  test.each([
    ["tenant_admin", "all", true],
    ["tenant_admin", "specific", false],
    ["owner", "all", true],
  ] as const)("%s with %s store access: the Audit link is shown = %s", (role, access, shown) => {
    renderShell(role, { tracked: true, access });
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(hrefs(nav).includes("/audit")).toBe(shown);
    // Nothing else changes: the rest of the sidebar is the baseline's.
    expect(sorted(hrefs(nav).filter((h) => h !== "/audit"))).toEqual(
      sorted(expectedFor(role, true).sidebar.filter((h) => h !== "/audit")),
    );
  });
});

describe("RT-1708 phase 1: rendered shell", () => {
  test("the tenant shell opts into the scoped chrome; the platform shell does not", () => {
    renderShell("owner");
    expect(document.querySelector(".shell")?.classList.contains("pl-shell")).toBe(true);
    cleanup();
    activeContext.mockReturnValue({
      switchStore: vi.fn(),
      clearStore: vi.fn(),
      context: {
        user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
        active_tenant: null,
        active_store: null,
        active_role_code: "owner",
        memberships: [],
      },
    });
    render(
      <MemoryRouter initialEntries={["/platform/tenants"]}>
        <PlatformShell onSignOut={vi.fn()} />
      </MemoryRouter>,
    );
    expect(document.querySelector(".shell")?.classList.contains("pl-shell")).toBe(false);
  });

  test.each(MANAGER_UP)(
    "%s: the sidebar links exactly the baseline's sidebar destinations, as real hrefs",
    (role) => {
      renderShell(role, { tracked: true });
      const nav = screen.getByRole("navigation", { name: "Primary" });
      expect(sorted(hrefs(nav))).toEqual(sorted(expectedFor(role, true).sidebar));
    },
  );

  test.each(["owner", "store_manager", "store_staff"] as const)(
    "%s: the compact drawer lists the same destinations, in the same order, under the same headings as the sidebar",
    (role) => {
      renderShell(role, { tracked: true });
      const sidebar = screen.getByRole("navigation", { name: "Primary" });
      fireEvent.click(screen.getByRole("button", { name: "Menu" }));
      const dialog = screen.getByRole("dialog", { name: "Menu" });
      expect(dialog.classList.contains("drawer--start")).toBe(true);
      const drawerNav = within(dialog).getByRole("navigation", { name: "Primary" });
      expect(hrefs(drawerNav)).toEqual(hrefs(sidebar));
      const headings = (root: Element) =>
        Array.from(root.querySelectorAll(".nav-section"), (el) => el.textContent);
      expect(headings(drawerNav)).toEqual(headings(sidebar));
    },
  );

  test.each(["owner", "tenant_admin", "store_manager", "store_staff"] as const)(
    "%s: the Ctrl K palette lists every destination the model offers, navigator-only ones included",
    (role) => {
      renderShell(role, { tracked: true });
      act(() => {
        fireEvent.keyDown(document, { key: "k", code: "KeyK", ctrlKey: true });
      });
      const en = tFor("en");
      const pages = within(screen.getByRole("dialog", { name: "Go to" })).getByRole("group", {
        name: "Pages",
      });
      const options = within(pages)
        .getAllByRole("option")
        .map((o) => o.textContent);
      const want = navigatorNav(role, { hasTrackedProducts: true, trackedSellingOn: true }).flatMap(
        (g) => g.entries.map((e) => en(e.label)),
      );
      expect(options).toEqual(want);
      expect(options).toHaveLength(expectedFor(role, true).navigator.length);
    },
  );

  test("the held-back destinations are still in the owner's sidebar, under their old Management heading", () => {
    renderShell("owner");
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const heading = within(nav).getByText("Management");
    const group = heading.closest(".nav-group");
    expect(Array.from(group?.querySelectorAll("a") ?? [], (a) => a.getAttribute("href"))).toEqual([
      "/tenants",
      "/payer-accounts",
      "/vouchers",
      "/offers",
    ]);
  });
});
