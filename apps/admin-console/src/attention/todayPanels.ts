/**
 * RT-1721 the reads the Today workspace adds to the shared attention reads (RT-1719 data map).
 * Every one is an existing generated-client operation through its typed wrapper, keyed under
 * `["overview", …]` with the tenant, store and role, read on load, scope change and Refresh only.
 *
 * - item-level variants of the variance, unknown-barcode and low-stock reads: the same operation
 *   as the legacy ledger, but they also keep which stores the page's rows name, for the per-store
 *   "issue types" column;
 * - the two readers the legacy Overview never made: the open-shifts summary and device health;
 * - the quarantined sales (sales a till could not send) and the system status (RTV-27: the whole
 *   body, for the ERPNext chip and the system rows of "Needs you").
 *
 * A 403/404 omits the element (`hidden`); a failure is an error with its request id, never zero.
 */
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { listAuditEvents } from "@/lib/client";
import { type DeviceHealthView, consoleListDeviceHealth } from "@/lib/device-health-queries";
import { consoleGetOpenShiftsSummary } from "@/lib/force-action-queries";
import { type LowStockItem, consoleListLowStock } from "@/lib/low-stock-queries";
import {
  type ReorderSuggestion,
  consoleListReorderSuggestions,
} from "@/lib/reorder-suggestions-queries";
import {
  buildReorderQuery,
  canReadReorderSuggestions,
  isZeroQuantity,
} from "@/lib/reorderSuggestionsLogic";
import { consoleListQuarantinedSales } from "@/lib/sale-quarantine-queries";
import { consoleListShiftCloses } from "@/lib/shift-close-queries";
import { type ConsoleSystemStatus, consoleGetSystemStatus } from "@/lib/system-status-queries";
import { listUnknownItems } from "@/lib/unknown-items-queries";
import { type UnusualResults, consoleListUnusualResults } from "@/lib/unusual-results-queries";
import { listWriteOffRequests } from "@/lib/write-off-queries";
import { canReadInventory } from "@/stock-core/inventoryReadLogic";
import { FORCE_CLOSED_ACTION, forceClosedRows, windowStart } from "./forceClosedLogic";
import {
  type StoreAccess,
  canOpenToday,
  canReadLowStock,
  canReadShiftCloses,
  openShiftsAllowed,
} from "./gates";
import { asLowStock, viewOf } from "./lowStockLogic";
import { type PageCount, pageCount, shiftAttention } from "./overviewLogic";
import {
  type OverviewSession,
  roleGate,
  storeQuery,
  useActiveStoreZone,
} from "./useOverviewPanels";
import {
  type ApiResult,
  type PanelGate,
  type PanelState,
  itemsOf,
  overviewKey,
  readResult,
  usePanelQuery,
} from "./usePanelQuery";

/** One page's count and the stores its rows name (unique, in first-seen order). */
export interface Found {
  count: PageCount;
  storeIds: readonly string[];
  /** The first rows of the page as the server sent them, for the record panel's first records. */
  sample: readonly Record<string, unknown>[];
  /** The count is known but not every store behind it is named in `storeIds` (a capped list). */
  partial?: boolean;
}

const SAMPLE = 3;

function sampleOf(items: readonly unknown[]): Record<string, unknown>[] {
  return items
    .filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null)
    .slice(0, SAMPLE);
}

function foundOf(
  cursorField: "nextCursor" | "next_cursor",
  storeKey: string,
): (data: unknown) => Found | undefined {
  return (data) => {
    const items = itemsOf(data);
    if (!items) return undefined;
    const cursor = (data as Record<string, unknown>)[cursorField];
    const ids = items
      .map((i) => (i as Record<string, unknown> | null)?.[storeKey])
      .filter((v): v is string => typeof v === "string");
    return {
      count: pageCount(items.length, typeof cursor === "string" ? cursor : null),
      storeIds: [...new Set(ids)],
      sample: sampleOf(items),
    };
  };
}

// --- Needs you: item-level variants of the shared reads ----------------------------------

export interface FoundPanel {
  state: PanelState<Found>;
  /** The destination with the same filters, known before the read lands. */
  href: string;
}

/** Shifts closed with a cash variance in the last 7 days (the legacy P-2 window). */
export function useVarianceFound(session: OverviewSession, nowMs: number): FoundPanel {
  const { timeZone, ready } = useActiveStoreZone(session);
  const attention = shiftAttention({ storeId: session.activeStoreId, timeZone, nowMs });
  const allowed = canReadShiftCloses(session.role);
  const state = usePanelQuery({
    key: [...overviewKey("today-variance", session), attention.query],
    gate: allowed && !ready ? "wait" : roleGate(allowed),
    read: async () =>
      readResult(await consoleListShiftCloses(attention.query), foundOf("nextCursor", "storeId")),
  });
  return { state, href: attention.href };
}

/**
 * RTV-82: one record per finding, the store's facts beside the server's figures. The count is of
 * stores; a capped list reads "at least".
 */
export function unusualFoundOf(data: unknown): Found | undefined {
  const body = data as Partial<UnusualResults> | undefined;
  if (!Array.isArray(body?.stores)) return undefined;
  const records = body.stores.flatMap(({ findings, ...store }) =>
    findings.map((finding) => ({ ...store, ...finding })),
  );
  return {
    count: pageCount(body.stores.length, body.truncated ? "more" : null),
    storeIds: body.stores.map((s) => s.storeRef),
    sample: sampleOf(records),
  };
}

export function useUnusualFound(session: OverviewSession): PanelState<Found> {
  return usePanelQuery({
    key: overviewKey("today-unusual", session),
    gate: roleGate(canOpenToday(session.role)),
    read: async () => {
      const store_id = session.activeStoreId ?? undefined;
      return readResult(
        await consoleListUnusualResults(store_id ? { store_id } : {}),
        unusualFoundOf,
      );
    },
  });
}

export function useUnknownFound(session: OverviewSession): PanelState<Found> {
  return usePanelQuery({
    key: overviewKey("today-unknown", session),
    gate: roleGate(canOpenToday(session.role)),
    read: async () =>
      readResult(
        (await listUnknownItems({ status: "pending", ...storeQuery(session) })) as ApiResult,
        foundOf("next_cursor", "store_id"),
      ),
  });
}

export interface LowStockFound extends Found {
  /** Critical items on the page (the band the server assigned). */
  critical: number;
  /**
   * RT-1810 R1: false when no pair has a resolved reorder level (`viewOf` "unconfigured"). Nothing
   * is assessed then, so the count is neither 0 nor unknown: the reader is not set up.
   */
  configured: boolean;
}

export function lowStockFoundOf(data: unknown): LowStockFound | undefined {
  const list = asLowStock(data);
  if (!list) return undefined;
  const items: LowStockItem[] = list.items;
  const view = viewOf(list);
  // Zero is "nothing is low" only for a configured, fully assessed list; otherwise it is not proven.
  const count: PageCount =
    view.kind === "list"
      ? { kind: "exact", count: list.belowReorderCount }
      : view.kind === "none"
        ? { kind: "none" }
        : { kind: "unproven" };
  return {
    // The list is capped at `limit`; the server's own totals say how many are low (not items.length).
    count,
    storeIds: [...new Set(items.map((i) => i.storeId))],
    sample: sampleOf(items),
    critical: list.criticalCount,
    configured: view.kind !== "unconfigured",
    partial: list.belowReorderCount > items.length,
  };
}

export function useLowStockFound(session: OverviewSession): PanelState<LowStockFound> {
  return usePanelQuery({
    key: overviewKey("today-low-stock", session),
    gate: roleGate(canReadLowStock(session.role)),
    read: async () => readResult(await consoleListLowStock(storeQuery(session)), lowStockFoundOf),
  });
}

/**
 * RTV-39: "soon" on Today, in days of cover. A starting choice (the business's own delivery times
 * are not recorded anywhere); the row opens Stock › Reorder at the same target.
 */
export const RUNOUT_DAYS = 7;

/** The contract's largest page: the list is served shortest cover first. */
const REORDER_PAGE = 100;

export interface RunoutFound extends Found {
  /**
   * False when no item on the page has a stock record. Items without one are listed last, so none
   * has a level to judge: stock is not kept here, and there is nothing to say.
   */
  configured: boolean;
}

/**
 * The server could not measure this item: no stock level, a stock figure it does not trust (RTV-61),
 * or no usable sales (a store with no covered day yet, or sales in another unit). Never read as
 * fine, unless it is already short.
 */
const isUnjudged = (r: ReorderSuggestion): boolean =>
  r.coverState === "unknown" || (!isShort(r) && (r.coveredDays === 0 || r.unitMismatchLines > 0));

const isShort = (r: ReorderSuggestion): boolean =>
  r.coverState === "ok" && r.daysOfCover !== null && Number(r.daysOfCover) < RUNOUT_DAYS;

/**
 * The list has moved on from the short items. After them come those that last longer, those that
 * did not sell, and those with no stock record or one below zero, whatever their trust.
 */
const isPastShort = (r: ReorderSuggestion): boolean =>
  r.coverState === "unknown"
    ? r.sellableOnHand === null || Number(r.sellableOnHand) < 0
    : !isShort(r);

/**
 * The items that will run out within `RUNOUT_DAYS`, by the server's own figures: its cover is
 * shorter, and at that target it still suggests a reorder (so incoming stock does not cover it).
 * The order is by the recorded cover, so a page that reaches a row past the limit has listed every
 * short item (cover is served to one decimal, so 6.95 reads as 7.0 and is left out). A row whose
 * figure is not trusted keeps its place but not its cover, so it proves nothing about the page.
 * What the page leaves out can only be unmeasured: its own note says those are not judged, because
 * past 100 items a row for them would never go away.
 */
export function runoutFoundOf(data: unknown): RunoutFound | undefined {
  const list = data as { rows?: unknown; nextCursor?: unknown } | undefined;
  if (!Array.isArray(list?.rows)) return undefined;
  const rows = (list.rows as ReorderSuggestion[]).filter((r) => r.storeStatus === "active");
  const more = typeof list.nextCursor === "string";
  const hits = rows.filter(
    (r) => isShort(r) && r.suggestedQuantity !== null && !isZeroQuantity(r.suggestedQuantity),
  );
  // Any row counts here, an inactive store's too: the order is over all of them.
  const cut = more && !(list.rows as ReorderSuggestion[]).some(isPastShort);
  const unjudged = rows.some(isUnjudged);
  const open = cut || (hits.length === 0 && unjudged);
  return {
    count: pageCount(hits.length, open ? "more" : null),
    storeIds: [...new Set(hits.map((r) => r.storeId))],
    sample: sampleOf(hits),
    partial: cut || unjudged,
    configured: rows.length === 0 || rows.some((r) => r.sellableOnHand !== null),
  };
}

/** Items running out soon: one page of the reorder read, on load, scope change and Refresh only. */
export function useRunoutFound(session: OverviewSession): PanelState<RunoutFound> {
  return usePanelQuery({
    key: overviewKey("today-runout", session),
    gate: roleGate(canReadReorderSuggestions(session.role)),
    read: async () =>
      readResult(
        await consoleListReorderSuggestions({
          ...buildReorderQuery(RUNOUT_DAYS, session.activeStoreId),
          limit: REORDER_PAGE,
        }),
        runoutFoundOf,
      ),
  });
}

/** Sales a till could not send: the quarantine queue (`open`), owner and tenant admin. */
export function useQuarantineFound(session: OverviewSession): PanelState<Found> {
  return usePanelQuery({
    key: overviewKey("today-quarantine", session),
    gate: roleGate(canSeeSystemDetail(session.role)),
    read: async () =>
      readResult(
        await consoleListQuarantinedSales({ state: "open", ...storeQuery(session) }),
        foundOf("nextCursor", "storeId"),
      ),
  });
}

/**
 * Shifts force-closed without a cash count, from the audit search. RT-1720: the audit read has no
 * server-side store-access narrowing yet, so it is NOT called for any role while
 * `FORCE_CLOSED_AUDIT_READ_ENABLED` (queue.ts) is false; the hook then answers `hidden` without a
 * request and the row is omitted.
 */
export function useForceClosedFound(
  session: OverviewSession,
  nowMs: number,
  enabled: boolean,
): PanelState<Found> {
  return usePanelQuery({
    key: overviewKey("today-force-closed", session),
    gate: roleGate(enabled && canSeeSystemDetail(session.role)),
    read: async () =>
      readResult(
        (await listAuditEvents({
          action: FORCE_CLOSED_ACTION,
          from: windowStart(nowMs),
          limit: 200,
          ...storeQuery(session),
        })) as ApiResult,
        (data) => {
          const items = itemsOf(data);
          if (!items) return undefined;
          const rows = forceClosedRows(items);
          const cursor = (data as Record<string, unknown>).next_cursor;
          return {
            count: pageCount(rows.length, typeof cursor === "string" ? cursor : null),
            storeIds: [...new Set(rows.map((r) => r.storeId).filter((v): v is string => !!v))],
            sample: sampleOf(rows as unknown as unknown[]),
          };
        },
      ),
  });
}

// --- New readers -------------------------------------------------------------------------

export interface OpenShiftsToday {
  /** Stores with at least one open shift, with their counts. */
  stores: { storeId: string; open: number; stuck: number }[];
  open: number;
  /**
   * RTV-27: open longer than the threshold with nobody signed in (`eligibleShiftCount`, what a
   * Console force close would accept). Never `staleShiftCount`: that counts live shifts too.
   */
  stuck: number;
  /** The server's threshold, interpolated in copy; never typed. */
  staleThresholdMinutes: number;
  /** A cap left something out: the counts are lower bounds. */
  truncated: boolean;
}

const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

export function openShiftsOf(data: unknown): OpenShiftsToday | undefined {
  const d = data as Record<string, unknown> | null | undefined;
  const open = count(d?.openShiftCount);
  const stuck = count(d?.eligibleShiftCount);
  const threshold = count(d?.staleThresholdMinutes);
  if (!Array.isArray(d?.stores) || open === undefined || stuck === undefined) return undefined;
  if (threshold === undefined || typeof d.truncated !== "boolean") return undefined;
  const stores: OpenShiftsToday["stores"] = [];
  for (const s of d.stores as Record<string, unknown>[]) {
    const o = count(s?.openShiftCount);
    const st = count(s?.eligibleShiftCount);
    if (typeof s?.storeId !== "string" || o === undefined || st === undefined) return undefined;
    stores.push({ storeId: s.storeId, open: o, stuck: st });
  }
  return { stores, open, stuck, staleThresholdMinutes: threshold, truncated: d.truncated };
}

/** Tenant-wide; the scope narrows it on the client. Not called unless the gate passes. */
export function useOpenShifts(
  session: OverviewSession,
  access: StoreAccess,
): PanelState<OpenShiftsToday> {
  return usePanelQuery({
    key: [...overviewKey("today-open-shifts", session), access ?? "unknown"],
    gate: roleGate(openShiftsAllowed(session.role, access)),
    read: async () => readResult(await consoleGetOpenShiftsSummary(), openShiftsOf),
  });
}

export interface DevicesToday {
  devices: DeviceHealthView[];
  /** A further page exists: the figures read "at least". */
  more: boolean;
}

function devicesOf(data: unknown): DevicesToday | undefined {
  const items = itemsOf(data);
  if (!items) return undefined;
  const well = items.every((d) => typeof (d as DeviceHealthView | null)?.deviceId === "string");
  if (!well) return undefined;
  const cursor = (data as { nextCursor?: unknown }).nextCursor;
  return {
    devices: items as DeviceHealthView[],
    more: typeof cursor === "string",
  };
}

/** The API maximum: "no silent till" is proven only when every till fits on the page (RTV-27). */
const DEVICE_PAGE = 200;

/** One page of active tills' health; owner, tenant admin and store manager (the API's roles). */
export function useDeviceHealth(
  session: OverviewSession,
  allowed: boolean,
): PanelState<DevicesToday> {
  return usePanelQuery({
    key: overviewKey("today-device-health", session),
    gate: roleGate(allowed),
    read: async () =>
      readResult(
        await consoleListDeviceHealth({
          trust_state: "active",
          page_size: DEVICE_PAGE,
          ...storeQuery(session),
        }),
        devicesOf,
      ),
  });
}

function systemStatusOf(data: unknown): ConsoleSystemStatus | undefined {
  const body = data as ConsoleSystemStatus | undefined;
  return typeof body?.components === "object" && body.components !== null ? body : undefined;
}

export const systemStatusKey = (session: OverviewSession): readonly unknown[] =>
  overviewKey("today-system-status", session);

/** The tenant's system status (system detail: owner and tenant admin; others never call it). */
export function useSystemStatus(session: OverviewSession): PanelState<ConsoleSystemStatus> {
  const gate: PanelGate = roleGate(canSeeSystemDetail(session.role));
  return usePanelQuery({
    key: systemStatusKey(session),
    gate,
    read: async () => readResult(await consoleGetSystemStatus(), systemStatusOf),
  });
}

// --- RTV-30: write-off requests ------------------------------------------------------------

export interface WriteOffsFound extends Found {
  blocked: number;
  oldestAt: string | null;
  /** The caller's own requests that expired without a decision. */
  ownExpired: number;
  /** The one store the read was made for, when a store is chosen. */
  readStoreId?: string;
}

/** A body without the four counts is the server's failure, never "nothing waiting". */
function writeOffsOf(data: unknown): WriteOffsFound | undefined {
  const items = itemsOf(data);
  const body = data as Record<string, unknown> | undefined;
  const { waitingCount, blockedCount, ownExpiredCount, oldestWaitingAt } = body ?? {};
  if (!items || typeof waitingCount !== "number") return undefined;
  if (typeof blockedCount !== "number" || typeof ownExpiredCount !== "number") return undefined;
  if (oldestWaitingAt !== null && typeof oldestWaitingAt !== "string") return undefined;
  const ids = items.map((i) => (i as { storeId?: unknown } | null)?.storeId);
  return {
    count: pageCount(waitingCount, null),
    storeIds: [...new Set(ids.filter((v): v is string => typeof v === "string"))],
    sample: sampleOf(items),
    partial: waitingCount > items.length,
    blocked: blockedCount,
    oldestAt: oldestWaitingAt,
    ownExpired: ownExpiredCount,
  };
}

export function useWriteOffsFound(session: OverviewSession): PanelState<WriteOffsFound> {
  return usePanelQuery({
    key: overviewKey("today-writeoffs", session),
    gate: roleGate(canReadInventory(session.role)),
    read: async () => {
      const store = session.activeStoreId ? { storeId: session.activeStoreId } : {};
      const res = await listWriteOffRequests({ state: "pending", ...store });
      return readResult(res, (data) => {
        const found = writeOffsOf(data);
        return found && { ...found, readStoreId: session.activeStoreId ?? undefined };
      });
    },
  });
}
