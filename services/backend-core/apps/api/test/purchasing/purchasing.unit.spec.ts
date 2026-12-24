/**
 * RT-1691 (W10 I-10b) — the pure parts of the purchasing module: exact-decimal arithmetic and the posting state
 * projection. No database.
 */
import { fromScaled, lineCostOf, toScaled } from '../../src/purchasing/purchasing.money';
import { postingStateBody } from '../../src/purchasing/purchasing.projection';

describe('RT-1691 purchasing money', () => {
  it('scales a decimal exactly and refuses more fractional digits than the scale', () => {
    expect(toScaled('3', 4)).toBe(30000n);
    expect(toScaled('0.5', 4)).toBe(5000n);
    expect(toScaled('1.2345', 4)).toBe(12345n);
    expect(toScaled('1.23456', 4)).toBeNull();
    expect(toScaled('-1', 4)).toBeNull();
    expect(toScaled('1e3', 4)).toBeNull();
    expect(fromScaled(12345n, 4)).toBe('1.2345');
    expect(fromScaled(5n, 2)).toBe('0.05');
    expect(fromScaled(0n, 2)).toBe('0.00');
  });

  it('rounds a line cost half up to two decimals', () => {
    expect(fromScaled(lineCostOf(toScaled('3', 4)!, toScaled('2.345', 6)!), 2)).toBe('7.04');
    expect(fromScaled(lineCostOf(toScaled('3', 4)!, toScaled('2.3449', 6)!), 2)).toBe('7.03');
    expect(fromScaled(lineCostOf(toScaled('0.0001', 4)!, toScaled('0.000001', 6)!), 2)).toBe('0.00');
    expect(fromScaled(lineCostOf(toScaled('9999999999999.9999', 4)!, toScaled('9999999999999.999999', 6)!), 2)).toMatch(/^\d+\.\d{2}$/);
  });
});

describe('RT-1691 posting state projection', () => {
  const at = new Date('2026-12-03T10:00:00.000Z');
  it('maps every posting row status to the contract state', () => {
    expect(postingStateBody(undefined, 'Purchase Receipt')).toEqual({ status: 'not_enabled' });
    expect(postingStateBody({ status: 'pending', documentRef: null, rejectionCategory: null, updatedAt: at, resendRef: null }, 'Purchase Receipt')).toEqual({
      status: 'pending',
      updatedAt: at.toISOString(),
    });
    expect(
      postingStateBody(
        { status: 'posted', documentRef: '{"doctype":"Purchase Receipt","name":"MAT-PRE-0001"}', rejectionCategory: null, updatedAt: at, resendRef: null },
        'Purchase Receipt',
      ),
    ).toEqual({ status: 'posted', erpDocument: { doctype: 'Purchase Receipt', name: 'MAT-PRE-0001' }, updatedAt: at.toISOString() });
    expect(postingStateBody({ status: 'posted', documentRef: 'MAT-PRE-0002', rejectionCategory: null, updatedAt: at, resendRef: null }, 'Purchase Receipt')).toMatchObject({
      erpDocument: { doctype: 'Purchase Receipt', name: 'MAT-PRE-0002' },
    });
    expect(postingStateBody({ status: 'failed_transient', documentRef: null, rejectionCategory: null, updatedAt: at, resendRef: null }, 'Purchase Receipt')).toEqual({
      status: 'failed',
      updatedAt: at.toISOString(),
    });
    expect(
      postingStateBody({ status: 'permanently_rejected', documentRef: null, rejectionCategory: 'unmapped_item', updatedAt: at, resendRef: null }, 'Purchase Receipt'),
    ).toEqual({ status: 'rejected', reason: 'unmapped_item', updatedAt: at.toISOString() });
    const resendRef = '0c200000-0000-7000-8000-000000000001';
    expect(
      postingStateBody({ status: 'permanently_rejected', documentRef: null, rejectionCategory: 'validation', updatedAt: at, resendRef }, 'Purchase Receipt'),
    ).toMatchObject({ status: 'rejected', resendRef });
    expect(
      postingStateBody({ status: 'permanently_rejected', documentRef: null, rejectionCategory: 'something_new', updatedAt: at, resendRef: null }, 'Purchase Receipt'),
    ).toMatchObject({ status: 'rejected', reason: 'other' });
  });
});
