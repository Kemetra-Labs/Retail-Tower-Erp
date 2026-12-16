/**
 * RT-1836 — the record side and the `lostDemand:record` IPC handler. The renderer is never trusted:
 *   • a session is required; with none nothing is parsed or written;
 *   • only a closed object with an enum reason and kind, exactly the one subject field the kind names
 *     (UUID product id, 1..200-character barcode, screened 2..60-character description) and an integer
 *     quantity 1..99 is queued; anything else is a generic `invalid_request`;
 *   • a description that fails the PII screen is `pii_suspected` and is never written or echoed;
 *   • main adds the pairing scope, the event key, the store business day and the instant; unpaired is refused;
 *   • a write failure is `failed` and never throws.
 */
import { describe, expect, it, vi } from 'vitest';

import { registerLostDemandHandlers } from '../../ipc/lost-demand.js';
import {
  admittedCashierOf,
  createLostDemandRecorder,
  parseLostDemandRequest,
} from '../event-recorder.js';
import type { EnqueueLostDemandInput } from '../event-store.js';
import { LOST_DEMAND_IPC_CHANNELS } from '../../../shared/lost-demand/types.js';

const PRODUCT = '0192F5A2-3B4C-7D8E-9F01-0000000000F1';
const CASHIER = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const SCOPE = { tenantId: 'tenant-1', branchId: 'branch-1', terminalId: 'terminal-1' };

function harness(
  o: {
    scope?: typeof SCOPE | null;
    failWrite?: boolean;
    session?: boolean;
    cashier?: string | null;
  } = {},
) {
  const queued: EnqueueLostDemandInput[] = [];
  const onError = vi.fn();
  const record = createLostDemandRecorder({
    store: {
      enqueue: (input) => {
        if (o.failWrite === true) throw new Error('SQLITE_FULL');
        queued.push(input);
      },
    },
    scope: () => Promise.resolve(o.scope === undefined ? SCOPE : o.scope),
    // 23:30 UTC on 15 Dec is 01:30 on 16 Dec in Cairo: the store's day, not UTC.
    now: () => new Date('2026-12-15T23:30:00.000Z'),
    cashierUserId: () => o.cashier ?? null,
    mintId: () => 'event-id-0000000000000000000000000001',
    onError,
  });
  const handlers = new Map<string, (event: unknown, req: unknown) => Promise<unknown>>();
  registerLostDemandHandlers(
    {
      handle: (channel: string, fn: (event: unknown, req: unknown) => Promise<unknown>) => {
        handlers.set(channel, fn);
      },
    } as never,
    { record, hasSession: () => o.session !== false },
  );
  const invoke = (req: unknown) => handlers.get(LOST_DEMAND_IPC_CHANNELS.RECORD)?.({}, req);
  return { queued, onError, invoke, handlers };
}

describe('RT-1836 — lostDemand:record', () => {
  it('registers exactly the one channel', () => {
    expect([...harness().handlers.keys()]).toEqual(['lostDemand:record']);
  });

  it('queues a valid barcode request with main-owned scope, key, store day and instant', async () => {
    const h = harness();
    await expect(
      h.invoke({
        item_kind: 'barcode',
        barcode: ' 6221000000099 ',
        reason: 'not_carried',
        quantity: 2,
      }),
    ).resolves.toEqual({ kind: 'recorded' });
    expect(h.queued).toEqual([
      {
        clientEventId: 'event-id-0000000000000000000000000001',
        scope: SCOPE,
        subject: { item_kind: 'barcode', barcode: '6221000000099' },
        reason: 'not_carried',
        quantity: 2,
        businessDay: '2026-12-16',
        at: '2026-12-15T23:30:00.000Z',
        cashierUserId: null,
      },
    ]);
  });

  it('RT-1845: stamps the admitted cashier read at record time', async () => {
    const h = harness({ cashier: CASHIER });
    await h.invoke({ item_kind: 'barcode', barcode: '1', reason: 'not_carried', quantity: 1 });
    expect(h.queued.map((q) => q.cashierUserId)).toEqual([CASHIER]);
  });

  it('queues a product (id lower-cased) and a screened, normalised description', async () => {
    const h = harness();
    await h.invoke({
      item_kind: 'product',
      product_id: PRODUCT,
      reason: 'out_of_stock',
      quantity: 1,
    });
    await h.invoke({
      item_kind: 'text',
      description: '  blue   umbrella ',
      reason: 'not_carried',
      quantity: 99,
    });
    expect(h.queued.map((q) => q.subject)).toEqual([
      { item_kind: 'product', product_id: PRODUCT.toLowerCase() },
      { item_kind: 'text', description: 'blue umbrella' },
    ]);
  });

  it('refuses without a session and writes nothing', async () => {
    const h = harness({ session: false });
    await expect(
      h.invoke({ item_kind: 'barcode', barcode: '1', reason: 'not_carried', quantity: 1 }),
    ).resolves.toEqual({ kind: 'refused', reason: 'no_session' });
    expect(h.queued).toEqual([]);
  });

  const valid = {
    item_kind: 'barcode',
    barcode: '6221000000099',
    reason: 'not_carried',
    quantity: 1,
  };
  it.each([
    ['null', null],
    ['an array', [valid]],
    ['a string', 'barcode'],
    ['an unknown kind', { ...valid, item_kind: 'service' }],
    ['an unknown reason', { ...valid, reason: 'expired' }],
    ['a missing reason', { item_kind: 'barcode', barcode: '1', quantity: 1 }],
    ['quantity 0', { ...valid, quantity: 0 }],
    ['quantity 100', { ...valid, quantity: 100 }],
    ['a fractional quantity', { ...valid, quantity: 1.5 }],
    ['a string quantity', { ...valid, quantity: '1' }],
    ['a missing quantity', { item_kind: 'barcode', barcode: '1', reason: 'not_carried' }],
    ['a second subject field', { ...valid, description: 'xx' }],
    ['a null second subject field', { ...valid, product_id: null }],
    ['a smuggled tenant', { ...valid, tenant_id: 'tenant-2' }],
    ['a smuggled event key', { ...valid, client_event_id: 'x' }],
    ['an empty barcode', { ...valid, barcode: '   ' }],
    ['a barcode over 200 characters', { ...valid, barcode: '9'.repeat(201) }],
    ['a barcode with a control character', { ...valid, barcode: '12\n34' }],
    ['a barcode with a bidi override', { ...valid, barcode: '12\u202e34' }],
    ['a barcode with a bidi isolate', { ...valid, barcode: '\u206612 34\u2069' }],
    ['a non-string barcode', { ...valid, barcode: 12 }],
    [
      'a product id that is not a UUID',
      { item_kind: 'product', product_id: 'p-1', reason: 'out_of_stock', quantity: 1 },
    ],
    [
      'a product request carrying a barcode',
      { item_kind: 'product', barcode: '1', reason: 'out_of_stock', quantity: 1 },
    ],
  ])('refuses %s as invalid_request and writes nothing', async (_name, req) => {
    const h = harness();
    await expect(h.invoke(req)).resolves.toEqual({ kind: 'refused', reason: 'invalid_request' });
    expect(h.queued).toEqual([]);
  });

  it.each([
    ['a phone number', 'call 01012345678'],
    ['an honorific and a name', 'Mr Smith'],
    ['an email', 'a@b.com'],
    ['over 60 characters', 'x'.repeat(61)],
    ['a huge raw value', 'x'.repeat(10_000)],
  ])(
    'refuses a description with %s as pii_suspected, never echoing it',
    async (_name, description) => {
      const h = harness();
      const answer = await h.invoke({
        item_kind: 'text',
        description,
        reason: 'not_carried',
        quantity: 1,
      });
      expect(answer).toEqual({ kind: 'refused', reason: 'pii_suspected' });
      expect(JSON.stringify(answer)).not.toContain(description.slice(0, 6));
      expect(h.queued).toEqual([]);
    },
  );

  it('refuses a one-character description as too_short', async () => {
    const h = harness();
    await expect(
      h.invoke({ item_kind: 'text', description: ' a ', reason: 'not_carried', quantity: 1 }),
    ).resolves.toEqual({ kind: 'refused', reason: 'too_short' });
  });

  it('refuses while unpaired, and reports a write failure as failed without throwing', async () => {
    await expect(harness({ scope: null }).invoke(valid)).resolves.toEqual({
      kind: 'refused',
      reason: 'failed',
    });
    const h = harness({ failWrite: true });
    await expect(h.invoke(valid)).resolves.toEqual({ kind: 'refused', reason: 'failed' });
    expect(h.onError).toHaveBeenCalledTimes(1);
  });

  it('parseLostDemandRequest is pure and returns the request without a key, scope or day', () => {
    expect(parseLostDemandRequest(valid)).toEqual({
      ok: true,
      request: {
        item_kind: 'barcode',
        barcode: '6221000000099',
        reason: 'not_carried',
        quantity: 1,
      },
    });
  });
});

describe('RT-1845 — admittedCashierOf', () => {
  const admitted = {
    role: 'cashier' as const,
    user_id: CASHIER.toUpperCase(),
    admission_id: 'adm-1',
  };
  it('returns the lower-cased user id of a cashier holding a server admission', () => {
    expect(admittedCashierOf(admitted)).toBe(CASHIER);
  });
  it.each([
    ['no session', null],
    ['a manager', { ...admitted, role: 'manager' }],
    ['an offline sign-in with no admission', { role: 'cashier', user_id: CASHIER }],
    ['an empty admission', { ...admitted, admission_id: '' }],
    ['a null admission', { ...admitted, admission_id: null }],
    ['a missing user id', { ...admitted, user_id: null }],
    ['a user id that is not a UUID', { ...admitted, user_id: 'cashier-7' }],
  ])('returns null for %s', (_name, record) => {
    expect(admittedCashierOf(record as never)).toBeNull();
  });
});
