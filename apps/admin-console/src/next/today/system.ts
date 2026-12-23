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
import { type ComponentId, type ComponentView, statusView } from "@/lib/systemStatusLogic";
import type { Reading, Signal, SignalReason, SourceId } from "./queue";

export type SystemSourceId = Extract<SourceId, "system" | "salesync" | "erp" | "transfers">;

type Facts = Record<string, unknown>;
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

/** A failure was reported, so a zero or malformed count is unknown, never "none". */
function countOf(value: unknown): PageCount {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? { kind: "exact", count: value }
    : { kind: "unproven" };
}

function ageOf(reason: SignalReason, facts: Facts): number | undefined {
  const age = facts.oldestUndeliveredAgeSeconds;
  return AGED.has(reason) && typeof age === "number" && Number.isFinite(age) && age >= 0
    ? age
    : undefined;
}

function componentReading(
  view: ComponentView,
  raw: { reason?: string; facts?: unknown } | undefined,
  retry: () => void,
): Reading {
  if (view.state === "ok") return { status: "ready", count: { kind: "none" }, storeIds: [] };
  const reason = view.reasonKey ? raw?.reason : undefined;
  if (reason && SETUP.has(reason)) return HIDDEN;
  if (!reason || !Object.hasOwn(RULES, reason)) return { status: "error", retry };
  const known = reason as SignalReason;
  const rule = RULES[known];
  const facts = (raw?.facts ?? {}) as Facts;
  return {
    status: "ready",
    count: countOf(rule.count(facts, view)),
    storeIds: [],
    signal: {
      reason: known,
      tier: rule.tier,
      unit: rule.unit,
      ageSeconds: ageOf(known, facts),
    },
  };
}

const SOURCE_OF: Partial<Record<ComponentId, SystemSourceId>> = {
  saleSync: "salesync",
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
  for (const view of statusView(state.data).components) {
    const id = SOURCE_OF[view.id];
    if (id) out[id] = componentReading(view, state.data.components?.[view.id], refetch);
  }
  return out;
}
