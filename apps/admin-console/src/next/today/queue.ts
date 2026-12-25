/**
 * RT-1721 the "Needs you" sources (RT-1719 data map): the client severity of each, who
 * may read it, who can fix it, the owning screen, and the pure rules that turn one read per source
 * into rows, tier chips, the all-clear state and the per-store "issue types". No React, no fetch.
 *
 * Rules the tests pin:
 *   - a source the role may not read, or whose read was refused, has no row at all (never zero);
 *   - a failed read keeps its row in its tier as "could not check", and the chip then reads "N+";
 *   - RTV-27: a system source (sales sync, ERPNext, transfers) is as urgent as the reason the server
 *     gave, and covers the whole business: it names no store, and no store is proven healthy by it;
 *   - "all clear" exists only when every read that was made succeeded and found nothing, so the
 *     queue, the tier chips, Failed, the store figures and the tills all come from one dataset;
 *   - the force-closed audit read stays off for every role until RT-1720 reports verified
 *     server-side store authorization: flip `FORCE_CLOSED_AUDIT_READ_ENABLED` then, with its test.
 */
import {
  type StoreAccess,
  canReadDevices,
  canReadLowStock,
  canReadShiftCloses,
  canReadStockDiscrepancies,
  canSeeSystemDetail,
  openShiftsAllowed,
} from "@/attention/gates";
import type { PageCount } from "@/attention/overviewLogic";
import { canReadReorderSuggestions } from "@/lib/reorderSuggestionsLogic";
import { canReadInventory } from "@/stock-core/inventoryReadLogic";

/**
 * RT-1720 gate. `GET /api/v1/audit/events` is role-only: the service never narrows by the member's
 * store access, so a store-limited tenant admin could read other stores' events. While this is
 * false Today does not call the audit read for any role and omits the "Force-closed shifts, 30
 * days" row and its "issue type". Enable only after RT-1720 reports verified server-side
 * authorization; the client narrowing by the member's stores then stays as defence in depth.
 */
export const FORCE_CLOSED_AUDIT_READ_ENABLED = false;

export type Tier = "crit" | "warn" | "info";
export type SourceId =
  | "system"
  | "salesync"
  | "repair"
  | "erp"
  | "posting"
  | "quarantine"
  | "stale"
  | "variance"
  | "unknown"
  | "stockdiff"
  | "transfers"
  | "tills"
  | "forced"
  | "runout"
  | "low"
  | "counts"
  | "writeoffs"
  | "writeoffsExpired"
  | "unusual";
export type Unit =
  | "sales"
  | "shifts"
  | "barcodes"
  | "stores"
  | "items"
  | "connections"
  | "transfers"
  | "records"
  | "tills"
  | "checks"
  | "requests";
/** The system-status reasons that need a person (RTV-27). */
export type SignalReason =
  | "queue_stalled"
  | "queue_behind"
  | "needs_repair"
  | "heartbeat_stale"
  | "some_instances_stale"
  | "erp_unreachable_reported"
  | "never_seen"
  | "transfers_delayed"
  | "postings_stuck"
  | "postings_need_attention";
type Period = "now" | "day" | "7d" | "30d";

/** Backend-Core serves the count-activation readiness only to an all-store owner or tenant admin (RT-1730, D4). */
export const readinessAudience = (c: Pick<Ctx, "role" | "access">): boolean =>
  (c.role === "owner" || c.role === "tenant_admin") && c.access === "all";

export interface Ctx {
  /** `roleCodeOf(context)`: a platform admin inside a tenant reads as owner. */
  role: string | null;
  access: StoreAccess;
  /** RTV-30: the caller's own role may approve. Platform staff read as owner but cannot. */
  canDecide?: boolean;
}

export interface SourceDef {
  id: SourceId;
  /** Where the row sits, unless its reading carries a `signal` that says otherwise. */
  tier: Tier;
  unit: Unit;
  period: Period;
  /** Who may see the row (the read is also gated where it is made). */
  canRead: (c: Ctx) => boolean;
  /** Who can act on it; everyone else sees it under "With someone else, view only". */
  canFix: (c: Ctx) => boolean;
}

const system = (c: Ctx): boolean => canSeeSystemDetail(c.role);
const anyRole = (c: Ctx): boolean =>
  c.role === "owner" || c.role === "tenant_admin" || c.role === "store_manager";

/** In display order within a tier. */
export const SOURCES: readonly SourceDef[] = [
  // RTV-27: first in their tier, because a broken connection explains the rows under it.
  { id: "system", tier: "warn", unit: "checks", period: "now", canRead: system, canFix: system },
  { id: "salesync", tier: "warn", unit: "sales", period: "now", canRead: system, canFix: system },
  { id: "repair", tier: "warn", unit: "sales", period: "now", canRead: system, canFix: system },
  { id: "erp", tier: "warn", unit: "connections", period: "now", canRead: system, canFix: system },
  { id: "posting", tier: "crit", unit: "sales", period: "30d", canRead: system, canFix: system },
  { id: "quarantine", tier: "crit", unit: "sales", period: "now", canRead: system, canFix: system },
  {
    id: "stale",
    tier: "crit",
    unit: "shifts",
    period: "now",
    canRead: (c) => openShiftsAllowed(c.role, c.access),
    canFix: system,
  },
  {
    id: "variance",
    tier: "warn",
    unit: "shifts",
    period: "7d",
    canRead: (c) => canReadShiftCloses(c.role),
    canFix: anyRole,
  },
  {
    id: "unknown",
    tier: "warn",
    unit: "barcodes",
    period: "now",
    canRead: anyRole,
    canFix: anyRole,
  },
  {
    id: "stockdiff",
    tier: "warn",
    unit: "stores",
    period: "now",
    canRead: (c) => canReadStockDiscrepancies(c.role),
    canFix: system,
  },
  // RTV-82: the server judges each store's last full day against the same weekday.
  {
    id: "unusual",
    tier: "warn",
    unit: "stores",
    period: "day",
    canRead: anyRole,
    canFix: anyRole,
  },
  // RTV-30: a waiting request holds stock that is gone but still counted.
  {
    id: "writeoffs",
    tier: "warn",
    unit: "requests",
    period: "now",
    canRead: (c) => canReadInventory(c.role),
    canFix: (c) => c.canDecide ?? anyRole(c),
  },
  {
    id: "writeoffsExpired",
    tier: "warn",
    unit: "requests",
    period: "now",
    canRead: (c) => canReadInventory(c.role),
    canFix: anyRole,
  },
  {
    id: "transfers",
    tier: "warn",
    unit: "transfers",
    period: "now",
    canRead: system,
    canFix: system,
  },
  {
    id: "tills",
    tier: "info",
    unit: "tills",
    period: "now",
    canRead: (c) => canReadDevices(c.role),
    canFix: anyRole,
  },
  {
    id: "forced",
    tier: "info",
    unit: "shifts",
    period: "30d",
    canRead: (c) => FORCE_CLOSED_AUDIT_READ_ENABLED && system(c),
    canFix: system,
  },
  // RTV-39: a forecast from the reorder read, so it never outranks something that already happened.
  {
    id: "runout",
    tier: "info",
    unit: "items",
    period: "now",
    canRead: (c) => canReadReorderSuggestions(c.role),
    canFix: anyRole,
  },
  {
    id: "low",
    tier: "info",
    unit: "items",
    period: "now",
    canRead: (c) => canReadLowStock(c.role),
    canFix: anyRole,
  },
  // RT-1733 (RT-1724 6.3): count-activation blockers, "Worth a look". Only an all-store owner or
  // tenant admin (a platform admin reads as owner with all stores) sees it; the row is left out for
  // everyone else, while the switch is on, and once readiness is met.
  {
    id: "counts",
    tier: "info",
    unit: "items",
    period: "now",
    canRead: readinessAudience,
    canFix: readinessAudience,
  },
];

const TIERS: readonly Tier[] = ["crit", "warn", "info"];

/** What a system reading says beyond its count. It is always about the whole business. */
export interface Signal {
  reason: SignalReason;
  tier: Tier;
  unit: Unit;
  /** Age of the oldest waiting record at the read, when the server sent one. */
  ageSeconds?: number;
  /** The tenant's own limit in days behind "late", when the server sent one. */
  limitDays?: number;
}

/** RTV-30: how long the oldest request has waited, and how many cannot be approved. */
export interface Waiting {
  days?: number;
  blocked: number;
}

/** What one source's read is, as the page sees it. */
export type Reading =
  | { status: "loading" }
  | { status: "hidden" }
  | { status: "error"; requestId?: string; retry: () => void }
  | {
      status: "ready";
      count: PageCount;
      storeIds: readonly string[];
      partial?: boolean;
      signal?: Signal;
      waiting?: Waiting;
    };

export type Readings = Readonly<Record<SourceId, Reading>>;

export interface QueueRow {
  def: SourceDef;
  tier: Tier;
  unit: Unit;
  /** Present for a system failure, which covers the whole business. */
  signal?: Signal;
  waiting?: Waiting;
  state: "row" | "error" | "loading";
  /** The shown number; undefined for an error, or an empty page that still has a cursor. */
  n?: number;
  /** "N+": a further page exists. */
  plus?: boolean;
  requestId?: string;
  retry?: () => void;
}

interface TierGroup {
  tier: Tier;
  rows: QueueRow[];
  /** Rows that read; `plus` when a row failed to read (so the true number may be larger). */
  chip: { n: number; plus: boolean };
}

export interface QueueModel {
  tiers: TierGroup[];
  /** Rows the role can read but not fix. */
  others: QueueRow[];
  loading: boolean;
  /** Every read that was made succeeded and found nothing. */
  allClear: boolean;
  /**
   * RTV-40: running-out was judged, from recorded stock that can be too high. The page says so
   * whatever was found, because the read does not name the stores or items it applies to.
   */
  stockJudged: boolean;
  /** Every source is omitted for this role: the page says so in words. */
  nothingForRole: boolean;
}

function effective(def: SourceDef, ctx: Ctx, readings: Readings): Reading {
  return def.canRead(ctx) ? readings[def.id] : { status: "hidden" };
}

function pickSignal(signal: Signal | undefined): Partial<QueueRow> {
  return signal ? { tier: signal.tier, unit: signal.unit, signal } : {};
}

function rowOf(def: SourceDef, r: Reading): QueueRow | null {
  const base = { def, tier: def.tier, unit: def.unit };
  switch (r.status) {
    case "hidden":
      return null;
    case "loading":
      return { ...base, state: "loading" };
    case "error":
      return { ...base, state: "error", requestId: r.requestId, retry: r.retry };
    case "ready": {
      if (r.count.kind === "none") return null;
      const row = { ...base, ...pickSignal(r.signal), waiting: r.waiting, state: "row" as const };
      if (r.count.kind === "unproven") return row;
      return { ...row, n: r.count.count, plus: r.count.kind === "atLeast" };
    }
  }
}

export function buildQueue(ctx: Ctx, readings: Readings): QueueModel {
  const seen = SOURCES.map((def) => ({ def, r: effective(def, ctx, readings) }));
  const visible = seen.filter((s) => s.r.status !== "hidden");
  const rows = seen.flatMap((s) => {
    const row = rowOf(s.def, s.r);
    return row ? [row] : [];
  });
  const mine = rows.filter((r) => r.def.canFix(ctx));
  const tiers: TierGroup[] = TIERS.map((tier) => {
    const group = mine.filter((r) => r.tier === tier);
    const failed = group.filter((r) => r.state === "error").length;
    return { tier, rows: group, chip: { n: group.length - failed, plus: failed > 0 } };
  }).filter((g) => g.rows.length > 0);
  const loading = visible.some((s) => s.r.status === "loading");
  const noRows = rows.length === 0;
  return {
    tiers,
    others: rows.filter((r) => !r.def.canFix(ctx)),
    loading,
    allClear: visible.length > 0 && !loading && noRows,
    stockJudged: visible.some((s) => s.def.id === "runout" && s.r.status === "ready"),
    nothingForRole: visible.length === 0,
  };
}

/** The sources that name a store, as the per-store "issue types" column counts them. */
export interface StoreTypes {
  /** Different issue types naming the store (not a sum of records). */
  n: number;
  /** A contributing read failed or was partial: the true number may be larger ("N+"). */
  unsure: boolean;
  /** The most urgent tier among them. */
  top: Tier | null;
  /** Every contributing read succeeded and none names the store. */
  none: boolean;
  /** RTV-27: a failure covers the whole business, so no store is proven healthy. */
  wide: boolean;
}

function moreUrgent(a: Tier, than: Tier | null): boolean {
  return than === null || TIERS.indexOf(a) < TIERS.indexOf(than);
}

/** The read says "at least", "not proven", or names only some of its stores (a capped list). */
function isIncomplete(r: Extract<Reading, { status: "ready" }>, storeId: string): boolean {
  if (r.count.kind === "atLeast" || r.count.kind === "unproven") return true;
  return r.partial === true && !r.storeIds.includes(storeId);
}

const isWide = (r: Reading): boolean => r.status === "ready" && r.signal !== undefined;
const hasWide = (ctx: Ctx, readings: Readings): boolean =>
  SOURCES.some((def) => isWide(effective(def, ctx, readings)));

export function typesForStore(storeId: string, ctx: Ctx, readings: Readings): StoreTypes {
  let n = 0;
  let unsure = false;
  let top: Tier | null = null;
  for (const def of SOURCES) {
    const r = effective(def, ctx, readings);
    // A business-wide failure names no store, so it is not one of the store's own issue types.
    if (r.status === "hidden" || isWide(r)) continue;
    if (r.status === "error" || r.status === "loading") {
      unsure = true;
      continue;
    }
    if (isIncomplete(r, storeId)) unsure = true;
    if (r.storeIds.includes(storeId)) {
      n += 1;
      if (moreUrgent(def.tier, top)) top = def.tier;
    }
  }
  return { n, unsure, top, none: n === 0 && !unsure, wide: hasWide(ctx, readings) };
}

export type DotTone = "ok" | "warn" | "crit" | "off";

/**
 * RT-1810 R1 (DESIGN.md §13.7.5, UX-05.16): a store's dot is green only when healthy is
 * established: every contributing read succeeded, none names the store, and the store list names
 * it, and no failure is reported for the whole business. A confirmed warning or critical issue
 * keeps its colour even when another read is unsure.
 * Anything else (a failed, loading or partial read, only a Worth-a-look issue, a store the list no
 * longer names) is the neutral ring, never green.
 */
export function dotTone(types: StoreTypes, listed: boolean): DotTone {
  if (types.top === "crit" || types.top === "warn") return types.top;
  return types.none && !types.wide && listed ? "ok" : "off";
}
