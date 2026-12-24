import { navigatorNav, tenantNav } from "@/shell/nav-model";
import { describe, expect, test } from "vitest";

/**
 * RT-1708 phase 1 (RT-1291 before it): the sidebar groups are the seven areas of DESIGN.md §13.5,
 * in the approved order, then the held-back Management group (tenants, payer accounts, vouchers
 * and offers: their §13.5 placement is INVENTED, so the owner decides). Only the grouping and the
 * headings changed: every role sees the same entries as on `main` (nav-inventory-rt1708.test.ts
 * pins that against the pre-change inventory), with the entries of an area in their old relative
 * order.
 */

// RT-455 part 1: the tracking entry needs the tracked-selling switch on too.
const SIGNALS = { hasTrackedProducts: true, trackedSellingOn: true } as const;
const paths = (
  role: string,
  signals: { hasTrackedProducts?: boolean; trackedSellingOn?: boolean } = SIGNALS,
) => tenantNav(role, signals).flatMap((g) => g.entries.map((e) => e.to));

describe("tenant navigation groups (RT-1708 phase 1)", () => {
  test("an owner sees the seven areas in the approved order, then the held-back Management group", () => {
    const groups = tenantNav("owner", SIGNALS);
    expect(groups.map((g) => g.id)).toEqual([
      "home",
      "sales",
      "items",
      "stock",
      "reports",
      "accounting",
      "settings",
      "management",
    ]);
    expect(groups.map((g) => g.heading)).toEqual([
      "shell.nav.area.home",
      "shell.nav.area.sales",
      "shell.nav.area.items",
      "shell.nav.area.stock",
      "shell.nav.area.reports",
      "shell.nav.area.accounting",
      "shell.nav.area.settings",
      "shell.nav.section.management",
    ]);
  });

  test("each area holds the §13.5 destinations, in their old relative order", () => {
    const groups = tenantNav("owner", SIGNALS);
    const entries = (id: string) => groups.find((g) => g.id === id)?.entries.map((e) => e.to);
    expect(entries("home")).toEqual(["/", "/alerts", "/search"]);
    expect(entries("sales")).toEqual(["/sales", "/shift-closes"]);
    expect(entries("items")).toEqual(["/catalog/products", "/unknown-items", "/catalog/brands"]);
    expect(entries("stock")).toEqual(["/inventory", "/tracking", "/stock-discrepancies"]);
    expect(entries("reports")).toEqual(["/reports"]);
    expect(entries("accounting")).toEqual([
      "/erp-connection",
      "/sales-needing-repair",
      "/quarantined-sales",
      "/product-reconciliation",
    ]);
    expect(entries("settings")).toEqual([
      "/stores",
      "/operators",
      "/devices",
      "/audit",
      "/settings",
    ]);
    expect(entries("management")).toEqual(["/tenants", "/payer-accounts", "/vouchers", "/offers"]);
  });

  test("Alerts and Search join every role's Home area; D10 hides system routes from non-system roles", () => {
    // RT-1109 added Vouchers for owner and tenant_admin; RT-1338 added Brands and Offers;
    // RT-1312 added the sale quarantine queue; RT-1612 (D10) hides /audit and /stock-discrepancies
    // from non-system roles.
    expect(paths("owner")).toHaveLength(25);
    expect(paths("tenant_admin")).toHaveLength(25);
    expect(paths("store_manager")).toHaveLength(16);
    expect(paths("store_manager")).not.toContain("/audit");
    expect(paths("store_manager")).not.toContain("/stock-discrepancies");
    // Cashier keeps Overview, Alerts, Search and the three always-gated entries.
    expect([...paths("cashier")].sort()).toEqual(
      ["/", "/alerts", "/search", "/stores", "/operators", "/tenants"].sort(),
    );
  });

  test("tracking stays hidden until the tenant has tracked products", () => {
    expect(paths("owner", {})).not.toContain("/tracking");
    expect(paths("owner", { hasTrackedProducts: false })).not.toContain("/tracking");
    expect(paths("owner", { hasTrackedProducts: true, trackedSellingOn: false })).not.toContain(
      "/tracking",
    );
    expect(paths("owner", {})).toHaveLength(24);
  });

  test("RT-1468: a platform admin gets the platform directory as the last group; nobody else does", () => {
    const last = tenantNav("owner", { ...SIGNALS, platformAdmin: true }).at(-1);
    expect(last?.id).toBe("platform");
    expect(last?.entries.map((e) => e.to)).toEqual(["/platform/tenants"]);
    expect(tenantNav("owner", SIGNALS).some((g) => g.id === "platform")).toBe(false);
  });

  test("a group left with no entry is dropped", () => {
    const groupIds = (role: string) => tenantNav(role, SIGNALS).map((g) => g.id);
    // A role with only the ungated entries keeps Home, Settings (Stores, Operators) and the held-back
    // Management group (Tenants); every gated area goes.
    expect(groupIds("cashier")).toEqual(["home", "settings", "management"]);
    // A store manager loses Accounting entirely (D10) and keeps the others.
    expect(groupIds("store_manager")).toEqual([
      "home",
      "sales",
      "items",
      "stock",
      "reports",
      "settings",
      "management",
    ]);
  });
});

/** RF-7 (spec 016): the Settings destination, for the tenant's admins only. */
describe("settings destination (RF-7)", () => {
  test("owner and tenant_admin see Settings last in the Settings area", () => {
    for (const role of ["owner", "tenant_admin"]) {
      const groups = tenantNav(role, SIGNALS);
      const settings = groups.find((g) => g.id === "settings")?.entries.map((e) => e.to);
      expect(settings?.at(-1)).toBe("/settings");
    }
  });

  test("other roles get no Settings entry", () => {
    for (const role of ["store_manager", "store_staff", "cashier", "auditor"]) {
      expect(paths(role)).not.toContain("/settings");
    }
  });
});

/**
 * Navigator-only destinations: built screens the sidebar deliberately omits
 * by owner decision — the daily/by-store reports live under /reports
 * (RT-821/RT-1020/RT-1054), the import opens from the catalog list (RT-1509),
 * pairing codes and the POS download live on the device list (RT-372), and
 * redistribution proposals ship dark behind the RT-1600 allowlists (RT-1601), and
 * purchasing waits for purchase posting to go live (RT-1693), the books
 * cutover is served for lab and synthetic tenants only (RT-1704), and lost demand
 * (RT-1835) and cashier exceptions (RT-1838) have no classic screen and open VNext Insights.
 * The sidebar and drawer never list them; Ctrl K does, with the same gates.
 */
describe("navigator-only destinations", () => {
  const NAV_ONLY = [
    "/sales-daily",
    "/sales-by-store",
    "/catalog/import",
    "/devices/pairing-codes",
    "/devices/download-pos",
    "/purchasing",
    "/inventory/redistribution",
    "/books-cutover",
    "/lost-demand",
    "/cashier-exceptions",
    "/cash-differences",
  ] as const;
  const navPaths = (role: string) =>
    navigatorNav(role, SIGNALS).flatMap((g) => g.entries.map((e) => e.to));

  test("the sidebar model is unchanged: none of the eleven is listed", () => {
    expect(paths("owner")).toHaveLength(25);
    for (const to of NAV_ONLY) expect(paths("owner")).not.toContain(to);
  });

  test("an owner's navigator is the sidebar entries plus the eleven, in group order", () => {
    expect(navPaths("owner")).toEqual([
      "/",
      "/alerts",
      "/search",
      "/sales",
      "/shift-closes",
      "/sales-daily",
      "/sales-by-store",
      "/catalog/products",
      "/catalog/import",
      "/unknown-items",
      "/catalog/brands",
      "/inventory",
      "/purchasing",
      "/inventory/redistribution",
      "/tracking",
      "/stock-discrepancies",
      "/reports",
      "/lost-demand",
      "/cashier-exceptions",
      "/cash-differences",
      "/erp-connection",
      "/sales-needing-repair",
      "/quarantined-sales",
      "/product-reconciliation",
      "/stores",
      "/operators",
      "/devices",
      "/devices/pairing-codes",
      "/devices/download-pos",
      "/audit",
      "/books-cutover",
      "/settings",
      "/tenants",
      "/payer-accounts",
      "/vouchers",
      "/offers",
    ]);
  });

  test("the gates hold: a cashier sees none of the eleven, a store manager sees all but the import, redistribution and the books cutover", () => {
    expect(navPaths("cashier")).toEqual(paths("cashier"));
    expect(navPaths("store_manager")).toHaveLength(24);
    for (const to of [
      "/purchasing",
      "/sales-daily",
      "/sales-by-store",
      "/devices/pairing-codes",
      "/devices/download-pos",
      "/lost-demand",
      "/cashier-exceptions",
      "/cash-differences",
    ]) {
      expect(navPaths("store_manager")).toContain(to);
    }
    expect(navPaths("store_manager")).not.toContain("/catalog/import");
    expect(navPaths("store_manager")).not.toContain("/books-cutover");
  });
});

/**
 * RT-1726 (RT-1725 C2, D5): the audit log is offered only where Backend-Core admits it. After RT-1720
 * the server answers 403 to a tenant admin whose membership reaches specific stores, so that link is
 * not shown, in the sidebar or in Ctrl K (one nav model). The signal only narrows: undefined keeps the
 * entry, and no other destination of any role changes.
 */
describe("audit entry and store access (RT-1726)", () => {
  const has = (role: string, storeAccess?: "all" | "specific", navigator = false) =>
    (navigator ? navigatorNav : tenantNav)(role, { ...SIGNALS, storeAccess }).some((g) =>
      g.entries.some((e) => e.to === "/audit"),
    );

  test.each([
    ["owner", "all", true],
    ["owner", undefined, true],
    ["tenant_admin", "all", true],
    ["tenant_admin", undefined, true],
    ["tenant_admin", "specific", false],
    ["store_manager", "all", false],
    ["store_manager", "specific", false],
    ["cashier", "specific", false],
  ] as const)("%s with store access %s: audit offered = %s", (role, access, offered) => {
    expect(has(role, access)).toBe(offered);
    expect(has(role, access, true)).toBe(offered);
  });

  test("a store-limited tenant admin loses only /audit; nothing else moves, for any role", () => {
    for (const role of ["owner", "tenant_admin", "store_manager", "store_staff", "cashier", null]) {
      for (const navFn of [tenantNav, navigatorNav]) {
        const base = navFn(role, SIGNALS).flatMap((g) => g.entries.map((e) => e.to));
        const limited = navFn(role, { ...SIGNALS, storeAccess: "specific" }).flatMap((g) =>
          g.entries.map((e) => e.to),
        );
        expect(limited).toEqual(base.filter((to) => to !== "/audit"));
        const all = navFn(role, { ...SIGNALS, storeAccess: "all" }).flatMap((g) =>
          g.entries.map((e) => e.to),
        );
        expect(all).toEqual(base);
      }
    }
  });

  test("the Settings area keeps its other entries for a store-limited tenant admin", () => {
    const settings = tenantNav("tenant_admin", { ...SIGNALS, storeAccess: "specific" }).find(
      (g) => g.id === "settings",
    );
    expect(settings?.entries.map((e) => e.to)).toEqual([
      "/stores",
      "/operators",
      "/devices",
      "/settings",
    ]);
  });
});
