/**
 * RTV-101 — one shift close can name at most 500 void payouts and 50 cash exceptions
 * (`pos-shifts.openapi.yaml`). The till refuses to START a payout, or to record an exception, past
 * them, so it never records a close that cannot be sent. A payout already started always finishes.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  CASH_VOID_EXCEPTIONS_MAX,
  CASH_VOID_PAYOUTS_MAX,
} from '../../../shared/shift-cashup/void-cash-limits.js';
import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import {
  createSaleVoidPayoutRepository,
  type SaleVoidPayoutRepository,
} from '../sale-void-payout-repository.js';
import { createSaleVoidRepository } from '../sale-void-repository.js';
import { APPROVAL_B, newVoidEntry } from './__helpers__/sale-void-fixture.js';
import { createHarness, type PayoutHarness } from './__helpers__/sale-void-payout-harness.js';
import {
  SHIFT_A,
  journalVoid,
  newClaim,
  newException,
  openShift,
  seedApproval,
} from './__helpers__/sale-void-payout-fixture.js';

let db: SqlJsDatabase;

beforeAll(async () => {
  await initSalesSyncSql();
});

beforeEach(() => {
  db = freshSalesSyncDb();
});

afterEach(() => {
  db.close();
});

/** A payout service whose shift already holds `counts` claims and exceptions. */
function withCounts(counts: {
  claims?: number;
  exceptions?: number;
  open?: number;
}): PayoutHarness {
  return createHarness(db, undefined, undefined, (deps) => ({
    ...deps,
    payouts: Object.assign(Object.create(deps.payouts) as SaleVoidPayoutRepository, {
      countShiftClaims: () => counts.claims ?? 0,
      countShiftExceptions: () => counts.exceptions ?? 0,
      ...(counts.open === undefined ? {} : { countOpenClaims: () => counts.open }),
    }),
  }));
}

const LIMIT = { kind: 'refused', reason: 'payout_shift_limit' };
const start = { void_id: 'v1', action: 'start' } as const;
const manual = { void_id: 'v1', action: 'manual' } as const;
const exception = { void_id: 'v1', approval_id: APPROVAL_B };

describe('the shift limit of void cash', () => {
  it('refuses to start a payout at the limit: no claim, no kick', async () => {
    journalVoid(db, 'confirmed');
    openShift(db);
    const h = withCounts({ claims: CASH_VOID_PAYOUTS_MAX });
    expect(await h.service.payOut(start)).toEqual(LIMIT);
    expect(h.kicks).toBe(0);
    expect(h.payouts.readClaim('v1')).toBeNull();
  });

  it('starts the last payout below the limit', async () => {
    journalVoid(db, 'confirmed');
    openShift(db);
    const h = withCounts({ claims: CASH_VOID_PAYOUTS_MAX - 1 });
    expect(await h.service.payOut(start)).toEqual({ kind: 'paid_out' });
  });

  it('lets a payout already started finish at the limit', async () => {
    journalVoid(db, 'confirmed');
    openShift(db);
    const before = withCounts({});
    before.state.kick = () => Promise.resolve('failed');
    await before.service.payOut(start);
    const h = withCounts({ claims: CASH_VOID_PAYOUTS_MAX });
    h.state.now = '2026-06-07T13:01:00.000Z';
    expect(await h.service.payOut(manual)).toEqual({ kind: 'paid_out' });
  });

  it.each([
    { exceptions: CASH_VOID_EXCEPTIONS_MAX },
    { exceptions: CASH_VOID_EXCEPTIONS_MAX - 1, open: 1 },
  ])('refuses to start a payout with no place left for its exception: %o', async (counts) => {
    journalVoid(db, 'confirmed');
    openShift(db);
    const h = withCounts(counts);
    expect(await h.service.payOut(start)).toEqual(LIMIT);
    expect(h.kicks).toBe(0);
  });

  it('keeps the place of an unsettled payout from another void, and gives it to that payout', async () => {
    journalVoid(db, 'confirmed');
    openShift(db);
    const before = withCounts({});
    before.state.kick = () => Promise.resolve('failed');
    await before.service.payOut(start);
    const h = withCounts({ exceptions: CASH_VOID_EXCEPTIONS_MAX - 1 });
    // The next day: neither the drawer nor `manual` can settle it any more, a manager still can.
    h.state.now = '2026-06-08T13:01:00.000Z';
    journalVoid(db, 'refused', 2);
    expect(await h.service.recordCashException({ ...exception, void_id: 'v2' })).toEqual(LIMIT);
    expect(await h.service.payOut(manual)).toEqual({ kind: 'refused', reason: 'payout_wrong_day' });
    expect(await h.service.recordCashException(exception)).toMatchObject({
      kind: 'exception_recorded',
    });
    expect(h.payouts.countOpenClaims(newClaim().scope)).toBe(0);
  });

  it('records the exception on the started payout, not on an older refused void of the same sale', async () => {
    journalVoid(db, 'refused');
    openShift(db);
    createSaleVoidRepository(handleFor(db)).insert(
      newVoidEntry(2, { saleId: 'sale-1', approvalId: '0190f5a2-7b3c-7d4e-8f90-0000000000a2' }),
    );
    createSaleVoidRepository(handleFor(db)).markConfirmed({
      voidId: 'v2',
      now: '2026-06-07T10:07:00.000Z',
      voidRef: '0190f5a2-7b3c-7d4e-8f90-0000000000d1',
    });
    const h = withCounts({});
    h.state.kick = () => Promise.resolve('failed');
    await h.service.payOut({ ...start, void_id: 'v2' });
    h.state.now = '2026-06-08T13:01:00.000Z';
    expect(await h.service.recordCashException(exception)).toEqual({
      kind: 'refused',
      reason: 'payout_started',
    });
    expect(h.consumed).toEqual([]);
    expect(await h.service.recordCashException({ ...exception, void_id: 'v2' })).toMatchObject({
      kind: 'exception_recorded',
    });
    expect(h.payouts.countOpenClaims(newClaim().scope)).toBe(0);
  });

  it('refuses an exception at the limit and spends no approval', async () => {
    journalVoid(db, 'refused');
    openShift(db);
    const h = withCounts({ exceptions: CASH_VOID_EXCEPTIONS_MAX });
    expect(await h.service.recordCashException(exception)).toEqual(LIMIT);
    expect(h.consumed).toEqual([]);
    expect(h.record()).toBeNull();
  });

  it('records the last exception below the limit', async () => {
    journalVoid(db, 'refused');
    openShift(db);
    const h = withCounts({ exceptions: CASH_VOID_EXCEPTIONS_MAX - 1 });
    expect(await h.service.recordCashException(exception)).toMatchObject({
      kind: 'exception_recorded',
    });
  });

  it('counts the claims and the exceptions of that shift only', () => {
    const payouts = createSaleVoidPayoutRepository(handleFor(db));
    openShift(db);
    journalVoid(db, 'refused', 1);
    seedApproval(db);
    payouts.insertFrom(() => newException());
    journalVoid(db, 'confirmed', 2);
    payouts.startClaim(newClaim({ voidId: 'v2', saleId: 'sale-2' }));
    expect(payouts.countShiftClaims(SHIFT_A)).toBe(1);
    expect(payouts.countShiftExceptions(SHIFT_A)).toBe(1);
    expect(payouts.countShiftClaims('another-shift')).toBe(0);
    expect(payouts.countShiftExceptions('another-shift')).toBe(0);
  });
});
