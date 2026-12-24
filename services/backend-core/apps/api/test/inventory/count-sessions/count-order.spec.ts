/** Jira RTV-37 — the pure rules that order sales and counts (`count-order.ts`), at their exact limits. */
import type { CountSaleFacts } from '../../../src/inventory/count-sales.port';
import { belongsToCount, judgeCount, mayBelongToCount, mayHaveBeenCounted, type CountMovement, type TillClock } from '../../../src/inventory/count-sessions/count-order';

const at = (seconds: number): Date => new Date(Date.UTC(2026, 11, 23, 10, 0, 0) + seconds * 1000);
const CUT = at(0);
/** Two places of the product counted a minute apart. */
const window = { firstCountAt: at(600), lastCountAt: at(660) };

const sale = (received: number, occurred: number, paid: number | null = occurred): CountSaleFacts => ({
  saleId: 's', receivedAt: at(received), occurredAt: at(occurred), paidAt: paid === null ? null : at(paid), deviceId: 'd',
});
const moved = (facts: CountSaleFacts | null, over: Partial<CountMovement> = {}): CountMovement => ({
  id: 'm', quantity: -20000n, locationId: 'l', inventoryStatus: 'sellable', inCut: false, sale: facts, clock: clock(0), ...over,
});
/** A clock report made when the submit was possible at the earliest. */
const clock = (offsetMs: number, reported = 720): TillClock => ({ offsetMs, reportedAt: at(reported) });
/** What the rules make of one movement: `in` = expected includes it. */
function verdict(m: CountMovement): 'in' | 'out' | 'unclear' {
  const j = judgeCount(CUT, window, [m]);
  if (j.unclear) return 'unclear';
  return j.included.length === 1 ? 'in' : 'out';
}

describe('judgeCount', () => {
  it.each([
    ['arrived 90 s before the first count', moved(sale(510, 500)), 'in'],
    ['arrived 89 s before the first count', moved(sale(511, 500)), 'unclear'],
    ['arrived between the two counts', moved(sale(630, 620)), 'unclear'],
    ['paid 30 s after the last count', moved(sale(700, 690)), 'unclear'],
    ['paid 31 s after the last count', moved(sale(700, 691)), 'out'],
    ['paid later than the clock error allows for', moved(sale(800, 711), { clock: clock(20_000) }), 'out'],
    ['paid within the clock error, till behind', moved(sale(800, 710), { clock: clock(20_000) }), 'unclear'],
    ['paid within the clock error, till ahead', moved(sale(800, 710), { clock: clock(-20_000) }), 'unclear'],
    ['stamped after the count but arrived before it', moved(sale(655, 900)), 'unclear'],
    ['with no known clock', moved(sale(800, 790), { clock: null }), 'unclear'],
    ['with no payment time', moved(sale(800, 790, null)), 'unclear'],
    ['arrived long before the count, clock and payment time unknown', moved(sale(300, 290, null), { clock: null }), 'in'],
    ['any movement that is not a sale', moved(null), 'unclear'],
  ])('a sale %s', (_name, movement, expected) => {
    expect(verdict(movement)).toBe(expected);
  });

  it('adds back only what ERPNext takes off after the count document', () => {
    const erp = (m: CountMovement): bigint => judgeCount(CUT, window, [m]).erpAfterCut;
    expect(erp(moved(sale(300, 290)))).toBe(-20000n);
    expect(erp(moved(sale(300, 0)))).toBe(0n); // stamped at the cut: ERPNext takes it off first
    expect(judgeCount(CUT, window, [moved(sale(300, 0.001))]).unclear).toBe(true); // may equal the document's own time
    expect(erp(moved(sale(300, 0.002)))).toBe(-20000n);
    expect(erp(moved(sale(800, 790)))).toBe(0n); // after the count: not counted in at all
  });

  it('a sale frozen at the cut but stamped after it is never included twice, and its side in ERPNext is unknown', () => {
    const j = judgeCount(CUT, window, [moved(sale(-60, 60), { inCut: true })]);
    expect(j).toMatchObject({ unclear: true, included: [] });
  });

  it('nothing moved: nothing to add', () => {
    expect(judgeCount(CUT, window, [])).toEqual({ unclear: false, included: [], erpAfterCut: 0n });
  });
});

describe('belongsToCount', () => {
  const last = at(660);
  it('judges a sale by its payment time in server time, and anything else by its stamp', () => {
    expect(belongsToCount({ stamp: at(900), sale: sale(910, 900, 660), clock: clock(0) }, last)).toBe(true);
    expect(belongsToCount({ stamp: at(900), sale: sale(910, 900, 661), clock: clock(0) }, last)).toBe(false);
    expect(belongsToCount({ stamp: at(700), sale: sale(910, 700), clock: clock(-60_000) }, last)).toBe(true); // till a minute fast
    expect(belongsToCount({ stamp: at(650), sale: sale(910, 650, null), clock: null }, last)).toBe(true);
    // The till's clock went an hour fast later; when this sale arrived its stamp was right.
    expect(belongsToCount({ stamp: at(700), sale: sale(705, 700), clock: clock(-3_600_000) }, last)).toBe(false);
  });

  it('corrects a stamp only with a report near the arrival of the sale', () => {
    // A till 100 s slow sells just after the submit (732 s, stamped 632 s): not late, today or on a later read.
    const slow = { stamp: at(632), sale: sale(732, 632) };
    expect(belongsToCount({ ...slow, clock: clock(100_000) }, last)).toBe(false);
    expect(belongsToCount({ ...slow, clock: clock(100_000, 90_000) }, last)).toBe(false);
    // Sold at 900 s, uploaded at 1,400 s; hours later the till's clock is an hour fast.
    const offline = { stamp: at(900), sale: sale(1400, 900) };
    expect(belongsToCount({ ...offline, clock: clock(-3_600_000, 90_000) }, last)).toBe(false);
    // Really sold before the last count by a till that was a minute fast, and uploaded late.
    expect(belongsToCount({ stamp: at(700), sale: sale(910, 700), clock: clock(-60_000) }, last)).toBe(true);
    expect(belongsToCount({ stamp: at(660), sale: null, clock: null }, last)).toBe(true);
    expect(belongsToCount({ stamp: at(661), sale: null, clock: null }, last)).toBe(false);
  });

  it('before approval a doubt is enough: the stamp or the corrected stamp alone makes a sale late', () => {
    // Paid at 600 s by a till 300 s fast, uploaded at 1,400 s.
    const fast = { stamp: at(900), sale: sale(1400, 900) };
    for (const reported of [1400, 90_000]) expect(mayBelongToCount({ ...fast, clock: clock(-300_000, reported) }, CUT, last)).toBe(true);
    // The same till's stamp happens to equal the arrival.
    expect(mayBelongToCount({ stamp: at(900), sale: sale(900, 900), clock: clock(-300_000, 900) }, CUT, last)).toBe(true);
    // A slow till's next sale: a report near it proves it is new; with an old one nobody can tell.
    const slow = { stamp: at(632), sale: sale(732, 632) };
    expect(mayBelongToCount({ ...slow, clock: clock(100_000) }, CUT, last)).toBe(false);
    expect(mayBelongToCount({ ...slow, clock: clock(100_000, 90_000) }, CUT, last)).toBe(true);
    // An ordinary new sale, whenever the till last reported.
    for (const reported of [900, 90_000]) expect(mayBelongToCount({ stamp: at(900), sale: sale(901, 900), clock: clock(0, reported) }, CUT, last)).toBe(false);
  });

  it('before approval a new sale that ERPNext may book before the count document is late too (RTV-57)', () => {
    // Made at 800 s, reported near its arrival; only the slowness of the till differs.
    const late = (stamped: number): boolean =>
      mayBelongToCount({ stamp: at(stamped), sale: sale(800, stamped), clock: clock((800 - stamped) * 1000) }, CUT, last);
    expect([-600, 0, 0.001].map(late)).toEqual([true, true, true]);
    expect([0.002, 300].map(late)).toEqual([false, false]);
    // After approval it is no finding: the count is right here, and only ERPNext is wrong.
    expect(belongsToCount({ stamp: at(-600), sale: sale(800, -600), clock: clock(1_400_000) }, last)).toBe(false);
  });
});

describe('mayHaveBeenCounted (RTV-54)', () => {
  const last = at(660);

  it('a doubt about the clock is enough, today and on a later read', () => {
    // Paid at 600 s by a till 300 s fast (stamped 900 s), uploaded at 1,400 s.
    for (const reported of [1400, 90_000]) expect(mayHaveBeenCounted(sale(1400, 900), clock(-300_000, reported), last)).toBe(true);
    // No clock: the till is taken at its word.
    expect(mayHaveBeenCounted(sale(1400, 900), null, last)).toBe(false);
    expect(mayHaveBeenCounted(sale(1400, 900, 660), null, last)).toBe(true);
    // Hours offline, stamped before the count, and the clock slow today: nobody can tell.
    expect(mayHaveBeenCounted(sale(9000, 632), clock(100_000, 90_000), last)).toBe(true);
  });

  it('a sale that arrived when its stamp or its corrected stamp says so is placed by it', () => {
    // A till 100 s slow sells just after the submit: stamped before the count, corrected to its arrival.
    for (const reported of [732, 90_000]) expect(mayHaveBeenCounted(sale(732, 632), clock(100_000, reported), last)).toBe(false);
    // The till's clock went an hour fast later; when this sale arrived its stamp was right.
    expect(mayHaveBeenCounted(sale(705, 700), clock(-3_600_000, 90_000), last)).toBe(false);
  });

  it('is never false for a sale that belongsToCount calls late', () => {
    const times = [0, 300, 600, 640, 660, 661, 700, 900, 1400];
    let late = 0;
    for (const received of times) for (const paid of times) for (const offset of [-900, -100, -30, 0, 30, 100, 900]) for (const reported of [600, 1400, 90_000]) {
      const facts = sale(received, 1400, paid);
      const till = clock(offset * 1000, reported);
      if (!belongsToCount({ stamp: facts.occurredAt, sale: facts, clock: till }, last)) continue;
      late += 1;
      expect(mayHaveBeenCounted(facts, till, last)).toBe(true);
    }
    expect(late).toBeGreaterThan(100);
  });
});
