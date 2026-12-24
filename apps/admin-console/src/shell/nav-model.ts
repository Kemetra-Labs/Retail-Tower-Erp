import { canReadBooksCutover } from "@/books-cutover/booksCutoverLogic";
import { canReadBrands } from "@/catalog-core/brandLogic";
import { canReadCatalog } from "@/catalog-core/catalogLogic";
import { canImportCatalog } from "@/catalog-import/catalogImportLogic";
import type { IconNameFor } from "@/components/icons/Icon";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { canReadErpStatus } from "@/erp-status/erpStatusLogic";
import type { MessageKey } from "@/i18n";
import { canReadInventory } from "@/inventory/inventoryLogic";
import { canReadCashDifferences } from "@/lib/cashDifferencesLogic";
import { canReadCashierExceptions } from "@/lib/cashierExceptionsLogic";
import { canReadDevices } from "@/lib/deviceLogic";
import { canReadLostDemand } from "@/lib/lostDemandLogic";
import { canReadPayers } from "@/lib/payerAccess";
import { canUseStorePurchasing } from "@/lib/purchasingLogic";
import { canReadRedistribution } from "@/lib/redistributionLogic";
import { canReadUnknownItems } from "@/lib/unknownItemAccess";
import { canReadVouchers } from "@/lib/voucherLogic";
import { canReadOffers } from "@/offers/offerLogic";
import { canUseProductReconciliation } from "@/product-reconciliation/productReconLogic";
import { canOpenAnyReport } from "@/reports/reportsLogic";
import { canUseSaleSyncOps } from "@/sale-sync/saleSyncLogic";
import { canReadSales } from "@/sales-core/saleLogic";
import { canOpenSettings } from "@/settings/settingsLogic";
import { canReadShiftCloses } from "@/shift-closes/shiftCloseLogic";
import { canReadStockDiscrepancies } from "@/stock-core/stockDiscrepancyLogic";
import { showTrackingNav } from "@/tracking/trackingLogic";

/**
 * The shell's destinations (RT-969, Shell v3). One model feeds the sidebar, the
 * compact-shell drawer (RT-825) and the Ctrl K navigator, so the sidebar and
 * drawer never offer a destination the other doesn't, or one the role can't
 * open. The Ctrl K navigator lists the same model plus the navigator-only
 * destinations (see `navigatorOnly`): built screens the sidebar deliberately
 * omits by owner decision, which the navigator still finds.
 *
 * RT-270 (UX-09): a destination is listed only once it is built. Role-gated
 * entries mirror the API's roles (RT-178, RT-18, RT-560, RT-371, RT-421,
 * RT-587, RT-724, RT-726, RT-727, RT-728, RT-765); the nav is not an
 * authorization decision. RT-1708 phase 1: the groups are the seven areas of
 * DESIGN.md §13.5 (see `TENANT_NAV`).
 */

/** Nav glyphs all sit on the md (20) grid (RT-263 doc 25 §2 rule 7). */
export type NavIcon = IconNameFor<"md">;

export interface NavEntry {
  readonly label: MessageKey;
  readonly to: string;
  readonly icon: NavIcon;
  /** Active only on an exact match (the Overview index). */
  readonly end?: boolean;
}

export interface NavGroup {
  readonly id: string;
  /** No heading for the first, daily-operations group. */
  readonly heading?: MessageKey;
  readonly entries: readonly NavEntry[];
}

/** What the shell knows about the tenant beyond the role (server signals). */
export interface NavSignals {
  /** `getTenantTrackingSummary`; undefined while unknown (TR-6). */
  readonly hasTrackedProducts?: boolean;
  /** `getTrackedSellingSetting` answered on; undefined or false hides tracking (OD-T4). */
  readonly trackedSellingOn?: boolean;
  /** RT-1468: a platform admin gets the way back to the platform directory. */
  readonly platformAdmin?: boolean;
  /**
   * RT-1726 (RT-1725 C2): the membership's store access (`storeAccessOf`). The audit log admits a
   * tenant admin only with all-store access (RT-1720), so a store-limited one is not shown a link
   * that always ends in 403. Undefined (unknown) keeps the entry, as before this signal existed.
   */
  readonly storeAccess?: "all" | "specific";
}

type Gate = (role: string | null | undefined, signals: NavSignals) => boolean;
const always: Gate = () => true;

interface GatedEntry extends NavEntry {
  readonly canRead: Gate;
  /**
   * Ctrl K only: the destination is built and role-gated, but the sidebar
   * deliberately omits it by owner decision (each entry cites its RT). The
   * sidebar and drawer never list it; the navigator does, so an operator can
   * still find it by name. Reachable in-page as well — never a dead end.
   */
  readonly navigatorOnly?: boolean;
}

interface GatedGroup {
  readonly id: string;
  readonly heading?: MessageKey;
  readonly entries: readonly GatedEntry[];
}

/**
 * RT-1708 phase 1: the seven areas of DESIGN.md §13.5, in the order the owner approved
 * (الرئيسية، المبيعات، الأصناف، المخزون، التقارير، المحاسبة، الإعدادات). A destination sits
 * where the normative route-mapping table of §13.5 places it; the entries inside an area keep
 * their old relative order. Only the grouping and the headings are new: every gate, route,
 * label and navigator-only flag is the one `main` already had (no authorisation change).
 *
 * Held back on purpose (the §13.5 table marks their placement INVENTED, so the owner decides):
 * tenants (top-bar organisation switch), payer accounts, vouchers and offers (Sales tab). They
 * stay together in the old Management group, after the seven areas, until that decision is
 * recorded. Alerts and Search stay in the Home area: §13.5 puts them in the top bar (a bell with
 * a visible count and the search field), which needs an alert-count read this slice does not add.
 * The area landing pages and tabs of §13.5 are not built here (they need routes and screens of
 * later phases); the old URLs are unchanged, so no redirect or «انتقلت هذه الصفحة» notice is
 * needed yet.
 */
const TENANT_NAV: readonly GatedGroup[] = [
  {
    // الرئيسية (§13.5 area 1). Alerts and Search wait for the top bar (see above).
    id: "home",
    heading: "shell.nav.area.home",
    entries: [
      { label: "shell.nav.overview", to: "/", icon: "dashboard", end: true, canRead: always },
      // The attention ledger on its own page (RT-559's panels, no new read).
      { label: "alerts.nav.label", to: "/alerts", icon: "bell", canRead: always },
      // Global data search: products, sales by receipt, operators.
      { label: "search.nav.label", to: "/search", icon: "search", canRead: always },
    ],
  },
  {
    // المبيعات (area 2).
    id: "sales",
    heading: "shell.nav.area.sales",
    entries: [
      // RT-587 (spec 012 FR-012, OD-556-3): sales search and sale detail.
      { label: "sales.nav.label", to: "/sales", icon: "sale", canRead: canReadSales },
      {
        label: "shell.nav.shiftCloses",
        to: "/shift-closes",
        icon: "cash",
        canRead: canReadShiftCloses,
      },
      // RT-821 / RT-1020 / RT-1054: the daily and by-store reports live under
      // /reports, so the sidebar omits them; navigator-only so Ctrl K finds
      // them by name. Same sales gate as /sales.
      {
        label: "salesDaily.title",
        to: "/sales-daily",
        icon: "sale",
        canRead: canReadSales,
        navigatorOnly: true,
      },
      {
        label: "reports.item.byStore.title",
        to: "/sales-by-store",
        icon: "sale",
        canRead: canReadSales,
        navigatorOnly: true,
      },
    ],
  },
  {
    // الأصناف (area 3).
    id: "items",
    heading: "shell.nav.area.items",
    entries: [
      // RT-765 (RT-752 AC 2): the catalog items; their child routes keep it selected.
      {
        label: "catalog.nav.label",
        to: "/catalog/products",
        icon: "product",
        canRead: canReadCatalog,
      },
      // RT-1509: the import wizard opens from the catalog list, so the sidebar
      // omits it; navigator-only so Ctrl K finds it. Owner / tenant_admin only.
      {
        label: "catalogImport.nav.link",
        to: "/catalog/import",
        icon: "product",
        canRead: canImportCatalog,
        navigatorOnly: true,
      },
      {
        label: "shell.nav.unknownItems",
        to: "/unknown-items",
        icon: "unknownItem",
        canRead: canReadUnknownItems,
      },
      // RT-1338: the flat brands that classify the items (and that offers can target).
      { label: "brands.nav.label", to: "/catalog/brands", icon: "product", canRead: canReadBrands },
    ],
  },
  {
    // المخزون (area 4).
    id: "stock",
    heading: "shell.nav.area.stock",
    entries: [
      // RT-728: the read-only movement ledger, locations and on-hand.
      {
        label: "inventory.nav.label",
        to: "/inventory",
        icon: "inventory",
        canRead: canReadInventory,
      },
      // RT-1693: suppliers, goods received, supplier invoices, payments and returns, one section
      // with local tabs. Owner / tenant_admin see all five; a store_manager sees suppliers,
      // receipts and returns (the contract's roles). Purchase posting is not live for any tenant
      // yet, so the sidebar omits it; navigator-only so Ctrl K finds it.
      {
        label: "purchasing.nav.label",
        to: "/purchasing",
        icon: "inventory",
        canRead: canUseStorePurchasing,
        navigatorOnly: true,
      },
      // RT-1601: redistribution proposals ship dark (shadow / live allowlists, RT-1600), so the
      // sidebar omits them; navigator-only so Ctrl K finds them. Owner / tenant_admin only.
      {
        label: "redistribution.nav.label",
        to: "/inventory/redistribution",
        icon: "inventory",
        canRead: canReadRedistribution,
        navigatorOnly: true,
      },
      // RT-455 (TR-1, TR-6): tracking holds and recalls, listed only once the
      // tenant's tracking summary says it has tracked products (967, 968) and
      // its tracked-selling switch is on (part 1, OD-T4).
      {
        label: "tracking.nav.label",
        to: "/tracking",
        icon: "inventory",
        canRead: (role, signals) =>
          showTrackingNav(role, signals.hasTrackedProducts, signals.trackedSellingOn),
      },
      {
        label: "shell.nav.stockDiscrepancies",
        to: "/stock-discrepancies",
        icon: "inventory",
        canRead: canReadStockDiscrepancies,
      },
    ],
  },
  {
    // التقارير (area 5). RT-1020: the reports index (the daily report, the review screens and
    // the proposed reports). Listed only for a role that can open one.
    id: "reports",
    heading: "shell.nav.area.reports",
    entries: [
      { label: "reports.nav.label", to: "/reports", icon: "audit", canRead: canOpenAnyReport },
      // RT-1835: lost demand has no classic screen; `/lost-demand` opens VNext Insights › Lost
      // demand and gates its card and view. Navigator-only, as the other reports the Insights
      // workspace lists. The contract's roles (owner, tenant_admin, store_manager).
      {
        label: "lostDemand.nav.label",
        to: "/lost-demand",
        icon: "audit",
        canRead: canReadLostDemand,
        navigatorOnly: true,
      },
      // RT-1838: cashier exceptions have no classic screen either; `/cashier-exceptions` opens VNext
      // Insights › Cashier exceptions and gates its card and view. Navigator-only. The contract's
      // roles (owner, tenant_admin, store_manager).
      {
        label: "cashierExceptions.nav.label",
        to: "/cashier-exceptions",
        icon: "audit",
        canRead: canReadCashierExceptions,
        navigatorOnly: true,
      },
      // RTV-144: cash differences per store have no classic screen; `/cash-differences` opens VNext
      // Insights › Cash differences and gates its card and view. Navigator-only. The contract's roles
      // (owner, tenant_admin, store_manager).
      {
        label: "cashDifferences.nav.label",
        to: "/cash-differences",
        icon: "audit",
        canRead: canReadCashDifferences,
        navigatorOnly: true,
      },
    ],
  },
  {
    // المحاسبة (area 6). RT-557 OD-2 (RT-560): ERP connection, its repair queue (RT-726) and
    // product reconciliation (RT-727). The audit log moved to Settings (§13.5). /posting-health
    // has no nav entry on main and is not added (§13.5 marks it needs verification).
    id: "accounting",
    heading: "shell.nav.area.accounting",
    entries: [
      {
        label: "erp.nav.label",
        to: "/erp-connection",
        icon: "connection",
        canRead: canReadErpStatus,
      },
      {
        label: "saleSync.nav.label",
        to: "/sales-needing-repair",
        icon: "sale",
        canRead: canUseSaleSyncOps,
      },
      // RT-1312: sales a till could not send, a separate queue from the ERP sync one above.
      {
        label: "saleQuarantine.nav.label",
        to: "/quarantined-sales",
        icon: "sale",
        canRead: canUseSaleSyncOps,
      },
      {
        label: "productRecon.nav.label",
        to: "/product-reconciliation",
        icon: "product",
        canRead: canUseProductReconciliation,
      },
    ],
  },
  {
    // الإعدادات (area 7). Stores and Operators are `always` on main, so a role that cannot open
    // Settings still has them here (route matrix finding 5); no gate changes. RT-1750: their
    // addresses redirect to VNext Stores & team, which also reads these entries as its gates.
    id: "settings",
    heading: "shell.nav.area.settings",
    entries: [
      { label: "shell.nav.stores", to: "/stores", icon: "store", canRead: always },
      { label: "shell.nav.operators", to: "/operators", icon: "people", canRead: always },
      // RT-371: the device registry, for the roles the RT-365 API lets read it (D10a: a store
      // manager keeps till management).
      { label: "devices.nav.label", to: "/devices", icon: "terminal", canRead: canReadDevices },
      // RT-372: pairing codes and the POS download live under Devices (VNext Stores & team since
      // RT-1750, which keeps these paths as its gates), so the sidebar omits them; navigator-only
      // so Ctrl K finds them.
      {
        label: "devices.list.pairingCodes",
        to: "/devices/pairing-codes",
        icon: "terminal",
        canRead: canReadDevices,
        navigatorOnly: true,
      },
      {
        label: "devices.download.title",
        to: "/devices/download-pos",
        icon: "terminal",
        canRead: canReadDevices,
        navigatorOnly: true,
      },
      {
        label: "shell.nav.audit",
        to: "/audit",
        icon: "audit",
        // RT-1720: Backend-Core answers 403 to a store-limited tenant admin; narrowing only.
        canRead: (role, signals) => canSeeSystemDetail(role) && signals.storeAccess !== "specific",
      },
      // RT-1704: the books cutover (opening balances) is served for lab and synthetic tenants only
      // (RT-1702 allowlist), so the sidebar omits it; navigator-only so Ctrl K finds it. Owner /
      // tenant_admin only.
      {
        label: "booksCutover.nav.label",
        to: "/books-cutover",
        icon: "audit",
        canRead: canReadBooksCutover,
        navigatorOnly: true,
      },
      // RF-7 (spec 016): the Settings destination, owner / tenant_admin only. RT-1750: `/settings`
      // and `/audit` open VNext Organization now; the entries stay because VNext gates its views
      // on these paths (orgLogic). The building glyph is shared with Tenants until a
      // dedicated settings glyph is vendored (no Fluent `settings` path lives
      // in the repo yet); the sidebar already reuses glyphs this way.
      { label: "settings.nav.label", to: "/settings", icon: "tenant", canRead: canOpenSettings },
    ],
  },
  {
    // Held back (see the note above): the destinations whose §13.5 placement is INVENTED. Same
    // entries, order, gates and heading as the Management group on main.
    id: "management",
    heading: "shell.nav.section.management",
    entries: [
      { label: "shell.nav.tenants", to: "/tenants", icon: "tenant", canRead: always },
      // RT-421: the 017 payer accounts, owner / tenant_admin only.
      { label: "payers.nav.label", to: "/payer-accounts", icon: "cash", canRead: canReadPayers },
      // RT-1109: promotional vouchers, owner / tenant_admin only (decision 2A).
      { label: "vouchers.nav.label", to: "/vouchers", icon: "cash", canRead: canReadVouchers },
      // RT-1338: automatic offers (RT-286): owner / tenant_admin manage, store_manager reads and pauses.
      { label: "offers.nav.label", to: "/offers", icon: "cash", canRead: canReadOffers },
    ],
  },
];

/**
 * The platform console's destinations (RT-780). RT-1329 adds the POS pilot page
 * here only.
 */
export const PLATFORM_NAV: readonly NavGroup[] = [
  {
    id: "platform",
    entries: [
      { label: "platform.nav.tenants", to: "/platform/tenants", icon: "tenant" },
      { label: "platform.nav.posPilot", to: "/platform/pos-pilot", icon: "terminal" },
    ],
  },
];

/** RT-1468: the platform directory, listed last in the tenant shell for a platform admin. */
const PLATFORM_RETURN: NavGroup = {
  id: "platform",
  heading: "shell.nav.section.platform",
  entries: [{ label: "platform.nav.tenants", to: "/platform/tenants", icon: "tenant" }],
};

/** Builds the groups, with or without the navigator-only destinations. */
function buildGroups(
  role: string | null | undefined,
  signals: NavSignals,
  includeNavigatorOnly: boolean,
): NavGroup[] {
  const groups = TENANT_NAV.map((group) => ({
    id: group.id,
    heading: group.heading,
    entries: group.entries
      .filter(
        (entry) => entry.canRead(role, signals) && (includeNavigatorOnly || !entry.navigatorOnly),
      )
      .map(({ canRead: _gate, navigatorOnly: _only, ...entry }) => entry),
  })).filter((group) => group.entries.length > 0);
  return signals.platformAdmin ? [...groups, PLATFORM_RETURN] : groups;
}

/** The tenant shell's groups for a role; a group left with no entry is dropped. */
export function tenantNav(role: string | null | undefined, signals: NavSignals = {}): NavGroup[] {
  return buildGroups(role, signals, false);
}

/**
 * The Ctrl K navigator's groups for a role: the sidebar's entries plus the
 * navigator-only destinations, in group order. The sidebar and drawer use
 * `tenantNav`; the navigator uses this, so a built screen the sidebar
 * deliberately omits is still findable by name.
 */
export function navigatorNav(
  role: string | null | undefined,
  signals: NavSignals = {},
): NavGroup[] {
  return buildGroups(role, signals, true);
}
