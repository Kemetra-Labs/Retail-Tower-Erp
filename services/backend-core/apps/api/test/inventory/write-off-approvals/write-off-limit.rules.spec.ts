/** RTV-28: when a manual write-off needs a second person, and who that may be (pure rules). */
import {
  approvalNeeded,
  approverRefusal,
  mayReject,
  writeOffLimitOf,
  writeOffValue,
  type WriteOffValue,
} from '../../../src/inventory/write-off-approvals/write-off-limit.rules';

const EGP = (amount: string) => ({ amount, currencyCode: 'EGP' });
const PRODUCT = '0198b000-0000-7000-8000-000000000001';
const value = (quantity: string, price: string): WriteOffValue =>
  writeOffValue({ tenantProductRef: PRODUCT, quantity, stockingUnit: 'each', price: EGP(price) });
const limit = (amount: string) => writeOffLimitOf({ mode: 'limit', amount });
const NONE = writeOffLimitOf({ mode: 'none', amount: null });

const needed = (
  setting: ReturnType<typeof limit>,
  values: WriteOffValue[],
  extra: Partial<Parameters<typeof approvalNeeded>[0]> = {},
) =>
  approvalNeeded({
    kind: 'write_off',
    limit: setting,
    lines: values.map((v) => ({ value: v, status: 'sellable' as const })),
    recentTotal: 0n,
    recorderIsSenior: true,
    ...extra,
  });

describe('the limit in effect', () => {
  it.each<[string, { mode: string | null; amount: string | null } | undefined]>([
    ['no row', undefined],
    ['an empty mode', { mode: null, amount: null }],
    ['an empty mode with an amount', { mode: null, amount: '500' }],
    ['a limit of zero', { mode: 'limit', amount: '0.0000' }],
    ['a limit with no amount', { mode: 'limit', amount: null }],
    ['an unreadable amount', { mode: 'limit', amount: 'NaN' }],
    ['a negative amount', { mode: 'limit', amount: '-1' }],
    ['an unknown mode', { mode: 'off', amount: null }],
  ])('%s: even the smallest write-off needs approval', (_name, row) => {
    const setting = writeOffLimitOf(row);
    expect(needed(setting, [value('-0.0001', '0.0001')])).toBe('always');
    expect(needed(setting, [value('-1', '0')])).toBe('always');
  });

  it('only an explicit none turns the check off', () => {
    expect(needed(NONE, [value('-1000000', '1000000')])).toBeNull();
    expect(needed(NONE, [value('-1', '0')])).toBeNull();
  });
});

describe('above zero', () => {
  it.each([
    ['500', '-1', '500', null],
    ['500', '-1', '500.0001', 'over_limit'],
    ['500', '-0.0001', '5000000.0001', 'over_limit'],
    ['500.0000', '-20', '10', null],
  ])('limit %s, quantity %s at %s: %s', (amount, quantity, price, expected) => {
    expect(needed(limit(amount), [value(quantity, price)])).toBe(expected);
  });

  it('adds the lines together, and what the person already wrote off', () => {
    expect(needed(limit('500'), [value('-1', '250'), value('-1', '250')])).toBeNull();
    expect(needed(limit('500'), [value('-1', '250'), value('-1', '250.01')])).toBe('over_limit');
    const spent = value('-1', '400');
    if (!spent.known) throw new Error('expected a known value');
    expect(needed(limit('500'), [value('-1', '100')], { recentTotal: spent.value })).toBeNull();
    expect(needed(limit('500'), [value('-1', '100.01')], { recentTotal: spent.value })).toBe('over_limit');
  });

  it('one line of unknown value is enough', () => {
    expect(needed(limit('500'), [value('-1', '1'), value('-1', '0')])).toBe('unknown_value');
  });
});

describe('the value of a write-off', () => {
  const base = { tenantProductRef: PRODUCT, quantity: '-2', stockingUnit: 'each', price: EGP('3') };
  it.each([
    ['no product', { ...base, tenantProductRef: null }, 'no_product'],
    ['no price', { ...base, price: null }, 'no_price'],
    ['a price of zero', { ...base, price: EGP('0.0000') }, 'zero_price'],
    ['another currency', { ...base, price: { amount: '3', currencyCode: 'USD' } }, 'currency'],
    ['kilograms', { ...base, stockingUnit: 'kg' }, 'unit'],
    ['cartons', { ...base, stockingUnit: 'carton' }, 'unit'],
  ])('is unknown for %s', (_name, input, cause) => {
    expect(writeOffValue(input)).toEqual({ known: false, cause });
  });

  it.each(['each', 'EA', ' Piece ', 'pcs', 'PC', 'unit', 'Nos', 'قطعة', 'قطعه'])('is known for the unit "%s"', (stockingUnit) => {
    expect(writeOffValue({ ...base, stockingUnit })).toEqual({ known: true, value: 600_000_000n });
  });
});

describe('held stock with the check off', () => {
  const lines = (status: 'quality_hold' | 'recall_hold' | 'damaged') => ({ lines: [{ value: value('-1', '1'), status }] });
  it('still waits when a store manager records it', () => {
    expect(needed(NONE, [], { ...lines('quality_hold'), recorderIsSenior: false })).toBe('held_stock');
    expect(needed(limit('500'), [], { ...lines('recall_hold'), recorderIsSenior: false })).toBe('held_stock');
  });
  it('does not for an owner or tenant admin, nor for other statuses', () => {
    expect(needed(NONE, [], lines('quality_hold'))).toBeNull();
    expect(needed(NONE, [], { ...lines('damaged'), recorderIsSenior: false })).toBeNull();
  });
});

describe('who may approve', () => {
  const ask = (
    recorderRole: string | null,
    approverRole: string | null,
    status: 'sellable' | 'damaged' | 'expired' | 'quality_hold' | 'recall_hold' = 'sellable',
    approverId = 'b',
  ) =>
    approverRefusal(
      { kind: 'write_off', recorderId: 'A', barredApproverId: null, statuses: ['sellable', status] },
      { recorderRole, approverId, approverRole },
    );

  it.each(['owner', 'tenant_admin', 'store_manager'])('never the recorder, as %s', (role) => {
    expect(ask(role, role, 'sellable', 'a')).toBe('own_request');
  });

  it.each([null, 'store_staff', 'accountant'])('not someone whose role here is %s', (role) => {
    expect(ask('store_manager', role)).toBe('not_an_approver');
  });

  it('another manager for ordinary stock', () => {
    expect(ask('store_manager', 'store_manager')).toBeNull();
    expect(ask('owner', 'store_manager')).toBeNull();
  });

  it.each(['damaged', 'expired', 'quality_hold', 'recall_hold'] as const)(
    '%s stock: the recorder or the approver is an owner or tenant admin',
    (status) => {
      expect(ask('store_manager', 'store_manager', status)).toBe('needs_owner_or_admin');
      expect(ask('owner', 'store_manager', status)).toBeNull();
      expect(ask('tenant_admin', 'store_manager', status)).toBeNull();
      expect(ask('store_manager', 'tenant_admin', status)).toBeNull();
      // Demoted since, or a platform admin who is not a member.
      expect(ask(null, 'store_manager', status)).toBe('needs_owner_or_admin');
    },
  );
});

describe('a transfer closed short', () => {
  const ask = (recorderRole: string | null, approverRole: string | null, approverId = 'b') =>
    approverRefusal(
      { kind: 'transfer_short_close', recorderId: 'A', barredApproverId: 'D', statuses: ['sellable'] },
      { recorderRole, approverId, approverRole },
    );

  it('waits for an owner or tenant admin whenever the limit alone would let it pass', () => {
    const close = { kind: 'transfer_short_close' as const, recorderIsSenior: false };
    expect(needed(NONE, [], close)).toBe('needs_owner_or_admin');
    expect(needed(NONE, [], { ...close, recorderIsSenior: true })).toBeNull();
    expect(needed(limit('100'), [value('1', '10')], close)).toBe('needs_owner_or_admin');
    expect(needed(limit('5'), [value('1', '10')], close)).toBe('over_limit');
    expect(needed(limit('0'), [value('1', '10')], close)).toBe('always');
  });

  it('is never decided by two store managers', () => {
    expect(ask('store_manager', 'store_manager')).toBe('needs_owner_or_admin');
    expect(ask('owner', 'store_manager')).toBeNull();
    expect(ask('store_manager', 'tenant_admin')).toBeNull();
    expect(ask(null, 'store_manager')).toBe('needs_owner_or_admin');
  });

  it('is not approved by whoever dispatched it, who may only reject it', () => {
    expect(ask('store_manager', 'owner', 'd')).toBe('dispatched_transfer');
    expect(mayReject(ask('store_manager', 'owner', 'd'))).toBe(true);
    // Named only when nothing else is in the way.
    expect(ask('store_manager', 'store_manager', 'd')).toBe('needs_owner_or_admin');
    expect(ask('owner', 'store_staff', 'd')).toBe('not_an_approver');
    expect(mayReject('needs_owner_or_admin')).toBe(false);
    expect(mayReject('own_request')).toBe(false);
  });
});
