import { canOpenToday, canReadDevices, canSeeSystemDetail } from "@/attention/gates";
import { statusView } from "@/attention/gates";
import { pageCount } from "@/attention/overviewLogic";
import {
  type DevicesToday,
  type Found,
  type OpenShiftsToday,
  systemStatusKey,
  useDeviceHealth,
  useForceClosedFound,
  useLowStockFound,
  useOpenShifts,
  useQuarantineFound,
  useRunoutFound,
  useSystemStatus,
  useUnknownFound,
  useUnusualFound,
  useVarianceFound,
  useWriteOffsFound,
} from "@/attention/todayPanels";
import { useGlanceSummary, useRecentSales } from "@/attention/useGlancePanels";
import {
  type OverviewSession,
  type StockPanel,
  useOverviewSession,
  useReadinessPanel,
  useStockPanel,
} from "@/attention/useOverviewPanels";
import { OVERVIEW_KEY, type PanelState } from "@/attention/usePanelQuery";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
/**
 * RT-1721 the Today page's reads, composed from the shared attention reads (D2) and the Today
 * readers. One session key (tenant, store, role), one refresh clock: reads run on load, scope
 * change and Refresh only, never on a timer (NG-7). Each source answers in its own state, so a
 * failed read never takes the page down and never reads as zero.
 */
import type { SalesSummary } from "@/lib/sales-summary-queries";
import { type StatusState, statusView as systemView } from "@/lib/systemStatusLogic";
import { isApproverRole } from "@/stock-core/writeOffLogic";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useStoreAccess } from "../useStoreAccess";
import { type StoreFigures, type TodayFigures, storeFigures, todayFromSummary } from "./figures";
import {
  type Ctx,
  FORCE_CLOSED_AUDIT_READ_ENABLED,
  type Reading,
  type Readings,
  type SourceId,
  readinessAudience,
} from "./queue";
import { systemReadings } from "./system";
import { writeOffReadings } from "./writeOffs";

/** A panel state as a queue reading, through `map` for a ready answer. */
function readingOf<T>(
  state: PanelState<T>,
  map: (data: T) => {
    count: ReturnType<typeof pageCount>;
    storeIds: readonly string[];
    partial?: boolean;
  },
): Reading {
  switch (state.status) {
    case "loading":
    case "hidden":
      return { status: state.status };
    case "error":
      return { status: "error", requestId: state.requestId, retry: state.retry };
    case "ready":
      return { status: "ready", ...map(state.data) };
  }
}

const foundMap = (f: Found) => ({ count: f.count, storeIds: f.storeIds, partial: f.partial });

/**
 * RT-1810 R1 (DESIGN.md §13.7.3): the reorder row exists only when reorder levels are configured,
 * and (RTV-39) the running-out row only when the business keeps stock records.
 * Not configured leaves the row out (Stock › Low stock says what to set up); nothing judgeable
 * stays an unknown dash; loading, hidden and a failed read keep their own states.
 */
export function lowReadingOf(state: PanelState<Found & { configured: boolean }>): Reading {
  if (state.status === "ready" && !state.data.configured) return { status: "hidden" };
  return readingOf(state, foundMap);
}

function postingFound(summary: SalesSummary): {
  count: ReturnType<typeof pageCount>;
  storeIds: string[];
} {
  const failedBy = summary.stores.filter((s) => s.rangeTotals.erpPosting.failed > 0);
  const total = failedBy.reduce((a, s) => a + s.rangeTotals.erpPosting.failed, 0);
  // `pageCount` says "at least" while a further page of stores exists.
  return {
    count: pageCount(total, summary.nextCursor),
    storeIds: failedBy.map((s) => s.storeRef),
  };
}

export function openShiftsFound(os: OpenShiftsToday, storeId: string | null) {
  const stores = storeId ? os.stores.filter((s) => s.storeId === storeId) : os.stores;
  const stuck = stores.reduce((a, s) => a + s.stuck, 0);
  return {
    count: pageCount(stuck, os.truncated ? "more" : null),
    storeIds: stores.filter((s) => s.stuck > 0).map((s) => s.storeId),
  };
}

/**
 * RTV-27: tills that have sent nothing for over a day (`offline`), with the stores they belong to.
 * The read is one page: with a further page, "none on this page" is not proven, never clear.
 */
export function tillsFound(d: DevicesToday): Found {
  const silent = d.devices.filter((t) => t.liveness === "offline");
  return {
    count: pageCount(silent.length, d.more ? "more" : null),
    storeIds: [...new Set(silent.map((t) => t.storeId))],
    sample: silent.slice(0, 3) as unknown as Record<string, unknown>[],
  };
}

function stockFound(
  stores: { storeId: string; negativeItemCount?: number | null; snapshot: { status: string } }[],
) {
  const usable = stores.filter((s) => statusView(s.snapshot.status as never).hasSnapshot);
  const hits = usable.filter((s) => (s.negativeItemCount ?? 0) > 0);
  // A store with no usable snapshot is UNKNOWN, never a difference and never clear: with no proven
  // hit the reading is "not proven", with some it is "at least".
  const unknown = usable.length < stores.length;
  const count =
    hits.length === 0
      ? unknown
        ? ({ kind: "unproven" } as const)
        : pageCount(0, null)
      : pageCount(hits.length, unknown ? "more" : null);
  return { count, storeIds: hits.map((s) => s.storeId) };
}

/**
 * RTV-39: no row when no store has an ERPNext warehouse (a setup state, like reorder levels). Only
 * a member of every store can prove that: the server lists the others just their own stores.
 */
export function stockReadingOf(state: PanelState<StockPanel>, access: Ctx["access"]): Reading {
  if (state.status === "ready" && state.data.noneMapped && access === "all")
    return { status: "hidden" };
  return readingOf(state, (s) => {
    const f = stockFound(s.stores);
    if (!s.truncated || f.count.kind === "unproven") return f;
    const n = f.count.kind === "none" ? 0 : f.count.count;
    return { ...f, count: pageCount(n, "more") };
  });
}

export interface TodayReads {
  session: OverviewSession;
  ctx: Ctx;
  audience: boolean;
  single: boolean;
  /** The time of the last load or Refresh, in epoch ms. */
  loadedAt: number;
  refresh: () => void;
  fetching: boolean;
  summary: PanelState<SalesSummary>;
  figures: TodayFigures | null;
  stores: StoreFigures[];
  readings: Readings;
  /** The raw found pages, for the record panel's first records. */
  found: Partial<Record<SourceId, Found>>;
  openShifts: PanelState<OpenShiftsToday>;
  devices: PanelState<DevicesToday>;
  recent: ReturnType<typeof useRecentSales>;
  /** The ERPNext connection chip in the page header; null until the status is read. */
  erp: StatusState | null;
  hrefs: { variance: string };
  showPosting: boolean;
}

export function useTodayReads(): TodayReads {
  const qc = useQueryClient();
  const session = useOverviewSession();
  const access = useStoreAccess();
  const canDecide = isApproverRole(useActiveContextValue().context?.active_role_code);
  const ctx = useMemo<Ctx>(
    () => ({ role: session.role, access, canDecide }),
    [session.role, access, canDecide],
  );

  const [clock, setClock] = useState(() => ({ value: Date.now(), tick: 0 }));
  useEffect(() => {
    if (clock.tick === 0) return;
    void qc.refetchQueries({ queryKey: OVERVIEW_KEY, type: "active" }, { cancelRefetch: false });
  }, [qc, clock.tick]);
  const refresh = () => setClock((s) => ({ value: Date.now(), tick: s.tick + 1 }));
  const nowMs = clock.value;
  const fetching = useIsFetching({ queryKey: OVERVIEW_KEY }) > 0;

  const summary = useGlanceSummary(session, nowMs);
  const variance = useVarianceFound(session, nowMs);
  const unknown = useUnknownFound(session);
  const low = useLowStockFound(session);
  const unusual = useUnusualFound(session);
  const runout = useRunoutFound(session);
  const quarantine = useQuarantineFound(session);
  const forced = useForceClosedFound(session, nowMs, FORCE_CLOSED_AUDIT_READ_ENABLED);
  const openShifts = useOpenShifts(session, access);
  const stock = useStockPanel(session, true);
  const devices = useDeviceHealth(session, canReadDevices(session.role));
  const recent = useRecentSales(session, nowMs);
  const system = useSystemStatus(session);
  const writeOffs = useWriteOffsFound(session);
  const recheck = () => void qc.refetchQueries({ queryKey: systemStatusKey(session) });
  // The readiness read is not made for a role the row is left out for (RT-1733, D4).
  const counts = useReadinessPanel(session, readinessAudience(ctx));

  const readings: Readings = {
    ...systemReadings(system, recheck),
    tills: readingOf(devices, (d) => foundMap(tillsFound(d))),
    ...writeOffReadings(writeOffs, nowMs),
    posting: canSeeSystemDetail(session.role)
      ? readingOf(summary, postingFound)
      : { status: "hidden" },
    quarantine: readingOf(quarantine, foundMap),
    stale: readingOf(openShifts, (os) => openShiftsFound(os, session.activeStoreId)),
    variance: readingOf(variance.state, foundMap),
    unknown: readingOf(unknown, foundMap),
    unusual: readingOf(unusual, foundMap),
    stockdiff: stockReadingOf(stock, access),
    forced: readingOf(forced, foundMap),
    runout: lowReadingOf(runout),
    low: lowReadingOf(low),
    // The panel is `hidden` while the switch is on, readiness is met or the read is refused.
    counts: readingOf(counts, (n) => ({ count: n, storeIds: [] })),
  };
  const found: Partial<Record<SourceId, Found>> = {};
  if (quarantine.status === "ready") found.quarantine = quarantine.data;
  if (writeOffs.status === "ready") found.writeoffs = writeOffs.data;
  if (variance.state.status === "ready") found.variance = variance.state.data;
  if (unknown.status === "ready") found.unknown = unknown.data;
  if (unusual.status === "ready") found.unusual = unusual.data;
  if (low.status === "ready") found.low = low.data;
  if (runout.status === "ready") found.runout = runout.data;
  if (devices.status === "ready") found.tills = tillsFound(devices.data);
  if (forced.status === "ready") found.forced = forced.data;

  const figures = summary.status === "ready" ? todayFromSummary(summary.data) : null;
  const stores = summary.status === "ready" ? summary.data.stores.map(storeFigures) : [];

  return {
    session,
    ctx,
    audience: canOpenToday(session.role),
    single: session.activeStoreId !== null,
    loadedAt: nowMs,
    refresh,
    fetching,
    summary,
    figures,
    stores,
    readings,
    found,
    openShifts,
    devices,
    recent,
    erp:
      system.status === "ready"
        ? (systemView(system.data).components.find((c) => c.id === "erpConnector")?.state ?? null)
        : null,
    hrefs: { variance: variance.href },
    showPosting: canSeeSystemDetail(session.role),
  };
}
