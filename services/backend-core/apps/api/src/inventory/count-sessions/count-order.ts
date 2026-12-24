/**
 * What happened before a count and what happened after it — Jira RTV-37 (decision B: selling goes on during a count).
 * PURE: no I/O.
 *
 * A count is taken some time after the Count Cut, and the shop keeps selling in between. A sale made between the two is
 * already missing from the shelf when the person counts, so the expected quantity must include it; a sale made after the
 * count must not be included. When the order is not CERTAIN the product is `unclear`: its line is skipped
 * (`count_line_movement_unclear`) and nothing is written for it. The rules never guess.
 *
 * Order is judged per PRODUCT, not per place: every sale is booked on the primary location, wherever the item was taken.
 *
 * Two clocks: `receivedAt` and the counts are the server's; `occurredAt` and `paidAt` are the till's.
 */
import type { CountSaleFacts } from '../count-sales.port';

/** A count is saved some time after the person looked, so a sale must have ARRIVED this long before it to be "before". */
const BEFORE_COUNT_MARGIN_MS = 90_000;
/** A sale must have been paid this long after the last count, plus the till's clock error, to be "after". */
const AFTER_COUNT_MARGIN_MS = 30_000;

/**
 * A sale received this close to its own till stamp shows that the till's clock was right when it was sold. Not more than
 * the submit's own margin after the last count (`REPORT_MARGIN_MS`): a slow till's next sale must not look like a late one.
 */
const STAMP_AGREES_MS = 60_000;
/** A till's clock report speaks for a sale that arrived within this time of it. */
const REPORT_SPEAKS_FOR_MS = 600_000;

/** The product's first and last count in use (server clock). A place with no count uses the same two times. */
export interface CountWindow {
  readonly firstCountAt: Date;
  readonly lastCountAt: Date;
}

/** The till's latest clock report. `offsetMs` is server minus till. */
export interface TillClock {
  readonly offsetMs: number;
  readonly reportedAt: Date;
}

type SaleOrder = 'before' | 'after' | 'unclear';

function saleOrder(sale: CountSaleFacts, window: CountWindow, clock: TillClock | null): SaleOrder {
  if (sale.receivedAt.getTime() <= window.firstCountAt.getTime() - BEFORE_COUNT_MARGIN_MS) return 'before';
  if (sale.paidAt === null || clock === null) return 'unclear';
  const surelyAfter = window.lastCountAt.getTime() + AFTER_COUNT_MARGIN_MS + Math.abs(clock.offsetMs);
  const arrivedAfter = sale.receivedAt.getTime() > window.lastCountAt.getTime();
  return arrivedAfter && sale.paidAt.getTime() > surelyAfter ? 'after' : 'unclear';
}

/**
 * Where ERPNext puts a sale relative to the count document, which posts at the cut. ERPNext posts a sale at its
 * `occurredAt`, capped at the moment it is posted. A sale stamped after the cut that arrived before it (a fast till clock)
 * may be capped to either side, so nobody can tell. Nor can they for the first millisecond after the cut: the document
 * posts one microsecond after it, and ERPNext orders equal times by which was saved first.
 */
function erpSideOfCut(sale: CountSaleFacts, cutAt: Date): SaleOrder {
  const sinceCut = sale.occurredAt.getTime() - cutAt.getTime();
  if (sinceCut <= 0) return 'before';
  if (sinceCut === 1) return 'unclear';
  return sale.receivedAt.getTime() > cutAt.getTime() ? 'after' : 'unclear';
}

/** A movement of the product that is not part of the quantity frozen at the cut, or is but may post after it in ERPNext. */
export interface CountMovement {
  readonly id: string;
  readonly quantity: bigint;
  readonly locationId: string;
  readonly inventoryStatus: string;
  /** Part of the frozen expected quantity (visible in the cut snapshot). */
  readonly inCut: boolean;
  /** The sale it belongs to; null for every other movement, and for a sale whose facts are missing. */
  readonly sale: CountSaleFacts | null;
  /** Null = the till reported no clock, or the sale names no till. */
  readonly clock: TillClock | null;
}

export interface CountJudgement {
  readonly unclear: boolean;
  /** Sales after the cut and certainly before the count: they join the frozen expected quantity. */
  readonly included: readonly CountMovement[];
  /**
   * Signed sum of the counted-in sales ERPNext places AFTER the count document. ERPNext applies them itself, so its
   * document must carry the counted quantity minus this sum.
   */
  readonly erpAfterCut: bigint;
}

export function judgeCount(
  cutAt: Date,
  window: CountWindow,
  movements: readonly CountMovement[],
): CountJudgement {
  let unclear = false;
  let erpAfterCut = 0n;
  const included: CountMovement[] = [];
  for (const m of movements) {
    // Anything but a sale after the cut (a receipt, transfer, hand movement, void, return, another correction).
    if (m.sale === null) {
      unclear = true;
      continue;
    }
    const order = m.inCut ? 'before' : saleOrder(m.sale, window, m.clock);
    if (order === 'after') continue;
    const erp = erpSideOfCut(m.sale, cutAt);
    if (order === 'unclear' || erp === 'unclear') {
      unclear = true;
      continue;
    }
    if (!m.inCut) included.push(m);
    if (erp === 'after') erpAfterCut += m.quantity;
  }
  return { unclear, included, erpAfterCut };
}

/** A movement that arrived after submit, with what is known about its sale and the till's clock. */
interface LateMovement {
  readonly stamp: Date;
  readonly sale: CountSaleFacts | null;
  readonly clock: TillClock | null;
}

const reportSpeaksFor = (sale: CountSaleFacts, clock: TillClock): boolean =>
  Math.abs(sale.receivedAt.getTime() - clock.reportedAt.getTime()) <= REPORT_SPEAKS_FOR_MS;

/**
 * Before approval, for a movement that arrived after submit: MAY the submitted count be wrong about it, here or in ERPNext?
 * Nothing is posted yet and a skipped product only costs a recount, so a doubt is enough.
 *
 * A sale that ERPNext does not surely book after the count document would be absorbed by it. A slow till stamps even a new
 * sale before the cut, and ERPNext would then stay too high by that sale (RTV-57).
 *
 * The till's clock: unless a report near its arrival corrects the stamp, the stamp or the corrected stamp alone makes the
 * sale late. A sale with no payment time is taken at its `occurredAt`: to skip every such sale would leave a shop whose
 * till sends no payment times unable to count what it sells.
 */
export function mayBelongToCount(movement: LateMovement, cutAt: Date, lastCountAt: Date): boolean {
  const { sale, clock } = movement;
  if (sale !== null && erpSideOfCut(sale, cutAt) !== 'after') return true;
  if (sale === null || clock === null) return belongsToCount(movement, lastCountAt);
  const stamped = (sale.paidAt ?? sale.occurredAt).getTime();
  const corrected = stamped + clock.offsetMs;
  return (reportSpeaksFor(sale, clock) ? corrected : Math.min(stamped, corrected)) <= lastCountAt.getTime();
}

/**
 * RTV-54: for a sale the count did not judge: MAY its goods have left before the last count, so that the recorded stock
 * takes them off twice? Asked on every read of the figure, long after the till's clock was reported, so a doubt is enough;
 * but a sale that arrived just when its stamp, or its corrected stamp, says it was made proves that stamp right. Every
 * sale `belongsToCount` calls late is one of these.
 */
export function mayHaveBeenCounted(sale: CountSaleFacts, clock: TillClock | null, lastCountAt: Date): boolean {
  const last = lastCountAt.getTime();
  const stamped = (sale.paidAt ?? sale.occurredAt).getTime();
  const arrivedAt = (time: number): boolean => Math.abs(sale.receivedAt.getTime() - time) <= STAMP_AGREES_MS;
  if (clock === null || arrivedAt(stamped)) return stamped <= last;
  const corrected = stamped + clock.offsetMs;
  if (reportSpeaksFor(sale, clock) || arrivedAt(corrected)) return corrected <= last;
  return Math.min(stamped, corrected) <= last;
}

/**
 * After approval, for a movement that arrived after submit: does it belong to the counted period, so that the submitted count is wrong about
 * it? Submit was allowed only once every till had reported, after the last count, that nothing was left to send, so a
 * later sale is normally a new one. One that was still paid before the last count (a sale a till finished after a power
 * cut, or a till that reported wrongly) is not.
 *
 * Only the till's LATEST clock report is kept, and an approved session is judged again on every read, so a clock error of
 * today must not be read into an older sale. In order: a sale that arrived within `STAMP_AGREES_MS` of its own stamp was
 * stamped rightly; a report near its arrival corrects the stamp; otherwise the sale is late only when both the stamp and
 * the corrected stamp say so. A till with no known clock is taken at its word.
 *
 * A new sale that a slow till stamped before the cut is not late: this book is right and only ERPNext, which absorbed the
 * sale into the count, is too high. A finding would offer to correct the wrong book; reconciliation shows it (RTV-57).
 * That holds while the till still reports the clock error. Once its clock is set right, the latest report no longer explains
 * the stamp, and the sale reads as a late one. So the finding of a till sale is never compensated
 * (`late-compensation.rules.ts`): the next count settles it, and that is right in both cases.
 */
export function belongsToCount(movement: LateMovement, lastCountAt: Date): boolean {
  const { sale, clock } = movement;
  const last = lastCountAt.getTime();
  if (sale === null) return movement.stamp.getTime() <= last;
  const stamped = (sale.paidAt ?? sale.occurredAt).getTime();
  const received = sale.receivedAt.getTime();
  if (clock === null || Math.abs(received - stamped) <= STAMP_AGREES_MS) return stamped <= last;
  const corrected = stamped + clock.offsetMs;
  if (reportSpeaksFor(sale, clock)) return corrected <= last;
  return Math.max(stamped, corrected) <= last;
}
