/**
 * RTV-152 — a return on any till of the store: a sale this till did not make is found in the
 * store's sale history, proven cash by the server alone, and can never be refunded twice from here.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { wireItem, wirePage } from '../../sale-history/__tests__/__helpers__/wire-fixtures.js';
import {
  ENVELOPE,
  LINE_A,
  SALE_REF,
  SHIFT_REF,
  errorBody,
  initReturnsSql,
  jsonResponse,
  returnsHarness,
  saleBody,
  seedSyncedSale,
  type ReturnsHarness,
} from './__helpers__/returns-fixture.js';

/** A number another till printed, and one this till printed (both carry their day). */
const ELSEWHERE = 'T2-2026-10-04-000007';
const LOCAL_ID = 'T1-2026-10-04-000001';
const LOCAL = `SN-${LOCAL_ID}`;
const OTHER_REF = '0190f5a2-7b3c-7d4e-8f90-0000000000c1';
const OTHER_REF_2 = '0190f5a2-7b3c-7d4e-8f90-0000000000c2';

beforeAll(async () => {
  await initReturnsSql();
});

let h: ReturnsHarness;
afterEach(() => {
  h.close();
});

const historyItem = (saleRef: string, saleNumber: string) =>
  wireItem({ saleRef, saleNumber, posTotal: '65.00' });

/** The store holds these sales; a readSale answers with the asked ref. */
function store(items: ReturnType<typeof historyItem>[]): ReturnsHarness {
  h = returnsHarness();
  h.backend.onHistory = () => jsonResponse(200, wirePage({ items }));
  h.backend.saleFor = (saleRef) => saleBody({ saleRef });
  return h;
}

const lines = [{ lineRef: LINE_A, quantity: 1 }];
const submitElsewhere = () => h.service.submit({ saleNumber: ELSEWHERE, lines });

const reads = () => h.backend.calls.filter((c) => c.url.includes('/sales/') && c.method === 'GET');
const searches = () => h.backend.calls.filter((c) => c.url.includes('/sale-history'));
const journalRows = () =>
  h.db.exec('SELECT sale_id, server_sale_ref, sale_number FROM return_journal')[0]?.values ?? [];

describe('a sale another till made', () => {
  it('is searched in the store by its number, one day either side, with the manager envelope', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    await expect(h.service.lookup({ saleNumber: ELSEWHERE })).resolves.toMatchObject({
      kind: 'ok',
      sale: { saleRef: OTHER_REF },
    });
    const url = new URL(searches()[0]?.url ?? '');
    expect(url.searchParams.get('sale_number')).toBe(ELSEWHERE);
    expect(url.searchParams.get('from')).toBe('2026-10-03');
    expect(url.searchParams.get('to')).toBe('2026-10-05');
    expect(searches()[0]?.headers['Authorization']).toBe(`Bearer ${ENVELOPE}`);
  });

  it('is journaled under the server ref, returned, paid out and printed here', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    const res = await submitElsewhere();
    expect(res.kind).toBe('confirmed');
    expect(journalRows()).toEqual([[OTHER_REF, OTHER_REF, ELSEWHERE]]);
    if (res.kind !== 'confirmed') return;
    const paid = await h.service.payout({ returnId: res.ret.returnId, action: 'start' });
    expect(paid.kind).toBe('paid_out');
    expect(h.drawer.kicks).toBe(1);
    expect(h.printer.textOf(0)).toContain(ELSEWHERE);
  });

  it('a row the server answers with another number is not trusted', async () => {
    store([historyItem(OTHER_REF, 'T3-2026-10-04-000007')]);
    await expect(h.service.lookup({ saleNumber: ELSEWHERE })).resolves.toEqual({
      kind: 'refused',
      reason: 'sale_not_found',
    });
    expect(reads()).toHaveLength(0);
  });

  it('is not found when the store has no sale with the number', async () => {
    store([]);
    await expect(h.service.lookup({ saleNumber: ELSEWHERE })).resolves.toEqual({
      kind: 'refused',
      reason: 'sale_not_found',
    });
  });

  it('is not searched for a number that carries no day', async () => {
    store([]);
    await expect(h.service.lookup({ saleNumber: '000007' })).resolves.toEqual({
      kind: 'refused',
      reason: 'sale_not_found',
    });
    expect(h.backend.calls).toHaveLength(0);
  });

  it('is refused offline, with nothing read or journaled', async () => {
    store([]);
    h.backend.onHistory = () => jsonResponse(503, {});
    await expect(submitElsewhere()).resolves.toMatchObject({ reason: 'offline' });
    expect(journalRows()).toEqual([]);
    expect(reads()).toHaveLength(0);
  });

  it('is refused unauthorized when the server refuses the search', async () => {
    store([]);
    h.backend.onHistory = () => jsonResponse(401, errorBody('unauthorized'));
    await expect(h.service.lookup({ saleNumber: ELSEWHERE })).resolves.toMatchObject({
      reason: 'unauthorized',
    });
  });

  it.each([
    [
      'a card part',
      [
        { method: 'cash', amount: '20.0000' },
        { method: 'card_external', amount: '45.0000' },
      ],
      'card_tender_blocked',
    ],
    ['no tender', [], 'tender_unknown'],
  ] as const)('with %s on the server is never paid in cash', async (_name, tenders, reason) => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    h.backend.saleFor = (saleRef) => saleBody({ saleRef, tenders: [...tenders] });
    await expect(submitElsewhere()).resolves.toMatchObject({ reason });
    expect(journalRows()).toEqual([]);
    expect(h.backend.returnCalls()).toHaveLength(0);
  });

  it('a chosen ref the store does not list is refused', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    await expect(
      h.service.lookup({ saleNumber: ELSEWHERE, saleRef: OTHER_REF_2 }),
    ).resolves.toMatchObject({ reason: 'sale_not_found' });
  });

  it('a return left unconfirmed blocks a second one of the same sale', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    h.backend.onReturn = () => Promise.reject(new TypeError('socket hang up'));
    await expect(submitElsewhere()).resolves.toMatchObject({ kind: 'unconfirmed' });
    h.backend.onReturn = (call, backend) => backend.recordIdempotently(call);
    await expect(submitElsewhere()).resolves.toMatchObject({
      reason: 'unresolved_return_exists',
    });
    expect(h.backend.returnCalls()).toHaveLength(1);
    expect(journalRows()).toHaveLength(1);
  });
});

describe('two tills that share a number', () => {
  it('lists both and takes nothing until the manager picks one', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE), historyItem(OTHER_REF_2, ELSEWHERE)]);
    await expect(h.service.lookup({ saleNumber: ELSEWHERE })).resolves.toMatchObject({
      kind: 'choose',
      sales: [
        { saleRef: OTHER_REF, soldHere: false },
        { saleRef: OTHER_REF_2, soldHere: false },
      ],
    });
    await expect(h.service.quote({ saleNumber: ELSEWHERE, lines })).resolves.toMatchObject({
      reason: 'invalid_input',
    });
    await expect(submitElsewhere()).resolves.toMatchObject({ reason: 'invalid_input' });
    expect(reads()).toHaveLength(0);
    await expect(
      h.service.lookup({ saleNumber: ELSEWHERE, saleRef: OTHER_REF_2 }),
    ).resolves.toMatchObject({ kind: 'ok', sale: { saleRef: OTHER_REF_2 } });
  });

  it('lists this till’s sale beside another till’s with the same number', async () => {
    store([historyItem(OTHER_REF, LOCAL)]);
    seedSyncedSale(h.db, { saleId: LOCAL_ID });
    await expect(h.service.lookup({ saleNumber: LOCAL })).resolves.toMatchObject({
      kind: 'choose',
      sales: [
        { saleRef: SALE_REF, soldHere: true },
        { saleRef: OTHER_REF, soldHere: false },
      ],
    });
    // Its own ref needs no search.
    const before = searches().length;
    await expect(h.service.lookup({ saleNumber: LOCAL, saleRef: SALE_REF })).resolves.toMatchObject(
      { kind: 'ok', sale: { saleRef: SALE_REF } },
    );
    expect(searches()).toHaveLength(before);
  });

  it('does not guess this till’s sale when the store cannot be searched', async () => {
    store([]);
    seedSyncedSale(h.db, { saleId: LOCAL_ID });
    h.backend.onHistory = () => jsonResponse(503, {});
    await expect(h.service.lookup({ saleNumber: LOCAL })).resolves.toMatchObject({
      reason: 'offline',
    });
    expect(reads()).toHaveLength(0);
  });

  it('never takes a store row for a sale of this till the server has not acknowledged', async () => {
    store([historyItem(OTHER_REF, LOCAL)]);
    seedSyncedSale(h.db, { saleId: LOCAL_ID, saleRef: null });
    for (const saleRef of [undefined, OTHER_REF]) {
      await expect(
        h.service.lookup({ saleNumber: LOCAL, ...(saleRef === undefined ? {} : { saleRef }) }),
      ).resolves.toMatchObject({ reason: 'sale_not_synced' });
    }
    expect(h.backend.calls).toHaveLength(0);
  });
});

describe('the slip and the request boundary', () => {
  it('heads the slip of another till’s sale with this till’s own store and label', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    h.db.run(
      `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label,
         paired_at, branch_name)
       VALUES (1, 'tenant-1', 'branch-1', 'term-1', 'Till One', 'x', 'Zamalek Branch')`,
    );
    const res = await submitElsewhere();
    if (res.kind !== 'confirmed') throw new Error(res.kind);
    await h.service.payout({ returnId: res.ret.returnId, action: 'start' });
    expect(h.printer.textOf(0)).toContain('Zamalek Branch');
  });

  it('reports the refund to the server under this till’s open shift and the server sale', async () => {
    store([historyItem(OTHER_REF, ELSEWHERE)]);
    const res = await submitElsewhere();
    if (res.kind !== 'confirmed') throw new Error(res.kind);
    await h.service.payout({ returnId: res.ret.returnId, action: 'start' });
    const call = h.backend.executionCalls()[0];
    expect(call?.url).toContain(`/sales/${OTHER_REF}/returns/`);
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({ evidence: { shiftRef: SHIFT_REF } });
  });
});
