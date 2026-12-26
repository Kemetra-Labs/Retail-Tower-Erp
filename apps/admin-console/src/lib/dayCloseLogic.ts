/**
 * RTV-156 pure rules of "did this store's day close cleanly?" (VNext Insights › Day close). No
 * React, no fetch. Five checks, each done, not done ("open") or not known, from reads the Console
 * already makes. The one rule: a check is done only when its read proves it, and the day is clean
 * only when the day has ended and all five are done.
 */
import type { StoreCashDifferences } from "@/lib/cash-differences-queries";
import type { DeviceHealthView } from "@/lib/device-health-queries";
import type { SalesSummary } from "@/lib/sales-summary-queries";
import type { ShiftCloseSummary } from "@/lib/shift-close-queries";
import { dayAfter, zonedDayStartIso } from "@/lib/shiftCloseDates";

type SalesKpis = SalesSummary["stores"][number]["days"][number]["kpis"];

/** One read: still loading, not answered, not this role's to see, or its answer. */
export type Source<T> =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "hidden" }
  | { state: "ok"; data: T };

export type CheckId = "tills" | "posting" | "refused" | "shifts" | "cash";
export type CheckStatus = "done" | "open" | "unknown" | "loading";

export type ReasonKey =
  | "noRead"
  | "noRole"
  | "dayRunning"
  | "noTill"
  | "moreTills"
  | "neverReported"
  | "silent"
  | "pendingNewer"
  | "revokedSilent"
  | "tillsUnheard"
  | "tillsNotConfirmed"
  | "tillNotCounted"
  | "laterClose"
  | "laterShort"
  | "laterVoid"
  | "voidCash"
  | "voidCashUnknown"
  | "moreCloses"
  | "pending"
  | "refusedOnTill"
  | "heldOnTill"
  | "notPosted"
  | "postingFailed"
  | "postingUnknown"
  | "needsRepair"
  | "quarantined"
  | "openShifts"
  | "uncounted"
  | "silentTills"
  | "noCount"
  | "atLimit"
  | "noLimit";

export interface Reason {
  key: ReasonKey;
  count?: number;
  till?: string | null;
  /** The till's device id: labels are not unique. */
  deviceId?: string;
}

export interface Check {
  id: CheckId;
  status: CheckStatus;
  reasons: Reason[];
}

export type Verdict = "loading" | "clean" | "open" | "unknown";

export interface TillsRead {
  devices: readonly DeviceHealthView[];
  /** A further page of tills exists. */
  more: boolean;
}

/** A listed close; `deviceId` joins the generated type at the next client repin. */
type DayShiftClose = ShiftCloseSummary & { deviceId?: string };

export interface ClosesRead {
  items: readonly DayShiftClose[];
  /** A further page of the day's closes exists. */
  more: boolean;
}

export interface DayCloseInput {
  date: string;
  /** The store's own time zone, from the server; decides when the day ended. */
  timeZone: string;
  /** The store's business day is over. */
  ended: boolean;
  tills: Source<TillsRead>;
  /** The day's sales figures; null when the read carries no bucket for the day. */
  sales: Source<SalesKpis | null>;
  /** Whether any quarantined sale is open in the store. */
  quarantine: Source<boolean>;
  /** The store's cash differences for the one day; null when the store is not in the answer. */
  cash: Source<StoreCashDifferences | null>;
  /** The same for the day after; absent while that day has not begun. */
  nextCash?: Source<StoreCashDifferences | null>;
  /** The day's shift closes, for the void cash a manager has to look at. */
  closes: Source<ClosesRead>;
  /** The same for the day after; absent while that day has not begun. */
  nextCloses?: Source<ClosesRead>;
}

/** The instant the store's business day `date` ends. */
function dayEndMs(date: string, timeZone: string): number {
  return Date.parse(zonedDayStartIso(dayAfter({ date, timeZone })));
}

interface DayBounds {
  startMs: number;
  endMs: number;
}

/** Open beats unknown: something to fix is said even when another part could not be read. */
function statusOf(open: readonly Reason[], unknown: readonly Reason[]): CheckStatus {
  if (open.length > 0) return "open";
  return unknown.length > 0 ? "unknown" : "done";
}

const check = (id: CheckId, open: Reason[], unknown: Reason[]): Check => ({
  id,
  status: statusOf(open, unknown),
  reasons: [...open, ...unknown],
});

/** The reason a read gives nothing, or null when it answered. */
function missing(source: Source<unknown>): Reason | null {
  if (source.state === "hidden") return { key: "noRole" };
  return source.state === "failed" ? { key: "noRead" } : null;
}

const loading = (id: CheckId): Check => ({ id, status: "loading", reasons: [] });

/**
 * The health read describes each till now, not on the day. A till that has reported since the day
 * ended and holds nothing from before its end has sent that day's sales.
 */
function tillProblems(till: DeviceHealthView, endMs: number, open: Reason[], unknown: Reason[]) {
  const who = { till: till.label, deviceId: till.deviceId };
  const queue = till.saleQueue;
  if (!till.heartbeatAt || !queue) {
    unknown.push({ key: "neverReported", ...who });
    return;
  }
  const oldest = queue.oldestPendingAt ? Date.parse(queue.oldestPendingAt) : Number.NaN;
  if (queue.pending > 0) {
    // The oldest time skips sales the till holds for a discount, so a newer one proves nothing.
    if (oldest >= endMs) unknown.push({ key: "pendingNewer", ...who, count: queue.pending });
    else open.push({ key: "pending", ...who, count: queue.pending });
  }
  // A refused or held sale carries no date here, so it may be this day's.
  if (queue.deadLetter > 0) {
    open.push({ key: "refusedOnTill", ...who, count: queue.deadLetter });
  }
  if (queue.heldPreviousPairing > 0) {
    open.push({ key: "heldOnTill", ...who, count: queue.heldPreviousPairing });
  }
  if (!(Date.parse(till.heartbeatAt) >= endMs)) unknown.push({ key: "silent", ...who });
}

/**
 * A revoked or retired till can no longer report. One heard from during or after the day still
 * matters if it held sales, or fell silent before the day ended.
 */
function removedTill(
  till: DeviceHealthView,
  { startMs, endMs }: DayBounds,
  open: Reason[],
  unknown: Reason[],
) {
  if (!till.heartbeatAt || !(Date.parse(till.heartbeatAt) >= startMs)) return;
  if (Date.parse(till.heartbeatAt) < endMs) {
    unknown.push({ key: "revokedSilent", till: till.label, deviceId: till.deviceId });
  }
  const found: Reason[] = [];
  tillProblems(till, endMs, open, found);
  unknown.push(...found.filter((r) => r.key === "pendingNewer"));
}

const isActive = (till: DeviceHealthView): boolean => till.trustState === "active";

function tillsCheck(input: DayCloseInput): Check {
  const { tills } = input;
  if (tills.state === "loading") return loading("tills");
  if (tills.state !== "ok") return check("tills", [], [missing(tills) as Reason]);
  const { devices, more } = tills.data;
  const open: Reason[] = [];
  const unknown: Reason[] = [];
  if (!devices.some(isActive)) unknown.push({ key: "noTill" });
  if (more) unknown.push({ key: "moreTills" });
  const endMs = dayEndMs(input.date, input.timeZone);
  const bounds = {
    startMs: Date.parse(zonedDayStartIso({ date: input.date, timeZone: input.timeZone })),
    endMs,
  };
  for (const till of devices) {
    // While the day runs no till can have reported since its end; the day-running reason says so.
    const doubts = input.ended ? unknown : [];
    if (isActive(till)) tillProblems(till, endMs, open, doubts);
    else removedTill(till, bounds, open, doubts);
  }
  return check("tills", open, unknown);
}

/** Received sales that are in ERPNext. Sales from before the books start are never posted. */
function postingCheck(input: DayCloseInput): Check {
  const { sales } = input;
  if (sales.state === "loading") return loading("posting");
  if (sales.state !== "ok") return check("posting", [], [missing(sales) as Reason]);
  const kpis = sales.data;
  if (!kpis) return check("posting", [], [{ key: "noRead" }]);
  const { pending, failed, unknown } = kpis.erpPosting;
  const open: Reason[] = [];
  if (failed > 0) open.push({ key: "postingFailed", count: failed });
  if (pending > 0) open.push({ key: "notPosted", count: pending });
  return check("posting", open, unknown > 0 ? [{ key: "postingUnknown", count: unknown }] : []);
}

function refusedCheck(input: DayCloseInput): Check {
  const { sales, quarantine } = input;
  if (sales.state === "loading" || quarantine.state === "loading") return loading("refused");
  const open: Reason[] = [];
  const unknown: Reason[] = [];
  if (sales.state !== "ok" || !sales.data) {
    unknown.push(missing(sales) ?? { key: "noRead" });
  } else if (sales.data.syncStatus.failedNeedsRepair > 0) {
    open.push({ key: "needsRepair", count: sales.data.syncStatus.failedNeedsRepair });
  }
  if (quarantine.state === "ok") {
    if (quarantine.data) open.push({ key: "quarantined" });
  } else {
    const why = missing(quarantine) as Reason;
    if (!unknown.some((r) => r.key === why.key)) unknown.push(why);
  }
  return check("refused", open, unknown);
}

const countedCloses = (s: StoreCashDifferences): number =>
  s.currencies.reduce((total, c) => total + c.countedCloses, 0);

/** Whether every till in use has a counted close on the day. */
function tillCounts(inUse: TillsRead["devices"], closes: DayCloseInput["closes"]): Reason[] {
  if (closes.state !== "ok") return [missing(closes) ?? { key: "noRead" }];
  const { items, more } = closes.data;
  // A missing till may be on the page not read.
  if (more) return [{ key: "moreCloses" }];
  if (items.some((c) => !c.deviceId)) {
    // A server from before RTV-156 does not name the till.
    return inUse.length > 1 ? [{ key: "tillsNotConfirmed", count: inUse.length }] : [];
  }
  const counted = new Set(items.map((c) => c.deviceId));
  return inUse
    .filter((t) => !counted.has(t.deviceId))
    .map((t) => ({ key: "tillNotCounted", till: t.label, deviceId: t.deviceId }));
}

/**
 * What keeps the received closes from being the whole day. Cash-up is a setting on each till, off
 * by default, so each till in use needs its own counted close.
 */
function cashGaps(store: StoreCashDifferences, input: DayCloseInput): Reason[] {
  const gaps: Reason[] = [];
  if (store.silentTills > 0) gaps.push({ key: "silentTills", count: store.silentTills });
  const counted = countedCloses(store);
  if (counted === 0) gaps.push({ key: "noCount" });
  const { tills } = input;
  if (tills.state !== "ok") {
    gaps.push(missing(tills) ?? { key: "noRead" });
    return gaps;
  }
  if (tills.data.more) gaps.push({ key: "moreTills" });
  const startMs = Date.parse(zonedDayStartIso({ date: input.date, timeZone: input.timeZone }));
  // A till removed since the day began may still have sold on it.
  const inUse = tills.data.devices.filter(
    (t) => isActive(t) || (t.heartbeatAt !== null && Date.parse(t.heartbeatAt) >= startMs),
  );
  if (counted > 0) gaps.push(...tillCounts(inUse, input.closes));
  return gaps;
}

/** A till the server has not heard from since the day ended may still hold its shift close. */
function unheard(check: Check): Reason[] {
  const quietKeys: readonly ReasonKey[] = ["silent", "neverReported", "revokedSilent"];
  const silent = check.reasons.some((r) => quietKeys.includes(r.key));
  return silent ? [{ key: "tillsUnheard" }] : [];
}

function unfinished(store: StoreCashDifferences): Reason[] {
  const open: Reason[] = [];
  if (store.openShifts > 0) open.push({ key: "openShifts", count: store.openShifts });
  if (store.uncountedForcedCloses > 0) {
    open.push({ key: "uncounted", count: store.uncountedForcedCloses });
  }
  return open;
}

const limitHits = (store: StoreCashDifferences): number =>
  store.currencies.reduce((total, c) => total + (c.closesAtOrOverLimit ?? 0), 0);

/**
 * A close is dated by when it was closed, not when the shift opened: one made the next day may be
 * this day's shift.
 */
function laterDoubts(
  next: DayCloseInput["nextCash"],
  of: (store: StoreCashDifferences) => number,
  key: ReasonKey,
): Reason[] {
  if (!next) return [];
  if (next.state !== "ok" || !next.data) return [missing(next) ?? { key: "noRead" }];
  const count = of(next.data);
  return count > 0 ? [{ key, count }] : [];
}

/** A difference in a currency with no limit cannot be judged. */
const unjudged = (store: StoreCashDifferences): boolean =>
  store.currencies.some((c) => c.closesAtOrOverLimit === null && c.closesWithDifference > 0);

const laterUnjudged = (next: DayCloseInput["nextCash"]): boolean =>
  next?.state === "ok" && next.data !== null && unjudged(next.data);

/** A close of the next day with void cash to check, or none reported, may be this day's. */
function laterVoid(next: DayCloseInput["nextCloses"]): Reason[] {
  if (!next) return [];
  const { open, unknown } = voidCash(next);
  const count = [...open, ...unknown].reduce((total, r) => total + (r.count ?? 0), 0);
  if (next.state !== "ok") return unknown;
  const reasons: Reason[] = next.data.more ? [{ key: "moreCloses" }] : [];
  return count > 0 ? [...reasons, { key: "laterVoid", count }] : reasons;
}

/** Void cash hides missing money behind a drawer that agrees (RTV-101). */
function voidCash(closes: DayCloseInput["closes"]): { open: Reason[]; unknown: Reason[] } {
  if (closes.state !== "ok") {
    return { open: [], unknown: [missing(closes) ?? { key: "noRead" }] };
  }
  const { items, more } = closes.data;
  const toCheck = items.filter((c) => c.voidCashToCheck).length;
  const unreported = items.filter((c) => !c.voidCashReported).length;
  const unknown: Reason[] = [];
  if (unreported > 0) unknown.push({ key: "voidCashUnknown", count: unreported });
  if (more) unknown.push({ key: "moreCloses" });
  return { open: toCheck > 0 ? [{ key: "voidCash", count: toCheck }] : [], unknown };
}

/** One reason once for each till: the same read can be missed for two questions. */
const once = (reasons: Reason[]): Reason[] =>
  reasons.filter(
    (r, i) => reasons.findIndex((o) => o.key === r.key && o.deviceId === r.deviceId) === i,
  );

function shiftsCheck(input: DayCloseInput, tillsLine: Check): Check {
  const { cash } = input;
  if (cash.state === "loading") return loading("shifts");
  if (cash.state !== "ok" || !cash.data) {
    return check("shifts", [], [missing(cash) ?? { key: "noRead" }]);
  }
  const unknown = [
    ...cashGaps(cash.data, input),
    ...unheard(tillsLine),
    ...laterDoubts(input.nextCash, (s) => s.uncountedForcedCloses, "laterClose"),
  ];
  return check("shifts", unfinished(cash.data), once(unknown));
}

function cashCheck(input: DayCloseInput, tillsLine: Check): Check {
  const { cash } = input;
  if (cash.state === "loading") return loading("cash");
  if (cash.state !== "ok" || !cash.data) {
    return check("cash", [], [missing(cash) ?? { key: "noRead" }]);
  }
  const atLimit = limitHits(cash.data);
  const noLimit = unjudged(cash.data) || laterUnjudged(input.nextCash);
  const voided = voidCash(input.closes);
  const unknown = [
    ...unfinished(cash.data),
    ...cashGaps(cash.data, input),
    ...unheard(tillsLine),
    ...laterDoubts(input.nextCash, limitHits, "laterShort"),
    ...laterVoid(input.nextCloses),
    ...voided.unknown,
  ];
  if (noLimit) unknown.push({ key: "noLimit" });
  const open: Reason[] = atLimit > 0 ? [{ key: "atLimit", count: atLimit }] : [];
  return check("cash", [...open, ...voided.open], once(unknown));
}

/** Nothing is done on a day that is still running: it can still change. */
function stillRunning(item: Check, ended: boolean): Check {
  if (ended || item.status !== "done") return item;
  return { ...item, status: "unknown", reasons: [{ key: "dayRunning" }] };
}

export function dayCloseChecks(input: DayCloseInput): Check[] {
  const tills = tillsCheck(input);
  return [
    tills,
    postingCheck(input),
    refusedCheck(input),
    shiftsCheck(input, tills),
    cashCheck(input, tills),
  ].map((item) => stillRunning(item, input.ended));
}

export function dayVerdict(checks: readonly Check[], ended: boolean): Verdict {
  if (checks.some((c) => c.status === "open")) return "open";
  if (checks.some((c) => c.status === "loading")) return "loading";
  return ended && checks.every((c) => c.status === "done") ? "clean" : "unknown";
}
