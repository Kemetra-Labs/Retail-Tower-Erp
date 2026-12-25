/**
 * Jira RTV-46: a return to a supplier that waits for a second person, over HTTP on real Postgres: what waits, what the
 * approval does, and what must be true again when it happens.
 */
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { runWithTenantContext } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { CountSessionsService } from '../../../src/inventory/count-sessions/count-sessions.service';
import { readStockTrust } from '../../../src/inventory/stock-trust/stock-trust';
import { reportSiteZone } from '../count-sessions/__support__/seed-site-zone';
import { day, kindTools, type KindTools, type Receipt } from './__approval-kind-fixtures';
import {
  ADMIN, conforms, MANAGER, MANAGER_2, MANAGER_Y, OWNER, OWNER_2, OWNER_B, PLATFORM, STAFF, STORE_A_X, STORE_A_Y, TENANT_A,
  startHarness, stopHarness, tools, type Harness, type Person, type Tools,
} from './__http-harness';

let harness: Harness | null = null;
let t: Tools;
let k: KindTools;

beforeAll(async () => {
  harness = await startHarness();
  t = tools(harness);
  k = kindTools(t);
}, 240_000);
afterAll(() => stopHarness(harness), 60_000);
beforeEach(async () => {
  await t.reset();
  await t.db.query(`DELETE FROM tenant_purchasing_settings WHERE tenant_id = $1`, [TENANT_A]);
});

const codeOf = (res: { status: number; body: { error?: { code?: string } } }) => [res.status, res.body.error?.code];
const NOTHING = { returns: 0, quantity: 0, movements: 0 };
const noLimit = () => t.setLimit(OWNER, { mode: 'none', reason: 'our shop' }).expect(200);

/** A return that must wait; the id of its request. */
async function waiting(who: Person, receipt: Receipt, options: Parameters<KindTools['requestReturn']>[2] = {}): Promise<string> {
  const res = await k.requestReturn(who, receipt, options);
  expect([res.status, res.body]).toEqual([201, { requestId: expect.any(String), state: 'pending', returnId: null }]);
  return res.body.requestId;
}

const blocksOf = async (id: string) => (await t.get(OWNER, id)).body.blocks;
const impossible = [{ lineNo: null, cause: 'return_no_longer_possible' }];

async function returnRow(id: string) {
  const r = await t.db.query(
    `SELECT business_date::text AS date, reason, note, total_cost::text AS cost, created_by, invoice_id FROM supplier_returns WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

describe('at the starting limit', () => {
  it('nothing changes until a second person approves, and then the return is recorded once', async () => {
    const [a, b] = [await t.product(), await t.product({ price: null })];
    const receipt = await k.receipt([a, b]);
    const id = await waiting(MANAGER, receipt);
    expect(await k.returned(receipt)).toEqual(NOTHING);
    expect([await t.onHand(a), await t.onHand(b)]).toEqual([105, 105]);

    const [listed] = (await t.list(OWNER, '?canApprove=true')).body.items;
    expect(listed).toMatchObject({
      id, kind: 'supplier_return', state: 'pending', storeId: STORE_A_X, createdBy: MANAGER.userId, note: 'broken seals',
      approvalCause: 'always', totalValue: null, blocks: [], overlaps: [], callerMayApprove: true, callerMayReject: true, shortClose: null,
      lines: [
        { lineNo: 1, kind: 'supplier_return', tenantProductRef: a, quantity: '2.0000', inventoryStatus: 'sellable', reason: 'damaged', lineValue: '20.00000000' },
        { lineNo: 2, kind: 'supplier_return', tenantProductRef: b, quantity: '2.0000', lineValue: null, unknownValueCause: 'no_price' },
      ],
      supplierReturn: {
        receiptId: receipt.id, supplierId: receipt.supplierId, invoiceId: null, businessDate: day(), reason: 'damaged',
        goodsLeft: false, totalCost: '16.00', returnId: null,
      },
    });

    const key = randomUUID();
    const approved = await t.approve(OWNER, id, [], key);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ state: 'approved', decidedBy: OWNER.userId, supplierReturn: { returnId: id } });
    expect((await t.approve(OWNER, id, [], key)).body).toEqual(approved.body);
    expect(codeOf(await t.approve(OWNER_2, id))).toEqual([409, 'write_off_request_not_pending']);

    expect(await k.returned(receipt)).toEqual({ returns: 1, quantity: 4, movements: 2 });
    expect([await t.onHand(a), await t.onHand(b)]).toEqual([103, 103]);
    expect(await returnRow(id)).toMatchObject({ reason: 'damaged', note: 'broken seals', cost: '16.000000', created_by: MANAGER.userId });
    const written = await t.db.query(
      `SELECT (SELECT count(*)::int FROM write_off_records WHERE request_id = $1) AS records,
              (SELECT array_agg(DISTINCT created_by) FROM stock_movements WHERE event_ref_id = $1) AS movers`,
      [id],
    );
    expect(written.rows[0]).toEqual({ records: 0, movers: [MANAGER.userId] });
    const audit = await t.db.query(`SELECT action, actor_user_id AS actor, metadata FROM audit_events WHERE target_id = $1 ORDER BY action`, [id]);
    expect(audit.rows).toMatchObject([
      { action: 'inventory.write_off_request.approve', actor: OWNER.userId, metadata: { kind: 'supplier_return', recordedBy: MANAGER.userId } },
      { action: 'inventory.write_off_request.create', actor: MANAGER.userId, metadata: { kind: 'supplier_return', state: 'pending' } },
      { action: 'purchasing.supplier_return.recorded', actor: OWNER.userId, metadata: { recorded_by: MANAGER.userId } },
    ]);
  });

  it('two approvals at the same moment record one return', async () => {
    const receipt = await k.receipt([await t.product()]);
    const id = await waiting(MANAGER, receipt);
    const answers = await Promise.all([t.approve(OWNER, id), t.approve(ADMIN, id)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await k.returned(receipt)).toEqual({ returns: 1, quantity: 2, movements: 1 });
  });

  it('the one who asked, staff, other stores, other tenants and Retail Tower staff cannot approve; another store manager can', async () => {
    const receipt = await k.receipt([await t.product()]);
    const id = await waiting(MANAGER, receipt);
    const forbidden = [403, 'write_off_approval_forbidden'];
    expect((await t.approve(MANAGER, id)).body.error).toMatchObject({ code: forbidden[1], details: { cause: 'own_request' } });
    expect((await t.approve(PLATFORM, id)).body.error).toMatchObject({ code: forbidden[1], details: { cause: 'not_an_approver' } });
    expect((await t.approve(STAFF, id)).status).toBe(403);
    expect((await t.approve(MANAGER_Y, id)).status).toBe(404);
    expect((await t.approve(OWNER_B, id)).status).toBe(404);
    expect(await k.returned(receipt)).toEqual(NOTHING);
    expect((await t.approve(MANAGER_2, id)).status).toBe(200);
  });

  it('is asked for only where the caller works, for a receipt of that store', async () => {
    const receipt = await k.receipt([await t.product()]);
    expect((await k.requestReturn(MANAGER_Y, receipt)).status).toBe(404);
    expect((await k.requestReturn(OWNER_B, receipt)).status).toBe(404);
    expect((await k.requestReturn(STAFF, receipt)).status).toBe(404);
    expect((await k.requestReturn(OWNER, receipt, { storeId: STORE_A_Y })).status).toBe(404);
    expect((await k.requestReturn(MANAGER, receipt, { businessDate: day(2) })).status).toBe(400);
    expect((await k.requestReturn(MANAGER, receipt, { quantity: '1.00001' })).status).toBe(400);
    expect((await t.list(OWNER)).body.waitingCount).toBe(0);
    // Retail Tower staff may ask, and then somebody of the shop decides.
    const id = await waiting(PLATFORM, receipt);
    expect((await t.approve(OWNER, id)).status).toBe(200);
  });

  it('rejected, cancelled or expired: nothing was returned', async () => {
    const product = await t.product();
    const receipt = await k.receipt([product]);
    const rejected = await waiting(MANAGER, receipt);
    expect((await t.reject(MANAGER_2, rejected)).body).toMatchObject({ state: 'rejected', supplierReturn: { returnId: null } });
    const cancelled = await waiting(MANAGER, receipt);
    expect((await t.cancel(MANAGER, cancelled)).body.state).toBe('cancelled');
    const expired = await waiting(MANAGER, receipt);
    await t.age(expired, '31 days');
    expect(codeOf(await t.approve(OWNER, expired))).toEqual([409, 'write_off_request_not_pending']);
    expect(await k.returned(receipt)).toEqual(NOTHING);
    expect(await t.onHand(product)).toBe(105);
    // None of them holds back what can still be returned.
    await waiting(MANAGER, receipt, { quantity: '5' });
  });

  it('a write-off cannot take the place of an expired return', async () => {
    const product = await t.product();
    const id = await waiting(MANAGER, await k.receipt([product]));
    await t.age(id, '31 days');
    expect((await t.create(MANAGER, [t.line(product)], { replacesRequestId: id })).status).toBe(400);
    expect((await t.get(MANAGER, id)).body.state).toBe('expired');
  });
});

describe('the limit', () => {
  it('without a limit the return is recorded at once, on the date it was given', async () => {
    const product = await t.product();
    await t.setLimit(OWNER, { mode: 'none', reason: 'our shop' }).expect(200);
    const receipt = await k.receipt([product]);
    const res = await k.requestReturn(MANAGER, receipt, { businessDate: day(-1) });
    expect(res.body).toEqual({ requestId: expect.any(String), state: 'recorded', returnId: res.body.requestId });
    expect(await returnRow(res.body.returnId)).toMatchObject({ date: day(-1), created_by: MANAGER.userId });
    expect(await k.returned(receipt)).toEqual({ returns: 1, quantity: 2, movements: 1 });
    expect((await t.get(MANAGER, res.body.requestId)).body).toMatchObject({ state: 'recorded', totalValue: '20.00000000', approvalCause: null });
    expect((await k.requestReturn(MANAGER, receipt, { quantity: '4' })).body.error.code).toBe('return_exceeds_received');
  });

  it('somebody who loses their role while the request waits for a lock records nothing', async () => {
    const receipt = await k.receipt([await t.product()]);
    await t.setLimit(OWNER, { mode: 'none', reason: 'our shop' }).expect(200);
    const lock = (tx: PoolClient) => tx.query(`SELECT 1 FROM goods_receipts WHERE id = $1 FOR UPDATE`, [receipt.id]);
    expect((await t.demotedWhileWaiting(MANAGER, lock, () => k.requestReturn(MANAGER, receipt))).status).toBe(404);
    expect(await k.returned(receipt)).toEqual(NOTHING);
  });

  it('counts returns and write-offs of the last 24 hours together', async () => {
    const product = await t.product();
    const receipt = await k.receipt([product]);
    await t.setLimit(OWNER, { mode: 'limit', limitAmount: '45', reason: 'our shop' }).expect(200);
    expect((await k.requestReturn(MANAGER, receipt)).body.state).toBe('recorded');
    expect((await t.create(MANAGER, [t.line(product, { quantity: '2' })])).body.state).toBe('recorded');
    const id = await waiting(MANAGER, receipt, { quantity: '1' });
    expect((await t.get(MANAGER, id)).body.approvalCause).toBe('over_limit');
    expect((await t.create(MANAGER, [t.line(product)])).body).toMatchObject({ state: 'pending', approvalCause: 'over_limit' });
    // Another person has a total of their own.
    expect((await k.requestReturn(MANAGER_2, receipt, { quantity: '1' })).body.state).toBe('recorded');
  });
});

describe('the date of an approved return', () => {
  it.each([
    ['is the day of the approval while the goods were kept aside', false, 0],
    ['stays as given when the supplier already had them', true, -1],
  ])('%s', async (_name, goodsLeft, days) => {
    const id = await waiting(MANAGER, await k.receipt([await t.product()]), { goodsLeft, businessDate: day(-1) });
    expect((await t.get(OWNER, id)).body.supplierReturn).toMatchObject({ goodsLeft, businessDate: day(-1) });
    expect((await t.approve(OWNER, id)).body.supplierReturn.businessDate).toBe(day(days));
    expect((await returnRow(id)).date).toBe(day(days));
  });
});

describe('the time zone of the store', () => {
  // One of the two always has another date than UTC.
  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('decides the date in %s', async (zone) => {
    const setZone = (name: string) => t.db.query(`UPDATE stores SET timezone = $2 WHERE id = $1`, [STORE_A_X, name]);
    const receipt = await k.receipt([await t.product()]);
    await setZone(zone);
    try {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
      const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
      expect((await k.requestReturn(MANAGER, receipt, { businessDate: tomorrow })).status).toBe(400);
      const id = await waiting(MANAGER, receipt, { businessDate: day(-3), goodsLeft: false });
      expect((await t.approve(OWNER, id)).status).toBe(200);
      expect((await returnRow(id)).date).toBe(today);
      const left = await waiting(MANAGER, receipt, { businessDate: today, goodsLeft: true });
      const [line] = (await t.get(OWNER, left)).body.lines;
      const midnight = await t.db.query(`SELECT ($1::date)::timestamp AT TIME ZONE $2 AS at`, [today, zone]);
      expect(line.occurredAt).toBe(midnight.rows[0].at.toISOString());
    } finally {
      await setZone('UTC');
    }
  });
});

describe('what is left on the receipt', () => {
  it('waiting returns cannot ask for more than the receipt has', async () => {
    const receipt = await k.receipt([await t.product()]);
    const first = await waiting(MANAGER, receipt, { quantity: '3' });
    expect(codeOf(await k.requestReturn(MANAGER_2, receipt, { quantity: '3' }))).toEqual([422, 'return_exceeds_received']);
    const second = await waiting(MANAGER_2, receipt, { quantity: '2' });
    // Two that wait do not block each other, and neither is an overlap of the other.
    for (const id of [first, second]) expect((await t.get(OWNER, id)).body).toMatchObject({ blocks: [], overlaps: [] });
    expect((await t.approve(OWNER, second)).status).toBe(200);
    expect((await t.approve(OWNER, first)).status).toBe(200);
    expect((await k.returned(receipt)).quantity).toBe(5);
  });

  it('a return recorded in between leaves room for one of two that wait, not for both', async () => {
    const receipt = await k.receipt([await t.product()]);
    const [small, large] = [await waiting(MANAGER, receipt, { quantity: '1' }), await waiting(MANAGER, receipt, { quantity: '3' })];
    // No route records more while they wait, so write what a return from before the older route counted them would have left.
    await t.db.query(`UPDATE goods_receipt_lines SET returned_quantity = 3 WHERE id = $1`, [receipt.lineRefs[0]]);
    expect([await blocksOf(small), await blocksOf(large)]).toEqual([[], impossible]);
    expect((await t.list(OWNER)).body).toMatchObject({ waitingCount: 2, blockedCount: 1 });
    const refused = await t.approve(OWNER, large);
    expect(refused.body.error).toMatchObject({ code: 'return_no_longer_possible', details: { cause: 'return_exceeds_received' } });
    expect((await t.approve(OWNER, small)).status).toBe(200);
    expect((await k.returned(receipt)).quantity).toBe(4);
    expect((await t.reject(OWNER, large)).status).toBe(200);
  });

  it('two people who ask for the same goods at the same moment: one of them gets them, without a deadlock', async () => {
    for (let i = 0; i < 5; i++) {
      const receipt = await k.receipt([await t.product(), await t.product()]);
      const answers = await Promise.all([MANAGER, MANAGER_2].map((who) => k.requestReturn(who, receipt, { quantity: '3' })));
      expect(answers.map((r) => r.status).sort()).toEqual([201, 422]);
    }
  });

  it('an approval beside a return on the older route: both are recorded when there is room', async () => {
    for (let i = 0; i < 5; i++) {
      const receipt = await k.receipt([await t.product(), await t.product()]);
      await t.setLimit(OWNER, { mode: 'limit', limitAmount: '0', reason: 'our shop' }).expect(200);
      const id = await waiting(MANAGER, receipt);
      await noLimit();
      const answers = await Promise.all([t.approve(OWNER, id), k.directReturn(OWNER_2, receipt)]);
      expect(answers.map((r) => r.status)).toEqual([200, 201]);
      expect(await k.returned(receipt)).toEqual({ returns: 2, quantity: 8, movements: 4 });
    }
  });

  it('a supplier that was switched off meanwhile blocks it until they are back', async () => {
    const receipt = await k.receipt([await t.product()]);
    const id = await waiting(MANAGER, receipt);
    const active = (on: boolean) => t.db.query(`UPDATE suppliers SET active = $2 WHERE id = $1`, [receipt.supplierId, on]);
    await active(false);
    expect(await blocksOf(id)).toEqual(impossible);
    expect((await t.approve(OWNER, id)).body.error).toMatchObject({ code: 'return_no_longer_possible', details: { cause: 'supplier_inactive' } });
    await active(true);
    expect((await t.approve(OWNER, id)).status).toBe(200);
  });

  it('the invoice that bills the receipt meanwhile is the one the return is credited against', async () => {
    const receipt = await k.receipt([await t.product()]);
    const id = await waiting(MANAGER, receipt);
    const invoiceId = await k.invoice(receipt, '20.00');
    expect((await t.get(OWNER, id)).body.supplierReturn.invoiceId).toBe(invoiceId);
    expect((await t.approve(OWNER, id)).status).toBe(200);
    expect((await returnRow(id)).invoice_id).toBe(invoiceId);
  });

  it('when that invoice was paid meanwhile, the supplier owes the money back', async () => {
    const receipt = await k.receipt([await t.product()]);
    const invoiceId = await k.invoice(receipt, '20.00');
    const id = await waiting(MANAGER, receipt);
    await k.pay(receipt, invoiceId, '20.00');
    expect((await t.approve(OWNER, id)).status).toBe(200);
    const { beforeBooksStart } = await k.ok(t.read(OWNER, `/api/v1/purchasing/suppliers/${receipt.supplierId}/balance`));
    expect([Number(beforeBooksStart.owedAmount), Number(beforeBooksStart.creditAmount)]).toEqual([0, 8]);
  });
});

describe('the older route holds the same limit', () => {
  const refused = {
    code: 'adjustment_approval_required',
    message: 'This return to the supplier needs a second person. Send it as a supplier return request.',
  };
  const kept = async (receipt: Receipt) =>
    (
      await t.db.query(
        `SELECT r.state FROM supplier_return_requests s JOIN write_off_requests r ON r.id = s.request_id WHERE s.receipt_id = $1`,
        [receipt.id],
      )
    ).rows;

  it('at the starting limit one person records nothing by it, also on a retry', async () => {
    const receipt = await k.receipt([await t.product()]);
    const key = randomUUID();
    for (let i = 0; i < 2; i++) {
      const res = await k.directReturn(OWNER, receipt, { key });
      expect(res.status).toBe(409);
      conforms('SupplierReturn', 'Error', 'console-purchasing.openapi')(res);
      expect(res.body.error).toMatchObject(refused);
    }
    expect(await k.returned(receipt)).toEqual(NOTHING);
    expect(await kept(receipt)).toEqual([]);
  });

  it('with no limit it records the return at once, keeps the evidence, and leaves what others wait for', async () => {
    const receipt = await k.receipt([await t.product()]);
    await waiting(MANAGER, receipt, { quantity: '3' });
    await t.setLimit(OWNER, { mode: 'none', reason: 'our shop' }).expect(200);
    expect(codeOf(await k.directReturn(OWNER, receipt, { quantity: '3' }))).toEqual([422, 'return_exceeds_received']);
    const res = await k.directReturn(OWNER, receipt, { quantity: '2' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ receiptId: receipt.id });
    expect(await kept(receipt)).toEqual(expect.arrayContaining([{ state: 'recorded' }]));
    expect(await k.returned(receipt)).toEqual({ returns: 1, quantity: 2, movements: 1 });
  });

  it('counts what the same person already returned in the last day against an amount', async () => {
    const receipt = await k.receipt([await t.product()]);
    await t.setLimit(OWNER, { mode: 'limit', limitAmount: '30', reason: 'our shop' }).expect(200);
    expect((await k.directReturn(MANAGER, receipt, { quantity: '2' })).status).toBe(201);
    const res = await k.directReturn(MANAGER, receipt, { quantity: '2' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject(refused);
    expect((await k.returned(receipt)).quantity).toBe(2);
  });
});

describe('counts, moves and write-offs of the same goods', () => {
  const unconfirmed = [409, 'adjustment_overlap_unconfirmed'];

  /** A product whose stock is all sellable, so a count of it is allowed. */
  async function countable(): Promise<string> {
    const product = await t.product();
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
    return product;
  }

  it('a count after the request must be confirmed, and the stock figure is then not trusted', async () => {
    const product = await countable();
    const id = await waiting(MANAGER, await k.receipt([product]));
    const counted = await t.count(OWNER, product, '105');
    expect(counted.status).toBe(201);
    const [overlap] = (await t.get(OWNER_2, id)).body.overlaps;
    expect(overlap).toMatchObject({ lineNo: 1, kind: 'count', committed: true, quantity: null });
    expect(await blocksOf(id)).toEqual([]);
    const refused = await t.approve(OWNER_2, id);
    expect(codeOf(refused)).toEqual(unconfirmed);
    expect(refused.body.error.details).toEqual({ overlapIds: [overlap.id] });

    const trust = async () => {
      // No sales and nothing from ERPNext; the return's date alone would not raise a doubt.
      const none = async (_client: unknown, _tenantId: string, queries: readonly unknown[]) => queries.map(() => false);
      const ports = {
        sales: { saleLinesSince: async (_client: unknown, _tenantId: string, queries: readonly unknown[]) => queries.map(() => []) },
        quarantine: { devicesWithOpenItems: async () => [], mayHoldProductSince: none },
        erpGaps: { hasUnrecordedRowSince: none, anyPostedOnOrBefore: none },
        purchaseDates: { anyDatedOnOrBefore: none },
        countSales: { saleFacts: async () => [], saleLinesToAccountFor: async () => [] },
      } as unknown as Parameters<typeof readStockTrust>[1];
      const [answer] = await runWithTenantContext(harness!.env.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (client) =>
        readStockTrust(client, ports, TENANT_A, [{ storeId: STORE_A_X, productId: product, timezone: 'UTC' }]),
      );
      return answer!.reason;
    };
    await t.db.query(
      `INSERT INTO tenant_inventory_settings (tenant_id, sale_effects_activated_at, sale_effects_activated_by, updated_by)
       VALUES ($1, now() - interval '9 days', $2, $2)`,
      [TENANT_A, OWNER.userId],
    );
    const before = await trust();
    expect((await t.approve(OWNER_2, id, [overlap.id])).body.confirmedOverlapIds).toEqual([overlap.id]);
    expect(await t.onHand(product)).toBe(103);
    expect([before, await trust()]).toEqual([null, 'count_unclear']);
  });

  it('an approved Count Session after the request must be confirmed, also when it found no difference', async () => {
    const product = await countable();
    const receipt = await k.receipt([product]);
    const id = await waiting(MANAGER, receipt);
    await k.mapItem(product);
    await t.db.query(`INSERT INTO tenant_inventory_settings (tenant_id, updated_by, count_sessions_enabled) VALUES ($1, $1, true)`, [TENANT_A]);
    const location = await t.db.query<{ id: string }>(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X]);
    const counts = harness!.app.get(CountSessionsService, { strict: false });
    const [counter, approver] = [OWNER, OWNER_2].map((who) => ({ tenantId: TENANT_A, userId: who.userId }));
    const session = (await counts.createSession(counter!, STORE_A_X, [product], null)).id;
    await reportSiteZone(t.db, TENANT_A, OWNER.userId, 'UTC');
    await counts.takeCut(counter!, STORE_A_X, session);
    await counts.recordObservations(counter!, STORE_A_X, session, [
      { productId: product, locationId: location.rows[0]!.id, inventoryStatus: 'sellable', countedQuantity: '105', stockingUnit: 'ea' },
    ]);
    await counts.submit(counter!, STORE_A_X, session);
    const { items } = await counts.listVarianceLines(approver!, STORE_A_X, session, true, null, 10);
    const seen = items.map(({ productId, lineVersion }) => ({ productId, lineVersion, note: null }));
    expect((await counts.approve(approver!, STORE_A_X, session, seen)).state).toBe('confirmed');

    expect((await t.get(OWNER, id)).body).toMatchObject({ blocks: [], overlaps: [{ id: session, kind: 'count', committed: true, quantity: null }] });
    // Asked for after the count, with the goods still there: the count saw them.
    const later = await waiting(MANAGER, receipt, { quantity: '1' });
    expect((await t.get(OWNER, later)).body.overlaps).toEqual([]);
    expect(codeOf(await t.approve(OWNER, id))).toEqual(unconfirmed);
    expect((await t.approve(OWNER, id, [session])).status).toBe(200);
  });

  it('a count in progress blocks it, and once it is cancelled the return can be approved', async () => {
    const product = await t.product();
    const id = await waiting(MANAGER, await k.receipt([product]));
    const session = randomUUID();
    await t.db.query(
      `INSERT INTO count_sessions (id, tenant_id, store_id, scope_product_ids, opened_by, state, cut_at, cut_watermark, cut_taken_by, cut_snapshot)
       VALUES ($1, $2, $3, ARRAY[$4::uuid], $5, 'cut_taken', now(), 'w', $5, pg_current_snapshot())`,
      [session, TENANT_A, STORE_A_X, product, OWNER.userId],
    );
    expect(await blocksOf(id)).toEqual([{ lineNo: 1, cause: 'count_in_progress' }]);
    expect((await t.approve(OWNER, id)).status).toBe(409);
    await t.db.query(
      `UPDATE count_sessions SET state = 'cancelled', cancelled_by = opened_by, cancelled_at = now(), cancel_reason = 'x' WHERE id = $1`,
      [session],
    );
    expect(await blocksOf(id)).toEqual([]);
    expect((await t.approve(OWNER, id)).status).toBe(200);
  });

  it('a move out of sale after the request must be confirmed; one before it does not matter', async () => {
    const product = await t.product();
    expect((await t.move(OWNER, product, '1')).status).toBe(201);
    const id = await waiting(MANAGER, await k.receipt([product]));
    expect((await t.get(OWNER, id)).body.overlaps).toEqual([]);
    expect((await t.move(OWNER, product, '1')).status).toBe(201);
    const { overlaps } = (await t.get(OWNER, id)).body;
    expect(overlaps).toMatchObject([{ kind: 'move', committed: true, quantity: '1.0000' }]);
    expect(codeOf(await t.approve(OWNER, id))).toEqual(unconfirmed);
    expect((await t.approve(OWNER, id, [overlaps[0].id])).status).toBe(200);
  });

  it('a count after the goods left, but before the request, must be confirmed', async () => {
    const product = await countable();
    const receipt = await k.receipt([product]);
    expect((await t.count(OWNER, product, '105')).status).toBe(201);
    const aside = await waiting(MANAGER, receipt, { quantity: '1' });
    const left = await waiting(MANAGER, receipt, { quantity: '1', goodsLeft: true, businessDate: day(-1) });
    expect((await t.get(OWNER, aside)).body.overlaps).toEqual([]);
    expect((await t.get(OWNER, left)).body.overlaps).toMatchObject([{ kind: 'count', committed: true }]);
  });

  it('a return and a write-off of the same goods are overlaps of each other', async () => {
    const product = await t.product();
    const id = await waiting(MANAGER, await k.receipt([product]));
    const writeOff = (await t.create(MANAGER, [t.line(product)])).body;
    expect(writeOff.overlaps).toMatchObject([{ id, kind: 'supplier_return', committed: false, quantity: '2.0000' }]);
    expect((await t.get(OWNER, id)).body.overlaps).toMatchObject([{ id: writeOff.id, kind: 'write_off', committed: false }]);
    expect((await t.approve(OWNER, id)).status).toBe(200);
    expect((await t.get(OWNER, writeOff.id)).body.overlaps).toMatchObject([{ id, kind: 'supplier_return', committed: true, quantity: '2.0000' }]);
    expect(codeOf(await t.approve(OWNER, writeOff.id))).toEqual(unconfirmed);
    expect((await t.approve(OWNER, writeOff.id, [id])).status).toBe(200);
  });
});

describe('with purchase posting on', () => {
  const posting = (on: boolean) =>
    t.db.query(
      `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by) VALUES ($1, $2, now(), $3)
       ON CONFLICT (tenant_id) DO UPDATE SET posting_enabled = $2`,
      [TENANT_A, on, OWNER.userId],
    );
  const intentOf = async (id: string) =>
    (await t.db.query(`SELECT kind, status FROM erpnext_posting_status WHERE external_id = $1`, [`supplier_return:${id}`])).rows;

  async function postedReceipt(): Promise<Receipt> {
    const product = await t.product();
    await k.mapItem(product);
    await k.transfersOn();
    await posting(true);
    const receipt = await k.receipt([product]);
    expect(codeOf(await k.requestReturn(MANAGER, receipt))).toEqual([422, 'receipt_not_posted']);
    await t.db.query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = 'DOC-1' WHERE external_id = $1`, [`goods_receipt:${receipt.id}`]);
    return receipt;
  }

  it('the approval sends the return to ERPNext, beside one from the older route on the same receipt', async () => {
    const receipt = await postedReceipt();
    const id = await waiting(MANAGER, receipt);
    expect(await intentOf(id)).toEqual([]);
    await noLimit();
    const answers = await Promise.all([t.approve(OWNER, id), k.directReturn(OWNER_2, receipt)]);
    expect(answers.map((r) => r.status)).toEqual([200, 201]);
    expect(await intentOf(id)).toEqual([{ kind: 'purchase_return', status: 'pending' }]);
    expect((await k.returned(receipt)).quantity).toBe(4);
  });

  it('switched off meanwhile: the return would never reach ERPNext, so it is refused', async () => {
    const receipt = await postedReceipt();
    const id = await waiting(MANAGER, receipt);
    await posting(false);
    expect(await blocksOf(id)).toEqual(impossible);
    expect((await t.approve(OWNER, id)).body.error).toMatchObject({ code: 'return_no_longer_possible', details: { cause: 'posting_off' } });
    expect(await k.returned(receipt)).toEqual(NOTHING);
  });
});
