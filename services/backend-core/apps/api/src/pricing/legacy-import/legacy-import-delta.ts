/**
 * RT-1485 PR-16a-2b — the pure diff of the repeatable legacy import (spec 044 §4.3 step 3; spec 041
 * §3.1 supersede-and-replace, Q-6). No I/O: it compares the planned legacy state (the PR-16a-2a
 * planner's events, MC-1 starts) with every ACTIVE event of the tenant's retail Book, whatever its
 * source, scope or time basis, and returns what one `legacy_import` revision must write so that the
 * Pricing timeline from the import instant `T` onward is exactly the legacy state.
 *
 * Per key (scope, Zone or Store, product; one Sell Unit and price kind in v1), with `Tk` = `T` in the
 * key's basis (the instant for `absolute`; for `store_local`, `T`'s wall clock in the Store's zone, or
 * in the MC-1 book zone for a `book` or `zone` key, exactly as the planner starts new events):
 *
 *   - rows ending at or before `Tk` are history and stay;
 *   - rows starting after `Tk` are `cancelled` (legacy has no time dimension);
 *   - the row covering `Tk`, if any, is KEPT only when legacy wants the same price and currency and
 *     the row is open-ended (a bounded row with the same value would expire while legacy stays);
 *     otherwise it is superseded at `Tk` with a carried-forward head `[from, Tk)` in its own basis;
 *   - a new open-ended event from `Tk` is written when legacy has a price and nothing was kept; it
 *     names the row it replaces (`supersedes_event_id`), as a priced publish line does;
 *   - Zone keys never have a legacy price: they are ended or cancelled;
 *   - "after" and "covering" compare a `store_local` row's bounds as instants (Q-2), so a DST
 *     fall-back rerun never cancels or cuts rows an earlier run wrote before `T` (see `splitAt`);
 *   - a key whose active rows mix bases (validation should have prevented it) has every active row
 *     ended (cancelled when it starts after `Tk`, superseded otherwise, no head) and one open
 *     replacement in the MC-1 `store_local` basis. History before `T` stays at earlier revisions.
 *
 * Bounds are compared in milliseconds (JS `Date`); the heads' lower bounds are copied in SQL from
 * the old row, so nothing written loses PostgreSQL's microseconds.
 */
import { instantToWallClock, localWallClockToInstant } from "../resolution/store-local-time";
import type { PlannedEvent } from "./legacy-import-plan";

/** An active event of the Book, with its bounds (local bounds as wall clock, UTC fields). */
export interface BookEvent {
  readonly id: string;
  readonly scope: "book" | "zone" | "store";
  readonly zoneId: string | null;
  readonly storeId: string | null;
  readonly productId: string;
  /** At `numeric(19,4)` scale. */
  readonly price: string;
  readonly currencyCode: string;
  readonly timeBasis: "absolute" | "store_local";
  /** `effective_from` / `effective_to` for `absolute`, `effective_from_local` / `effective_to_local` for `store_local`. */
  readonly from: Date;
  readonly to: Date | null;
}

/** A replaced row's carried-forward head `[old from, until)`, in the old row's basis. */
interface Head {
  readonly replaced: string;
  readonly until: Date;
}

interface NewEvent {
  readonly scope: "book" | "store";
  readonly storeId: string | null;
  readonly productId: string;
  readonly price: string;
  readonly timeBasis: "absolute" | "store_local";
  /** The instant (`absolute`) or the wall clock (`store_local`). */
  readonly from: Date;
  readonly supersedes: string | null;
}

export type KeyOutcome = "unchanged" | "new" | "changed" | "gone" | "not_representable" | "mixed_basis";

export interface DeltaPlan {
  readonly supersede: readonly string[];
  readonly cancel: readonly string[];
  readonly heads: readonly Head[];
  readonly events: readonly NewEvent[];
  /** Keys by outcome (the run report and `pricing_import_runs.counts`). */
  readonly outcomes: Readonly<Record<KeyOutcome, number>>;
}

export interface DeltaContext {
  readonly at: Date;
  readonly bookCurrency: string;
  /** The MC-1 zone of `book` (and `zone`) keys. */
  readonly bookZone: string;
  /** Every Store's zone, active or not. */
  readonly storeZones: ReadonlyMap<string, string>;
}

const keyOf = (scope: string, target: string | null, productId: string): string => `${scope}|${target ?? "-"}|${productId}`;

/** The zone a `store_local` key is read in: its Store's, or the MC-1 book zone. */
function zoneOf(ctx: DeltaContext, scope: string, storeId: string | null): string {
  const zone = scope === "store" ? ctx.storeZones.get(storeId ?? "") : ctx.bookZone;
  // Every Store event names a Store of the tenant (FK) and storeZones lists them all: a gap is a defect.
  if (zone === undefined) throw new Error(`legacy import delta: no zone for store ${storeId}`);
  return zone;
}

/** `Tk`: the key's import bound in `basis`. */
function boundOf(ctx: DeltaContext, scope: string, storeId: string | null, basis: "absolute" | "store_local"): Date {
  return basis === "absolute" ? ctx.at : instantToWallClock(ctx.at, zoneOf(ctx, scope, storeId));
}

/** The plan under construction. */
interface Acc {
  readonly supersede: string[];
  readonly cancel: string[];
  readonly heads: Head[];
  readonly events: NewEvent[];
  readonly outcomes: Record<KeyOutcome, number>;
}

const newEvent = (d: PlannedEvent, timeBasis: NewEvent["timeBasis"], from: Date, supersedes: string | null): NewEvent => ({
  scope: d.scope,
  storeId: d.storeId,
  productId: d.productId,
  price: d.price,
  timeBasis,
  from,
  supersedes,
});

/** A key whose active rows mix bases: end them all (no head), one MC-1 replacement. */
function planMixedKey(acc: Acc, d: PlannedEvent | null, rows: readonly BookEvent[], ctx: DeltaContext): void {
  for (const r of rows) (r.from.getTime() > boundOf(ctx, r.scope, r.storeId, r.timeBasis).getTime() ? acc.cancel : acc.supersede).push(r.id);
  if (d !== null) acc.events.push(newEvent(d, "store_local", d.fromLocal, null));
  acc.outcomes.mixed_basis++;
}

/**
 * Each row against `T`, after cancelling the later ones: the row covering `T` (at most one: active
 * rows of a key never overlap) and the key's write bound, the wall clock (or instant) where heads
 * end and the new event starts.
 *
 * A `store_local` row is placed by its bounds' INSTANTS (Q-2: a repeated wall clock resolves to its
 * earlier occurrence), not by wall clock. In a DST fall-back hour a later run's `Tk` can be an earlier
 * wall clock than bounds an earlier run wrote, though they resolve before `T`: such a row is history
 * or covering, never cancelled or cut again. The bound is `Tk`, moved later past any such bound so
 * nothing written overlaps (every candidate resolves at or before `T`, so legacy is served from `T`).
 * Outside a fall-back hour the instant order is the wall-clock order and the bound is `Tk`.
 */
function splitAt(acc: Acc, rows: readonly BookEvent[], tk: Date, ctx: DeltaContext, zone: string | null): { covering: BookEvent | null; cancelled: boolean; bound: Date } {
  const at = ctx.at.getTime();
  const instant = (d: Date): number => (zone === null ? d.getTime() : localWallClockToInstant(d, zone).getTime());
  let covering: BookEvent | null = null;
  let cancelled = false;
  let bound = tk;
  for (const r of rows) {
    if (instant(r.from) > at) {
      acc.cancel.push(r.id);
      cancelled = true;
    } else if (r.to === null || instant(r.to) > at) {
      covering = r;
    } else if (r.to.getTime() > bound.getTime()) {
      bound = r.to;
    }
  }
  if (covering !== null && covering.from.getTime() > bound.getTime()) bound = covering.from;
  return { covering, cancelled, bound };
}

/** §4.3 "unchanged": the covering row is open-ended with legacy's price and the Book currency. */
const keeps = (covering: BookEvent | null, d: PlannedEvent | null, currency: string): boolean =>
  covering !== null && d !== null && covering.to === null && covering.price === d.price && covering.currencyCode === currency;

/** The key's anchor: legacy's row, or else its first active row (a key always has one of the two). */
function anchorOf(d: PlannedEvent | null, rows: readonly BookEvent[]): { scope: string; storeId: string | null; basis: BookEvent["timeBasis"] } {
  const sample = rows[0];
  if (d !== null) return { scope: d.scope, storeId: d.storeId, basis: sample?.timeBasis ?? "store_local" };
  return { scope: sample!.scope, storeId: sample!.storeId, basis: sample!.timeBasis };
}

/** A key in one basis (or with no active row: the MC-1 `store_local` basis). */
function planKey(acc: Acc, d: PlannedEvent | null, rows: readonly BookEvent[], ctx: DeltaContext): void {
  const { scope, storeId, basis } = anchorOf(d, rows);
  const zone = basis === "store_local" ? zoneOf(ctx, scope, storeId) : null;
  const tk = zone === null ? ctx.at : instantToWallClock(ctx.at, zone);
  const { covering, cancelled, bound } = splitAt(acc, rows, tk, ctx, zone);
  if (keeps(covering, d, ctx.bookCurrency)) {
    acc.outcomes.unchanged++;
    return;
  }
  if (covering !== null) {
    acc.supersede.push(covering.id);
    // A row that starts at the bound has no part before it to carry forward.
    if (covering.from.getTime() < bound.getTime()) acc.heads.push({ replaced: covering.id, until: bound });
  }
  const ended = cancelled || covering !== null;
  if (d !== null) {
    acc.events.push(newEvent(d, basis, bound, covering?.id ?? null));
    acc.outcomes[ended ? "changed" : "new"]++;
  } else if (ended) {
    acc.outcomes[scope === "zone" ? "not_representable" : "gone"]++;
  }
}

/** The diff that makes the Book's timeline from `T` equal the planned legacy state. */
export function planLegacyDelta(planned: readonly PlannedEvent[], active: readonly BookEvent[], ctx: DeltaContext): DeltaPlan {
  const want = new Map(planned.map((p) => [keyOf(p.scope, p.storeId, p.productId), p]));
  const have = new Map<string, BookEvent[]>();
  for (const e of active) {
    const k = keyOf(e.scope, e.scope === "zone" ? e.zoneId : e.storeId, e.productId);
    const rows = have.get(k);
    if (rows === undefined) have.set(k, [e]);
    else rows.push(e);
  }
  const acc: Acc = {
    supersede: [],
    cancel: [],
    heads: [],
    events: [],
    outcomes: { unchanged: 0, new: 0, changed: 0, gone: 0, not_representable: 0, mixed_basis: 0 },
  };
  for (const k of [...new Set([...want.keys(), ...have.keys()])].sort()) {
    const d = want.get(k) ?? null;
    const rows = have.get(k) ?? [];
    if (new Set(rows.map((r) => r.timeBasis)).size > 1) planMixedKey(acc, d, rows, ctx);
    else planKey(acc, d, rows, ctx);
  }
  return acc;
}

/** True when the plan writes nothing (§4.3 step 4: no revision). */
export const isEmptyDelta = (p: DeltaPlan): boolean => p.supersede.length === 0 && p.cancel.length === 0 && p.events.length === 0;

/**
 * The G4 lower bound of the revision (data-model §2.5): the earliest instant it changes a price, a
 * `store_local` bound read at UTC+14:00 so it holds for every Store. A change is a new event's start,
 * a cancelled row's start, and a superseded row's end: its head's end when it keeps one, else its own
 * start (a row starting exactly at `Tk`, or a mixed-basis key's rows, which end whole). A loop, not
 * `Math.min(...)`: a large tenant has more rows than a call can take as arguments.
 */
export function earliestChangeAt(delta: DeltaPlan, active: readonly BookEvent[]): Date | null {
  const basisOf = new Map(active.map((e) => [e.id, e.timeBasis]));
  const ended = new Set([...delta.cancel, ...delta.supersede]);
  const headed = new Set(delta.heads.map((h) => h.replaced));
  let earliest = Number.POSITIVE_INFINITY;
  const take = (d: Date, basis: "absolute" | "store_local") => {
    earliest = Math.min(earliest, basis === "store_local" ? d.getTime() - 14 * 3_600_000 : d.getTime());
  };
  for (const e of delta.events) take(e.from, e.timeBasis);
  for (const h of delta.heads) take(h.until, basisOf.get(h.replaced) ?? "store_local");
  for (const e of active) if (ended.has(e.id) && !headed.has(e.id)) take(e.from, e.timeBasis);
  return earliest === Number.POSITIVE_INFINITY ? null : new Date(earliest);
}
