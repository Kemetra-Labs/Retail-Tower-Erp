/**
 * RTV-27 the system-status read as Today's "Needs you" sources: sales sync, the ERPNext connection
 * and shipment transfers, plus one row for a read that failed as a whole. No React, no fetch.
 *
 * Whether a reason agrees with its state is decided by `statusView` (RT-1071, the shared rules); this
 * file only says how urgent each reason is and which count of the server's own facts belongs to it.
 *   - a state the server could not check, or that this Console does not know, is an error row with a
 *     retry, never "clear";
 *   - "not configured" and "all disabled" are setup states, so the row is left out (as an
 *     unconfigured reorder level is);
 *   - a missing or malformed count is unknown (a dash), never zero.
 */
import type { PageCount } from "@/attention/overviewLogic";
import type { PanelState } from "@/attention/usePanelQuery";
import type { ConsoleSystemStatus } from "@/lib/system-status-queries";
import {
  type ComponentId,
  type ComponentView,
  type StatusView,
  statusView,
} from "@/lib/systemStatusLogic";
import type { Reading, Signal, SignalReason, SourceId } from "./queue";

export type SystemSourceId = Extract<
  SourceId,
  "system" | "salesync" | "repair" | "erp" | "transfers"
>;

type Facts = Record<string, unknown>;
type RawComponent = { reason?: string; facts?: unknown };
type Rule = Pick<Signal, "tier" | "unit"> & {
  count: (f: Facts, view: ComponentView) => unknown;
};

/** Enabled ERPNext connections that are not answering now. */
const silentConnections = (f: Facts): unknown =>
  typeof f.enabledCount === "number" && typeof f.healthyCount === "number"
    ? f.enabledCount - f.healthyCount
    : undefined;
const transferCount = (_: Facts, v: ComponentView): unknown => v.fact?.count;

const RULES: Record<SignalReason, Rule> = {
  queue_stalled: { tier: "crit", unit: "sales", count: (f) => f.undeliveredCount },
  queue_behind: { tier: "warn", unit: "sales", count: (f) => f.undeliveredCount },
  needs_repair: { tier: "warn", unit: "sales", count: (f) => f.needsRepairCount },
  heartbeat_stale: { tier: "crit", unit: "connections", count: silentConnections },
  some_instances_stale: { tier: "warn", unit: "connections", count: silentConnections },
  erp_unreachable_reported: {
    tier: "warn",
    unit: "connections",
    count: (f) => f.erpUnreachableReportedCount,
  },
  never_seen: { tier: "info", unit: "connections", count: (f) => f.neverSeenCount },
  transfers_delayed: { tier: "warn", unit: "transfers", count: transferCount },
  postings_stuck: { tier: "warn", unit: "records", count: transferCount },
  postings_need_attention: { tier: "warn", unit: "records", count: transferCount },
};

const SETUP = new Set(["not_configured", "all_disabled"]);
const AGED = new Set<SignalReason>(["queue_stalled", "queue_behind"]);

const HIDDEN: Reading = { status: "hidden" };
const NOTHING: Reading = { status: "ready", count: { kind: "none" }, storeIds: [] };

/** A failure was reported, so a zero or malformed count is unknown, never "none". */
function countOf(value: unknown): PageCount {
  const count = positive(value);
  return count === undefined ? { kind: "unproven" } : { kind: "exact", count };
}

/** The number the server sent, when it is a whole number above zero. */
function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function ageOf(reason: SignalReason, facts: Facts): number | undefined {
  const age = facts.oldestUndeliveredAgeSeconds;
  return AGED.has(reason) && typeof age === "number" && Number.isFinite(age) && age >= 0
    ? age
    : undefined;
}

function componentReading(
  view: ComponentView,
  raw: RawComponent | undefined,
  retry: () => void,
): Reading {
  if (view.state === "ok") return NOTHING;
  const reason = view.reasonKey ? raw?.reason : undefined;
  if (reason && SETUP.has(reason)) return HIDDEN;
  if (!reason || !Object.hasOwn(RULES, reason)) return { status: "error", retry };
  return signalReading(reason as SignalReason, (raw?.facts ?? {}) as Facts, view);
}

function signalReading(reason: SignalReason, facts: Facts, view: ComponentView): Reading {
  const rule = RULES[reason];
  return {
    status: "ready",
    count: countOf(rule.count(facts, view)),
    storeIds: [],
    signal: {
      reason,
      tier: rule.tier,
      unit: rule.unit,
      ageSeconds: ageOf(reason, facts),
      limitDays: positive(facts.delayedThresholdDays),
    },
  };
}

/**
 * Sales waiting in the queue and sales that need a repair are two different jobs, but the server
 * names only the worse reason. The repair count is its own row, so a late queue never hides it.
 */
function saleSyncReadings(
  sync: Reading,
  view: ComponentView,
  facts: Facts,
): Pick<Record<SystemSourceId, Reading>, "salesync" | "repair"> {
  if (sync.status !== "ready") return { salesync: sync, repair: HIDDEN };
  if (sync.signal?.reason === "needs_repair") return { salesync: NOTHING, repair: sync };
  return {
    salesync: sync,
    repair: positive(facts.needsRepairCount) ? signalReading("needs_repair", facts, view) : NOTHING,
  };
}

const speaks = (r: Reading): boolean =>
  r.status === "error" || (r.status === "ready" && r.signal !== undefined);

/**
 * The server says something is not ok, and no row says what. Only a setup state may stay silent, and
 * only while it is the whole reason (an `unknown` overall beside a healthy server).
 */
function unexplained(status: StatusView, out: Record<SystemSourceId, Reading>): boolean {
  if (status.overall === "ok" || Object.values(out).some(speaks)) return false;
  const serverOk = status.components.some((c) => c.id === "server" && c.state === "ok");
  const setupOnly = status.overall === "unknown" && out.erp.status === "hidden" && serverOk;
  return !setupOnly;
}

const SOURCE_OF: Partial<Record<ComponentId, SystemSourceId>> = {
  erpConnector: "erp",
  shipmentTransfers: "transfers",
};

/** `refetch` asks again after a check that did not answer in time (the read itself succeeded). */
export function systemReadings(
  state: PanelState<ConsoleSystemStatus>,
  refetch: () => void,
): Record<SystemSourceId, Reading> {
  const out: Record<SystemSourceId, Reading> = {
    system: HIDDEN,
    salesync: HIDDEN,
    repair: HIDDEN,
    erp: HIDDEN,
    transfers: HIDDEN,
  };
  if (state.status !== "ready") {
    // One read, so one row: three rows would say the same failure three times.
    out.system =
      state.status === "error"
        ? { status: "error", requestId: state.requestId, retry: state.retry }
        : { status: state.status };
    return out;
  }
  const status = statusView(state.data);
  for (const view of status.components) {
    const raw = state.data.components?.[view.id] as RawComponent | undefined;
    const reading = componentReading(view, raw, refetch);
    const id = SOURCE_OF[view.id];
    if (id) out[id] = reading;
    if (view.id === "saleSync") {
      Object.assign(out, saleSyncReadings(reading, view, (raw?.facts ?? {}) as Facts));
    }
  }
  if (unexplained(status, out)) out.system = { status: "error", retry: refetch };
  return out;
}
