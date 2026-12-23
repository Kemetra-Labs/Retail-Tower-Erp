import { FORCE_CLOSED_ACTION, forceClosedRows, windowStart } from "@/attention/forceClosedLogic";
/**
 * RT-559 the Overview's reads (spec 009 §5.1–§5.2; P-5 is deferred, OD-009-3). Each uses an
 * operation that already exists in the generated client, through its existing
 * typed wrapper, and each is narrowed by the active store when one is selected
 * (§6.1): `store_id` on P-2 and P-3, only that store's row on P-1.
 *
 * Roles: the nav's own helpers skip the two reads the API is known to refuse
 * (stock discrepancies, shift closes); everything else asks the backend, and a
 * 403/404 omits the panel (§6.2).
 */
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { listAuditEvents } from "@/lib/client";
import { getCountSessionsSetting } from "@/lib/count-session-queries";
import { consoleListShiftCloses } from "@/lib/shift-close-queries";
import {
  type SnapshotStatusCode,
  type StoreNegativeOnHandSummary,
  listErpnextNegativeOnHandStores,
} from "@/lib/stock-discrepancy-queries";
import { listUnknownItems } from "@/lib/unknown-items-queries";
import { useStoreList } from "@/lib/useStoreList";
import { canReadShiftCloses } from "@/shift-closes/shiftCloseLogic";
import { canReadStockDiscrepancies, statusView } from "@/stock-core/stockDiscrepancyLogic";
import { type PageCount, pageCount, shiftAttention } from "./overviewLogic";
import {
  type ApiResult,
  type OverviewScope,
  type PanelGate,
  type PanelRead,
  type PanelState,
  itemsOf,
  overviewKey,
  readResult,
  usePanelQuery,
} from "./usePanelQuery";

export type OverviewSession = OverviewScope;

/** Active tenant, active store and role, from RF-1's provider. */
export function useOverviewSession(): OverviewSession {
  const { context } = useActiveContextValue();
  return {
    tenantId: context?.active_tenant?.id ?? null,
    activeStoreId: context?.active_store?.id ?? null,
    role: roleCodeOf(context),
  };
}

export function storeQuery(scope: OverviewScope): { store_id?: string } {
  return scope.activeStoreId ? { store_id: scope.activeStoreId } : {};
}

export function roleGate(allowed: boolean): PanelGate {
  return allowed ? "run" : "skip";
}

/** One page's count, from a body whose cursor field is `cursorField`. */
function countOf(cursorField: "nextCursor" | "next_cursor") {
  return (data: unknown): PageCount | undefined => {
    const items = itemsOf(data);
    if (!items) return undefined;
    const cursor = (data as Record<string, unknown>)[cursorField];
    return pageCount(items.length, typeof cursor === "string" ? cursor : null);
  };
}

// --- P-1 Stock discrepancies --------------------------------------------------------

export interface StockPanel {
  stores: StoreNegativeOnHandSummary[];
  /** The page cap was reached before the last page: some stores are not listed. */
  truncated: boolean;
  /**
   * RTV-39: every store the member can read was seen and none has an ERPNext warehouse, so ERPNext
   * stock is not set up. False while that is not proven.
   */
  noneMapped: boolean;
}

/** A bound on the store walk; one page already holds 50 stores. */
const MAX_STORE_PAGES = 20;

type StoresPage = { items: StoreNegativeOnHandSummary[]; nextCursor?: string | null };

/**
 * A summary the ledger can render: a store and a snapshot status the stock
 * screen's own vocabulary (`statusView`) knows.
 */
function isSummary(item: unknown): item is StoreNegativeOnHandSummary {
  const summary = item as Partial<StoreNegativeOnHandSummary> | null;
  const status = summary?.snapshot?.status;
  // `statusView` has no entry (so no `labelKey`) for a status outside the contract.
  const known =
    typeof status === "string" && statusView(status as SnapshotStatusCode)?.labelKey !== undefined;
  return typeof summary?.storeId === "string" && known;
}

/** A page whose every item is a renderable summary; anything else is malformed. */
function storesPage(data: unknown): StoresPage | undefined {
  const items = itemsOf(data);
  return items?.every(isSummary) ? (data as StoresPage) : undefined;
}

type WalkEnd = "more" | "last" | "cap";

function readyStores(
  stores: StoreNegativeOnHandSummary[],
  facts: Pick<StockPanel, "truncated" | "noneMapped">,
): PanelRead<StockPanel> {
  return { kind: "ready", data: { stores, ...facts } };
}

const isMapped = (s: StoreNegativeOnHandSummary): boolean =>
  s.snapshot.status !== "no_warehouse_mapping";

/**
 * What the stores read so far prove, or null to keep walking. With an active
 * store: its row once found, omitted if the walk ends without it. Tenant-wide:
 * every store, flagged as truncated when the page cap stopped the walk.
 */
function walkOutcome(
  stores: StoreNegativeOnHandSummary[],
  activeStoreId: string | null,
  end: WalkEnd,
): PanelRead<StockPanel> | null {
  const noneMapped = end === "last" && stores.length > 0 && !stores.some(isMapped);
  if (!activeStoreId) {
    return end === "more" ? null : readyStores(stores, { truncated: end === "cap", noneMapped });
  }
  const found = stores.filter((s) => s.storeId === activeStoreId);
  if (found.length > 0) return readyStores(found, { truncated: false, noneMapped });
  return end === "more" ? null : { kind: "hidden" };
}

/**
 * The one walk §5.2 allows: following `nextCursor` to list stores (each count is
 * per store, so nothing is summed across pages). `proveMapping` (Today, RTV-39): a found active
 * store with no warehouse does not end the walk until another store has one or the list ends; a
 * later page that fails leaves the row found, with nothing proven about the other stores.
 */
async function readStockStores(
  activeStoreId: string | null,
  proveMapping: boolean,
): Promise<PanelRead<StockPanel>> {
  let found: PanelRead<StockPanel> | null = null;
  const stores: StoreNegativeOnHandSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_STORE_PAGES; page++) {
    const read = readResult(await listErpnextNegativeOnHandStores({ cursor }), storesPage);
    if (read.kind !== "ready") return found ?? read;
    stores.push(...read.data.items);
    cursor = read.data.nextCursor ?? undefined;
    const outcome = walkOutcome(stores, activeStoreId, cursor ? "more" : "last");
    if (outcome && !(proveMapping && cursor && !stores.some(isMapped))) return outcome;
    found = outcome;
  }
  return walkOutcome(stores, activeStoreId, "cap") ?? { kind: "hidden" };
}

export function useStockPanel(
  session: OverviewSession,
  proveMapping = false,
): PanelState<StockPanel> {
  return usePanelQuery({
    key: overviewKey(proveMapping ? "today-stock" : "stock", session),
    gate: roleGate(canReadStockDiscrepancies(session.role)),
    read: () => readStockStores(session.activeStoreId, proveMapping),
  });
}

// --- P-2 Shift-close variances (OD-009-2) -------------------------------------------

export interface ShiftPanel {
  state: PanelState<PageCount>;
  /** The destination with the same filters, known before the read lands. */
  href: string;
}

/**
 * The active store's zone, from the same roster the destination reads
 * (`useStoreDirectory` over RF-2's store list) with the same UTC fallback, so
 * row and list match. Read only when a store is active, and a roster that is
 * not a list reads as no zone: the landing page must never fail on it.
 */
export function useActiveStoreZone(session: OverviewSession): { timeZone: string; ready: boolean } {
  const storeId = session.activeStoreId;
  const { result, isLoading } = useStoreList(storeId ? session.tenantId : null);
  const rows = result?.kind === "rows" && Array.isArray(result.rows) ? result.rows : [];
  const zone = rows.find((store) => store.id === storeId)?.timezone;
  return { timeZone: zone ?? "UTC", ready: !storeId || !isLoading };
}

/**
 * `nowMs` is the Overview's last load or refresh, so a Refresh after the store's
 * midnight moves the window (and its link) to the new day.
 */
export function useShiftPanel(session: OverviewSession, nowMs: number): ShiftPanel {
  const { timeZone, ready } = useActiveStoreZone(session);
  const storeId = session.activeStoreId;
  const attention = shiftAttention({ storeId, timeZone, nowMs });
  const allowed = canReadShiftCloses(session.role);
  const state = usePanelQuery({
    key: [...overviewKey("shift", session), attention.query],
    gate: allowed && !ready ? "wait" : roleGate(allowed),
    read: async () =>
      readResult(await consoleListShiftCloses(attention.query), countOf("nextCursor")),
  });
  return { state, href: attention.href };
}

// --- P-3 Unknown items (P-4 withdrawn, RT-421) ---------------------------------------

/** A one-page count panel every role may ask for (the backend decides). */
function useCountPanel(
  panel: string,
  session: OverviewSession,
  list: () => Promise<ApiResult>,
  cursorField: "nextCursor" | "next_cursor",
): PanelState<PageCount> {
  return usePanelQuery({
    key: overviewKey(panel, session),
    gate: "run",
    read: async () => readResult(await list(), countOf(cursorField)),
  });
}

export function useUnknownItemsPanel(session: OverviewSession): PanelState<PageCount> {
  const list = () => listUnknownItems({ status: "pending", ...storeQuery(session) });
  return useCountPanel("unknown-items", session, list as () => Promise<ApiResult>, "next_cursor");
}

// --- RT-1440: shifts closed without a count, and count-activation blockers ------------

/** One page's count of real force-close rows (a replay or a malformed item is not a close), with the page's cursor. */
function forceClosedCountOf(data: unknown): PageCount | undefined {
  const items = itemsOf(data);
  if (!items) return undefined;
  const cursor = (data as Record<string, unknown>).next_cursor;
  return pageCount(forceClosedRows(items).length, typeof cursor === "string" ? cursor : null);
}

/**
 * Shifts closed without a count in the last 30 days (RT-1437 A1, Health). The count is read from
 * the audit search (`shift.force_closed`, both channels), one page of at most 200: more than that
 * reads "or more". The server decides who may read the audit log; a refusal omits the row.
 */
export function useForceClosedPanel(
  session: OverviewSession,
  nowMs: number,
): PanelState<PageCount> {
  return usePanelQuery({
    key: overviewKey("force-closed", session),
    gate: "run",
    read: async () =>
      readResult(
        (await listAuditEvents({
          action: FORCE_CLOSED_ACTION,
          from: windowStart(nowMs),
          limit: 200,
          ...storeQuery(session),
        })) as ApiResult,
        forceClosedCountOf,
      ),
  });
}

/** The unmet count-activation boundaries; nothing to show once the switch is on or for a role that cannot read them. */
function unmetCountOf(data: unknown): { enabled: boolean; unmet: number | null } | undefined {
  const d = data as { enabled?: unknown; unmetReadiness?: unknown } | undefined;
  if (typeof d?.enabled !== "boolean") return undefined;
  return {
    enabled: d.enabled,
    unmet: Array.isArray(d.unmetReadiness) ? d.unmetReadiness.length : null,
  };
}

/**
 * `allStores` (RT-1733, D4): the VNext Today row passes whether the caller's authority covers every
 * store. Backend-Core withholds readiness from a store-limited caller (RT-1730), so asking is
 * pointless; the legacy Overview passes nothing and keeps asking, as before.
 */
export function useReadinessPanel(
  session: OverviewSession,
  allStores = true,
): PanelState<PageCount> {
  const allowed = (session.role === "owner" || session.role === "tenant_admin") && allStores;
  return usePanelQuery({
    key: overviewKey("count-readiness", session),
    gate: roleGate(allowed),
    read: async () => {
      const read = readResult((await getCountSessionsSetting()) as ApiResult, unmetCountOf);
      if (read.kind !== "ready") return read;
      if (read.data.enabled || read.data.unmet === null) return { kind: "hidden" };
      return { kind: "ready", data: pageCount(read.data.unmet, null) };
    },
  });
}
