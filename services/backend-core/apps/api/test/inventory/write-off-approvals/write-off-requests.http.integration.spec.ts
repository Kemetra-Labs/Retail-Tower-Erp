/**
 * Jira RTV-28: write-off requests over HTTP on real Postgres: who may approve, what blocks an approval, what must be
 * confirmed, expiry, the list, and what happens when two decisions meet.
 */
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { CountSessionsService } from '../../../src/inventory/count-sessions/count-sessions.service';
import { reportSiteZone } from '../count-sessions/__support__/seed-site-zone';
import { lockStock } from '../../../src/inventory/write-off-approvals/write-off-locks';
import {
  ADMIN, MANAGER, MANAGER_2, MANAGER_Y, OWNER, OWNER_2, OWNER_B, PLATFORM, STAFF, STORE_A_X, STORE_A_Y, TENANT_A,
  startHarness, stopHarness, tools, waitForLock, type Harness, type LineBody, type Person, type Tools,
} from './__http-harness';

let harness: Harness | null = null;
let t: Tools;

beforeAll(async () => {
  harness = await startHarness();
  t = tools(harness);
}, 240_000);
afterAll(() => stopHarness(harness), 60_000);
beforeEach(() => t.reset());

/** Send one request that must be accepted; returns its body. */
async function created(who: Person, lines: LineBody[], more: object = {}) {
  const res = await t.create(who, lines, more);
  if (res.status !== 201) throw new Error(`create answered ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

const limitOf = (limitAmount: string) => ({ mode: 'limit', limitAmount, reason: 'our shop' });
const codeOf = (res: { status: number; body: { error?: { code?: string } } }) => [res.status, res.body.error?.code];

async function setActiveStore(who: Person, storeId: string | null): Promise<void> {
  await t.db.query(`UPDATE sessions SET active_store_id = $2 WHERE id = $1`, [who.session, storeId]);
}

describe('recording', () => {
  it('waits at the starting limit: stock does not change until the approval, which writes every line', async () => {
    const [a, b] = [await t.product({ price: '10' }), await t.product({ price: null })];
    const request = await created(MANAGER, [t.line(a, { quantity: '2' }), t.line(b)], { note: 'fridge failed' });
    expect(request).toMatchObject({
      state: 'pending', storeId: STORE_A_X, note: 'fridge failed', createdBy: MANAGER.userId, approvalCause: 'always',
      limit: { mode: 'limit', limitAmount: '0.0000' }, totalValue: null, blocks: [], overlaps: [], callerMayApprove: false,
      callerRefusal: 'own_request', someoneElseCanApprove: true,
      lines: [
        { lineNo: 1, kind: 'event', tenantProductRef: a, productName: `Water ${a}`, quantity: '2.0000', unitPrice: '10.0000', lineValue: '20.00000000', unknownValueCause: null },
        { lineNo: 2, tenantProductRef: b, lineValue: null, unknownValueCause: 'no_price' },
      ],
    });
    expect(Date.parse(request.expiresAt) - Date.parse(request.createdAt)).toBe(30 * 86_400_000);
    expect(await t.onHand(a)).toBe(100);

    const res = await t.approve(OWNER, request.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'approved', decidedBy: OWNER.userId, expiresAt: null, callerMayApprove: false });
    expect([await t.onHand(a), await t.onHand(b)]).toEqual([98, 99]);

    const movements = await t.db.query(
      `SELECT m.created_by, m.movement_type, m.reason, w.source, w.recorded_by, w.approved_by, w.request_line_no, w.line_value::text
         FROM stock_movements m JOIN write_off_records w ON w.movement_id = m.id WHERE w.request_id = $1 ORDER BY w.request_line_no`,
      [request.id],
    );
    const common = { created_by: MANAGER.userId, movement_type: 'outbound', reason: 'broken', source: 'request', recorded_by: MANAGER.userId, approved_by: OWNER.userId };
    expect(movements.rows).toEqual([
      { ...common, request_line_no: 1, line_value: '20.00000000' },
      { ...common, request_line_no: 2, line_value: null },
    ]);
    const audit = await t.db.query(
      `SELECT action, actor_user_id FROM audit_events
        WHERE target_id = $1 OR metadata->>'requestId' = $1::text ORDER BY action, id`,
      [request.id],
    );
    expect(audit.rows.map((r) => [r.action, r.actor_user_id])).toEqual([
      ['inventory.movement.create', OWNER.userId],
      ['inventory.movement.create', OWNER.userId],
      ['inventory.write_off_request.approve', OWNER.userId],
      ['inventory.write_off_request.create', MANAGER.userId],
    ]);
  });

  it('is written at once under the limit, and counts in the 24-hour total', async () => {
    await t.setLimit(OWNER, limitOf('25'));
    const product = await t.product({ price: '10' });
    expect(await created(MANAGER, [t.line(product, { quantity: '2' })])).toMatchObject({ state: 'recorded', approvalCause: null, totalValue: '20.00000000', expiresAt: null });
    expect(await t.onHand(product)).toBe(98);
    expect(await created(MANAGER, [t.line(product)])).toMatchObject({ state: 'pending', approvalCause: 'over_limit' });
    expect(await t.onHand(product)).toBe(98);
    // An approved write-off does not use up the recorder's own total, nobody else's total is touched.
    expect(await created(MANAGER_2, [t.line(product)])).toMatchObject({ state: 'recorded' });
  });

  it('adds up the lines of one request', async () => {
    await t.setLimit(OWNER, limitOf('15'));
    const [a, b] = [await t.product({ price: '10' }), await t.product({ price: '10' })];
    expect(await created(MANAGER, [t.line(a), t.line(b)])).toMatchObject({ state: 'pending', approvalCause: 'over_limit' });
  });

  it('with the check off, a store manager\'s held stock still waits for an owner or admin', async () => {
    await t.setLimit(OWNER, { mode: 'none', reason: 'x' });
    const product = await t.product();
    expect(await created(MANAGER, [t.line(product)])).toMatchObject({ state: 'recorded' });
    const held = await created(MANAGER, [t.line(product, { inventoryStatus: 'quality_hold' })]);
    expect(held).toMatchObject({ state: 'pending', approvalCause: 'held_stock' });
    expect(codeOf(await t.approve(MANAGER_2, held.id))).toEqual([403, 'write_off_approval_forbidden']);
    expect((await t.approve(ADMIN, held.id)).status).toBe(200);
  });

  it('refuses two lines for the same stock, a time in the future, and bad bodies', async () => {
    const product = await t.product();
    const bad: LineBody[][] = [
      [t.line(product), t.line(product.toUpperCase())],
      [t.line(product, { occurredAt: new Date(Date.now() + 3_600_000).toISOString() })],
      [t.line(product, { quantity: '0' })],
      [t.line(product, { quantity: '-1' })],
      [t.line(product, { reason: '  ' })],
      [t.line(null, { kind: 'counted_shortage' })],
      [],
      Array.from({ length: 101 }, () => t.line(null)),
    ];
    for (const lines of bad) expect((await t.create(MANAGER, lines)).status).toBe(400);
    expect((await t.create(MANAGER, [{ ...t.line(product), tenantId: TENANT_A } as LineBody])).status).toBe(400);
    // The same product in another status is other stock.
    expect((await t.create(MANAGER, [t.line(product), t.line(product, { inventoryStatus: 'expired' })])).status).toBe(201);
  });

  it('any wording of the reason can be approved, also "count variance"', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product, { kind: 'counted_shortage', reason: 'Count variance' })]);
    expect((await t.approve(OWNER, request.id)).status).toBe(200);
    expect(await t.onHand(product)).toBe(99);
  });

  it('a loss of more than a year ago is refused', async () => {
    const product = await t.product();
    const at = (days: number) => ({ occurredAt: new Date(Date.now() - days * 86_400_000).toISOString() });
    expect((await t.create(MANAGER, [t.line(product, at(366))])).status).toBe(400);
    expect((await t.create(MANAGER, [t.line(product, at(364))])).status).toBe(201);
  });

  it('a repeated key answers with the same request; the same approval key too', async () => {
    const product = await t.product();
    const lines = [t.line(product)];
    const [k1, k2] = [randomUUID(), randomUUID()];
    const first = await t.create(MANAGER, lines, {}, STORE_A_X, k1);
    expect((await t.create(MANAGER, lines, {}, STORE_A_X, k1)).body.id).toBe(first.body.id);
    expect((await t.approve(OWNER, first.body.id, [], k2)).status).toBe(200);
    expect((await t.approve(OWNER, first.body.id, [], k2)).status).toBe(200);
    expect(await t.onHand(product)).toBe(99);
  });
});

describe('the unit of a product without stock yet', () => {
  it('is the same on every line of a request', async () => {
    const product = await t.product();
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1`, [product]);
    const line = t.line(product);
    const damaged: LineBody = { ...line, inventoryStatus: 'damaged' };
    expect((await t.create(MANAGER, [line, { ...damaged, stockingUnit: 'kg' }])).status).toBe(400);
    expect((await t.create(MANAGER, [line, damaged])).status).toBe(201);
  });
});

describe('who may approve', () => {
  const allowed: ReadonlyArray<readonly [string, Person, string, Person]> = [
    ['a manager, by the owner', MANAGER, 'sellable', OWNER],
    ['a manager, by another manager', MANAGER, 'sellable', MANAGER_2],
    ['a tenant admin, by a manager', ADMIN, 'sellable', MANAGER],
    ['an owner, by another owner', OWNER, 'sellable', OWNER_2],
    ['an owner\'s expired goods, by a manager', OWNER, 'expired', MANAGER],
    ['a manager\'s expired goods, by a tenant admin', MANAGER, 'expired', ADMIN],
    ['Retail Tower staff, by the owner', PLATFORM, 'sellable', OWNER],
  ];
  it.each(allowed)('%s: yes', async (_name, recorder, inventoryStatus, approver) => {
    const request = await created(recorder, [t.line(await t.product(), { inventoryStatus })]);
    expect((await t.get(approver, request.id)).body).toMatchObject({ callerMayApprove: true, callerRefusal: null });
    expect((await t.approve(approver, request.id)).status).toBe(200);
  });

  const refusedCases: ReadonlyArray<readonly [string, Person, string, Person, string]> = [
    ['the owner\'s own', OWNER, 'sellable', OWNER, 'own_request'],
    ['a manager\'s expired goods, by another manager', MANAGER, 'expired', MANAGER_2, 'needs_owner_or_admin'],
    ['a manager\'s, by Retail Tower staff', MANAGER, 'sellable', PLATFORM, 'not_an_approver'],
    ['staff\'s own', PLATFORM, 'sellable', PLATFORM, 'own_request'],
    ['staff\'s held goods, by a manager', PLATFORM, 'quality_hold', MANAGER, 'needs_owner_or_admin'],
  ];
  it.each(refusedCases)('%s: no, neither approve nor reject', async (_name, recorder, inventoryStatus, approver, cause) => {
    const product = await t.product();
    const request = await created(recorder, [t.line(product, { inventoryStatus })]);
    expect((await t.get(approver, request.id)).body).toMatchObject({ callerMayApprove: false, callerRefusal: cause });
    for (const res of [await t.approve(approver, request.id), await t.reject(approver, request.id)]) {
      expect(codeOf(res)).toEqual([403, 'write_off_approval_forbidden']);
      expect(res.body.error.details).toEqual({ cause });
    }
    expect(await t.onHand(product, inventoryStatus)).toBe(100);
  });

  it('reads the recorder\'s role when it is approved: a demoted owner no longer covers expired goods', async () => {
    const request = await created(OWNER_2, [t.line(await t.product(), { inventoryStatus: 'expired' })]);
    await t.setRole(OWNER_2, 'store_manager');
    try {
      expect(codeOf(await t.approve(MANAGER, request.id))).toEqual([403, 'write_off_approval_forbidden']);
    } finally {
      await t.setRole(OWNER_2, 'owner');
    }
    expect((await t.approve(MANAGER, request.id)).status).toBe(200);
  });

  it('other stores, other businesses and shop employees do not reach it', async () => {
    const request = await created(MANAGER, [t.line(await t.product())]);
    for (const who of [MANAGER_Y, OWNER_B]) {
      expect((await t.get(who, request.id)).status).toBe(404);
      expect((await t.approve(who, request.id)).status).toBe(404);
      expect((await t.create(who, [t.line(null)])).status).toBe(404);
    }
    expect((await t.get(STAFF, request.id)).status).toBe(403);
    // The right person at the wrong store's path.
    expect((await t.get(OWNER, request.id, STORE_A_Y)).status).toBe(404);
  });
});

describe('what changed while the request waited', () => {
  it('a person whose membership ends while their approval waits for the stock no longer decides', async () => {
    const product = await t.product();
    const request = await created(OWNER, [t.line(product)]);
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await lockStock(tx, STORE_A_X, [product]);
      const waiting = t.approve(MANAGER_2, request.id).then((r) => r);
      await waitForLock(t.db, tx);
      await t.setRevoked(MANAGER_2, true);
      await tx.query('COMMIT');
      expect(codeOf(await waiting)).toEqual([403, 'write_off_approval_forbidden']);
      expect(await t.onHand(product)).toBe(100);
    } finally {
      tx.release(true);
      await t.setRevoked(MANAGER_2, false);
    }
  });

  it('a person whose membership ends while their write-off waits for the stock no longer records it', async () => {
    expect((await t.setLimit(OWNER, { mode: 'none', reason: 'our shop' })).status).toBe(200);
    const product = await t.product();
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await lockStock(tx, STORE_A_X, [product]);
      const waiting = t.create(MANAGER_2, [t.line(product)]).then((r) => r);
      await waitForLock(t.db, tx);
      await t.setRevoked(MANAGER_2, true);
      await tx.query('COMMIT');
      expect((await waiting).status).toBe(404);
      expect(await t.onHand(product)).toBe(100);
    } finally {
      tx.release(true);
      await t.setRevoked(MANAGER_2, false);
    }
  });

  it('a person who loses their role while their write-off waits for the stock no longer records it', async () => {
    expect((await t.setLimit(OWNER, { mode: 'none', reason: 'our shop' })).status).toBe(200);
    const product = await t.product();
    const lock = (tx: PoolClient) => lockStock(tx, STORE_A_X, [product]);
    expect((await t.demotedWhileWaiting(MANAGER_2, lock, () => t.create(MANAGER_2, [t.line(product)]))).status).toBe(404);
    expect(await t.onHand(product)).toBe(100);
  });

  it('an approval waits for a deletion of the store that is under way, and then writes nothing', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product)]);
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [STORE_A_X]);
      const waiting = t.approve(OWNER, request.id).then((r) => r);
      await waitForLock(t.db, tx);
      await tx.query('COMMIT');
      expect((await waiting).status).toBe(404);
      expect(await t.onHand(product)).toBe(100);
    } finally {
      tx.release(true);
      await t.db.query(`UPDATE stores SET deleted_at = NULL WHERE id = $1`, [STORE_A_X]);
    }
  });

  it('the stock of a store that was deleted meanwhile does not change; the request can still be closed', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product)]);
    try {
      await t.db.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [STORE_A_X]);
      expect((await t.approve(OWNER, request.id)).status).toBe(404);
      expect((await t.create(OWNER, [t.line(product)])).status).toBe(404);
      expect(await t.onHand(product)).toBe(100);
      expect((await t.reject(OWNER, request.id)).body).toMatchObject({ state: 'rejected' });
    } finally {
      await t.db.query(`UPDATE stores SET deleted_at = NULL WHERE id = $1`, [STORE_A_X]);
    }
  });
});

describe('decisions', () => {
  it('reject and cancel leave stock alone, and a decided request takes no other decision', async () => {
    const product = await t.product();
    const rejected = await created(MANAGER, [t.line(product)]);
    expect((await t.reject(OWNER, rejected.id, 'found it')).body).toMatchObject({ state: 'rejected', decisionReason: 'found it' });
    const cancelled = await created(MANAGER, [t.line(product)]);
    expect(codeOf(await t.cancel(OWNER, cancelled.id))).toEqual([403, 'write_off_cancel_forbidden']);
    expect((await t.cancel(MANAGER, cancelled.id)).body).toMatchObject({ state: 'cancelled', decidedBy: MANAGER.userId });
    for (const { id } of [rejected, cancelled]) {
      expect(codeOf(await t.approve(OWNER, id))).toEqual([409, 'write_off_request_not_pending']);
      expect(codeOf(await t.cancel(MANAGER, id))).toEqual([409, 'write_off_request_not_pending']);
    }
    expect(await t.onHand(product)).toBe(100);
  });

  it('two approvals at once write the stock once', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product)]);
    const answers = await Promise.all([t.approve(OWNER, request.id), t.approve(ADMIN, request.id)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.onHand(product)).toBe(99);
  });

  it('an approval and a cancel at once: one wins', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product)]);
    const [approved, cancelled] = await Promise.all([t.approve(OWNER, request.id), t.cancel(MANAGER, request.id)]);
    expect([approved.status, cancelled.status].sort()).toEqual([200, 409]);
    expect(await t.onHand(product)).toBe(approved.status === 200 ? 99 : 100);
  });
});

describe('expiry', () => {
  it('29 days still waits; 30 days is expired, visible to its recorder and to owners, and cannot be approved', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product)]);
    await t.age(request.id, '29 days 23 hours');
    expect((await t.get(MANAGER, request.id)).body.state).toBe('pending');
    await t.age(request.id, '1 hour');
    expect((await t.get(MANAGER, request.id)).body).toMatchObject({ state: 'expired', lines: [{ tenantProductRef: product }] });
    expect((await t.get(OWNER, request.id)).body.state).toBe('expired');
    for (const res of [await t.get(MANAGER_2, request.id), await t.approve(MANAGER_2, request.id), await t.reject(MANAGER_2, request.id)]) {
      expect(res.status).toBe(404);
    }
    for (const res of [await t.approve(OWNER, request.id), await t.reject(OWNER, request.id)]) {
      expect(codeOf(res)).toEqual([409, 'write_off_request_not_pending']);
    }
    expect((await t.list(MANAGER)).body).toMatchObject({ items: [], waitingCount: 0, oldestWaitingAt: null, ownExpiredCount: 1 });
    expect((await t.list(MANAGER, '?state=expired')).body.items).toHaveLength(1);
    expect((await t.list(OWNER, '?state=expired')).body.items).toHaveLength(1);
    expect((await t.list(OWNER, '?state=expired&canApprove=true')).body.items).toEqual([]);
    expect((await t.list(MANAGER_2, '?state=expired')).body).toMatchObject({ items: [], ownExpiredCount: 0 });
    expect((await t.cancel(MANAGER_2, request.id)).status).toBe(404);
    expect((await t.cancel(OWNER, request.id)).body).toMatchObject({ state: 'cancelled' });
    expect(await t.onHand(product)).toBe(100);
  });

  it('a request that expires while its approval waits for the stock is not approved', async () => {
    const product = await t.product();
    const request = await created(MANAGER, [t.line(product)]);
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await lockStock(tx, STORE_A_X, [product]);
      await t.age(request.id, '29 days 23 hours 59 minutes 56 seconds');
      const waiting = t.approve(OWNER, request.id).then((r) => r);
      await waitForLock(t.db, tx);
      await tx.query(`SELECT pg_sleep_until(created_at + interval '30 days 100 milliseconds') FROM write_off_requests WHERE id = $1`, [request.id]);
      await tx.query('COMMIT');
      expect(codeOf(await waiting)).toEqual([409, 'write_off_request_not_pending']);
      expect(await t.onHand(product)).toBe(100);
    } finally {
      tx.release(true);
    }
  });

  it('is sent again by a new request, which closes it, once', async () => {
    const product = await t.product();
    const old = await created(MANAGER, [t.line(product)]);
    expect(codeOf(await t.create(MANAGER, [t.line(product)], { replacesRequestId: old.id }))).toEqual([409, 'write_off_request_not_expired']);
    await t.age(old.id, '31 days');
    expect((await t.create(MANAGER_2, [t.line(product)], { replacesRequestId: old.id })).status).toBe(404);
    expect((await t.create(MANAGER, [t.line(product)], { replacesRequestId: randomUUID() })).status).toBe(404);
    const again = await created(MANAGER, [t.line(product)], { replacesRequestId: old.id });
    expect(again).toMatchObject({ state: 'pending', replacesRequestId: old.id, overlaps: [] });
    expect((await t.get(MANAGER, old.id)).body.state).toBe('cancelled');
    expect(codeOf(await t.create(MANAGER, [t.line(product)], { replacesRequestId: old.id }))).toEqual([409, 'write_off_request_not_expired']);
  });
});

describe('what happened after the request', () => {
  const superseded = [409, 'adjustment_superseded'];
  const blocksOf = async (id: string) => (await t.get(OWNER, id)).body.blocks;

  it('a move of the same stock blocks it; a move of other stock does not', async () => {
    const [product, other] = [await t.product(), await t.product()];
    const request = await created(MANAGER, [t.line(other), t.line(product)]);
    expect((await t.move(MANAGER, product, '3')).status).toBe(201);
    expect(await blocksOf(request.id)).toEqual([{ lineNo: 2, cause: 'moved' }]);
    const res = await t.approve(OWNER, request.id);
    expect(codeOf(res)).toEqual(superseded);
    expect(res.body.error.details).toEqual({ blocks: [{ lineNo: 2, cause: 'moved' }] });
    expect([await t.onHand(other), await t.onHand(product)]).toEqual([100, 97]);
    expect((await t.list(OWNER)).body).toMatchObject({ waitingCount: 1, blockedCount: 1 });
    // The goods are now expired stock: a line for those is not touched by the move.
    const expired = await created(MANAGER, [t.line(product, { inventoryStatus: 'expired' })]);
    expect(expired.overlaps).toEqual([]);
    expect((await t.approve(OWNER, expired.id)).status).toBe(200);
  });

  it('an immediate count blocks it, also a count that found no difference', async () => {
    const product = await t.product();
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
    const request = await created(MANAGER, [t.line(product)]);
    expect((await t.count(OWNER, product, '100')).status).toBe(201);
    expect(await blocksOf(request.id)).toEqual([{ lineNo: 1, cause: 'counted' }]);
    expect(codeOf(await t.approve(OWNER, request.id))).toEqual(superseded);
  });

  it('a Count Session blocks it from its cut, and no longer once it is cancelled', async () => {
    const product = await t.product();
    const session = randomUUID();
    await t.db.query(`INSERT INTO count_sessions (id, tenant_id, store_id, scope_product_ids, opened_by) VALUES ($1, $2, $3, ARRAY[$4::uuid], $5)`, [
      session, TENANT_A, STORE_A_X, product, OWNER.userId,
    ]);
    const request = await created(MANAGER, [t.line(product)]);
    expect(await blocksOf(request.id)).toEqual([]);
    const cut = (state: string, more: string) =>
      t.db.query(`UPDATE count_sessions SET state = $2 ${more} WHERE id = $1`, [session, state]);
    await cut('cut_taken', `, cut_at = now(), cut_watermark = 'w', cut_taken_by = opened_by, cut_snapshot = pg_current_snapshot()`);
    expect(await blocksOf(request.id)).toEqual([{ lineNo: 1, cause: 'count_in_progress' }]);
    await cut('submitted', `, submitted_by = opened_by, submitted_at = now()`);
    expect(await blocksOf(request.id)).toEqual([{ lineNo: 1, cause: 'count_in_progress' }]);
    await cut('approved', `, approved_by = opened_by, approved_at = now(), approval_policy = 'strict_separation', self_approved = false`);
    expect(await blocksOf(request.id)).toEqual([{ lineNo: 1, cause: 'counted' }]);
    expect(codeOf(await t.approve(OWNER, request.id))).toEqual(superseded);
    // Recorded after that cut: the count could not have seen this loss.
    const later = await created(MANAGER, [t.line(product)]);
    expect(later.blocks).toEqual([]);
    expect((await t.approve(OWNER, later.id)).status).toBe(200);
    await cut('cancelled', `, cancelled_by = opened_by, cancelled_at = now(), cancel_reason = 'x'`);
    expect(await blocksOf(request.id)).toEqual([]);
  });

  it('a loss from before a completed Count Session is refused; a later one is taken off and does not disturb the session', async () => {
    const product = await t.product();
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
    await t.db.query(`INSERT INTO tenant_inventory_settings (tenant_id, updated_by, count_sessions_enabled) VALUES ($1, $1, true)`, [TENANT_A]);
    await t.db.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2::uuid, $2::text, 'confirmed', 'manual', $3, now())`,
      [TENANT_A, product, OWNER.userId],
    );
    const location = await t.db.query<{ id: string }>(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X]);
    const counts = harness!.app.get(CountSessionsService, { strict: false });
    const [counter, approver] = [OWNER, OWNER_2].map((who) => ({ tenantId: TENANT_A, userId: who.userId }));
    const { id } = await counts.createSession(counter!, STORE_A_X, [product], null);
    // RTV-44: a cut needs the ERPNext site on the time zone of this fixture's store.
    await reportSiteZone(t.db, TENANT_A, OWNER.userId, 'UTC');
    await counts.takeCut(counter!, STORE_A_X, id);
    // No difference: the session writes no count and no correction.
    await counts.recordObservations(counter!, STORE_A_X, id, [
      { productId: product, locationId: location.rows[0]!.id, inventoryStatus: 'sellable', countedQuantity: '100', stockingUnit: 'ea' },
    ]);
    await counts.submit(counter!, STORE_A_X, id);
    expect((await counts.approve(approver!, STORE_A_X, id, [])).state).toBe('confirmed');

    for (const limit of [limitOf('0'), { mode: 'none', reason: 'our shop' }]) {
      expect((await t.setLimit(OWNER, limit)).status).toBe(200);
      const res = await t.create(MANAGER, [t.line(product)]);
      expect(codeOf(res)).toEqual(superseded);
      expect(res.body.error.details).toEqual({ blocks: [{ lineNo: 1, cause: 'counted' }] });
    }
    const beforeCount = new Date(Date.now() - 60_000).toISOString();
    // RTV-43: the manual route too, although the limit now lets the write-off pass.
    expect(codeOf(await t.direct(MANAGER, product, { occurredAt: beforeCount }))).toEqual(superseded);
    expect(await t.onHand(product)).toBe(100);
    expect((await created(MANAGER, [t.line(product, { occurredAt: new Date().toISOString() })])).state).toBe('recorded');
    expect(await t.onHand(product)).toBe(99);
    expect((await counts.listLateEventFindings(counter!, STORE_A_X, id, null, 10)).items).toEqual([]);
    expect((await counts.getSession(counter!, STORE_A_X, id)).state).toBe('confirmed');
    // The manual route takes a loss from after the count, and one from before it when the count skipped the product.
    expect((await t.direct(MANAGER, product)).status).toBe(201);
    await t.db.query(`UPDATE count_session_lines SET refusal_code = 'count_line_movement_unclear' WHERE session_id = $1`, [id]);
    expect((await t.direct(MANAGER, product, { occurredAt: beforeCount })).status).toBe(201);
    expect(await t.onHand(product)).toBe(97);
  });

  it('RTV-43: a manual write-off that waits for the approval of a count sees that count', async () => {
    const product = await t.product();
    const session = randomUUID();
    await t.setLimit(OWNER, { mode: 'none', reason: 'our shop' });
    const at = new Date();
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await lockStock(tx, STORE_A_X, [product]);
      const waiting = t.direct(MANAGER, product, { occurredAt: at.toISOString() }).then((r) => r);
      await waitForLock(t.db, tx);
      await tx.query(
        `INSERT INTO count_sessions (id, tenant_id, store_id, scope_product_ids, opened_by, state, cut_at, cut_watermark, cut_taken_by, cut_snapshot,
                                     submitted_by, submitted_at, approved_by, approved_at, approval_policy, self_approved)
         VALUES ($1, $2, $3, ARRAY[$4::uuid], $5, 'confirmed', now(), 'w', $5, pg_current_snapshot(), $5, now(), $5, now(), 'strict_separation', false)`,
        [session, TENANT_A, STORE_A_X, product, OWNER.userId],
      );
      await tx.query(`INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref) VALUES ($1, $2, $3, $4)`, [
        session, TENANT_A, STORE_A_X, product,
      ]);
      // Counted at the very moment of the loss: that is not later than the count.
      await tx.query(
        `INSERT INTO count_observations (id, session_id, tenant_id, store_id, tenant_product_ref, location_id, inventory_status, counted_quantity,
                                         stocking_unit, counted_by, counted_at)
         SELECT gen_random_uuid(), $1, $2, $3::uuid, $4, id, 'sellable', 100, 'ea', $5, $6 FROM stock_locations WHERE store_id = $3 AND kind = 'primary'`,
        [session, TENANT_A, STORE_A_X, product, OWNER.userId, at],
      );
      await tx.query('COMMIT');
      expect(codeOf(await waiting)).toEqual(superseded);
      expect(await t.onHand(product)).toBe(100);
    } finally {
      tx.release(true);
    }
  });

  it.each([
    ['during the count blocks it, also when the count found no difference', false, null, [{ lineNo: 1, cause: 'counted' }]],
    ['during the count blocks it, also when only ERPNext could not take the line', false, 'count_up_without_valuation_history', [{ lineNo: 1, cause: 'counted' }]],
    ['before the count blocks it, also when only ERPNext could not take the line', true, 'count_up_without_valuation_history', [{ lineNo: 1, cause: 'counted' }]],
    ['during the count leaves it alone when the product was skipped', false, 'count_line_movement_unclear', []],
    ['before the count leaves it alone when the product was skipped', true, 'count_line_movement_unclear', []],
  ])('a Count Session approved after a request that was recorded %s', async (_name, cutLater, refusal, blocks) => {
    const product = await t.product();
    const session = randomUUID();
    await t.db.query(
      `INSERT INTO count_sessions (id, tenant_id, store_id, scope_product_ids, opened_by, state, cut_at, cut_watermark, cut_taken_by, cut_snapshot)
       VALUES ($1, $2, $3, ARRAY[$4::uuid], $5, 'cut_taken', now(), 'w', $5, pg_current_snapshot())`,
      [session, TENANT_A, STORE_A_X, product, OWNER.userId],
    );
    const request = await created(MANAGER, [t.line(product)]);
    expect(request.blocks).toEqual([{ lineNo: 1, cause: 'count_in_progress' }]);
    // The same for a request from before the cut: this moves the cut after the request.
    await t.db.query(`UPDATE count_sessions SET cut_snapshot = pg_current_snapshot() WHERE id = $1 AND $2`, [session, cutLater]);
    await t.db.query(
      `INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref, refusal_code) VALUES ($1, $2, $3, $4, $5)`,
      [session, TENANT_A, STORE_A_X, product, refusal],
    );
    await t.db.query(
      `UPDATE count_sessions SET state = 'confirmed', submitted_by = opened_by, submitted_at = now(), approved_by = opened_by,
              approved_at = now(), approval_policy = 'strict_separation', self_approved = false WHERE id = $1`,
      [session],
    );
    expect(await blocksOf(request.id)).toEqual(blocks);
    expect((await t.approve(OWNER, request.id)).status).toBe(blocks.length === 0 ? 200 : 409);
  });
});

describe('overlaps', () => {
  const unconfirmed = [409, 'adjustment_overlap_unconfirmed'];

  it('two waiting requests for the same stock are both approved, the second only once the first is confirmed', async () => {
    const product = await t.product();
    const monday = await created(MANAGER, [t.line(product)]);
    const tuesday = await created(MANAGER_2, [t.line(product)]);
    expect(tuesday.overlaps).toMatchObject([{ lineNo: 1, id: monday.id, kind: 'write_off', committed: false, quantity: '1.0000' }]);
    // One that still waits need not be confirmed.
    const first = await t.approve(OWNER, monday.id);
    expect(first.status).toBe(200);
    expect((await t.get(OWNER, tuesday.id)).body.overlaps).toMatchObject([{ id: monday.id, committed: true }]);
    const res = await t.approve(OWNER, tuesday.id);
    expect(codeOf(res)).toEqual(unconfirmed);
    expect(res.body.error.details).toEqual({ overlapIds: [monday.id] });
    expect(await t.onHand(product)).toBe(99);
    const approved = await t.approve(OWNER, tuesday.id, [monday.id, randomUUID()]);
    expect(approved.status).toBe(200);
    expect(approved.body.confirmedOverlapIds).toEqual([monday.id]);
    expect(await t.onHand(product)).toBe(98);
  });

  it('both approved at the same moment without a confirmation: exactly one passes', async () => {
    const product = await t.product();
    const [a, b] = [await created(MANAGER, [t.line(product)]), await created(MANAGER_2, [t.line(product)])];
    const answers = await Promise.all([t.approve(OWNER, a.id), t.approve(ADMIN, b.id)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.onHand(product)).toBe(99);
  });

  it('a write-off, a move and a count shortly before the request must each be confirmed, and the ids are kept', async () => {
    const product = await t.product();
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
    expect((await t.count(OWNER, product, '100')).status).toBe(201);
    const earlier = await created(MANAGER, [t.line(product)]);
    const count = earlier.overlaps[0];
    expect(earlier.overlaps).toMatchObject([{ kind: 'count', committed: true, quantity: null }]);
    expect((await t.approve(OWNER, earlier.id, [count.id])).status).toBe(200);
    expect((await t.move(MANAGER, product, '2')).status).toBe(201);
    await t.setLimit(OWNER, { mode: 'none', reason: 'x' });
    expect((await t.direct(MANAGER, product)).status).toBe(201);
    await t.setLimit(OWNER, limitOf('0'));

    const request = await created(MANAGER, [t.line(product)]);
    expect(request.overlaps.map((o: { kind: string; quantity: string | null }) => [o.kind, o.quantity]).sort()).toEqual([
      ['count', null], ['move', '2.0000'], ['write_off', '1.0000'], ['write_off', '1.0000'],
    ]);
    const ids: string[] = request.overlaps.map((o: { id: string }) => o.id);
    expect(ids).toContain(earlier.id);
    for (const missing of ids) {
      const res = await t.approve(OWNER, request.id, ids.filter((id) => id !== missing));
      expect(res.body.error.details).toEqual({ overlapIds: [missing] });
    }
    expect((await t.approve(OWNER, request.id, ids)).body.confirmedOverlapIds.sort()).toEqual([...ids].sort());
    const audit = await t.db.query(`SELECT metadata FROM audit_events WHERE target_id = $1 AND action LIKE '%approve'`, [request.id]);
    expect(audit.rows[0].metadata.confirmedOverlaps).toHaveLength(4);
  });

  it('looks back 24 hours, or to the time of the loss when that is earlier; a sale or other stock is no overlap', async () => {
    const product = await t.product();
    const old = await created(MANAGER, [t.line(product)]);
    expect((await t.approve(OWNER, old.id)).status).toBe(200);
    const client = await t.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL session_replication_role = replica`);
      await client.query(`UPDATE stock_movements SET received_at = now() - interval '26 hours' WHERE id IN (SELECT movement_id FROM write_off_records WHERE request_id = $1)`, [old.id]);
      await client.query('COMMIT');
    } finally {
      client.release(true);
    }
    expect((await created(MANAGER, [t.line(product, { quantity: '2' })])).overlaps).toEqual([]);
    const sinceThen = await created(MANAGER_2, [t.line(product, { occurredAt: new Date(Date.now() - 27 * 3_600_000).toISOString() })]);
    expect(sinceThen.overlaps.filter((o: { committed: boolean }) => o.committed)).toMatchObject([{ id: old.id }]);
    expect((await created(MANAGER, [t.line(product, { inventoryStatus: 'expired' })])).overlaps).toEqual([]);
  });
});

describe('batch products', () => {
  it('a line names its batch, at create and again at approval; the batch is on the movement', async () => {
    const product = await t.product({ mode: 'batch' });
    const batch = await t.batch(product, 'LOT-7');
    expect(codeOf(await t.create(MANAGER, [t.line(product)]))).toEqual([409, 'tracking_identity_required']);
    const request = await created(MANAGER, [t.line(product, { trackingIdentityId: batch })]);
    expect(request.lines[0]).toMatchObject({ trackingIdentityId: batch, trackingCode: 'LOT-7' });
    const other = await created(MANAGER, [t.line(product, { trackingIdentityId: await t.batch(product, 'LOT-8') })]);
    expect(other.overlaps).toEqual([]);
    expect((await t.approve(OWNER, request.id)).status).toBe(200);
    const moved = await t.db.query(`SELECT m.tracking_identity_id AS id FROM stock_movements m JOIN write_off_records w ON w.movement_id = m.id WHERE w.request_id = $1`, [request.id]);
    expect(moved.rows).toEqual([{ id: batch }]);
  });

  it('shows the recorded stock of the batch at the line, below zero too, only while the request waits (RTV-77)', async () => {
    const product = await t.product({ mode: 'batch' });
    const batch = await t.batch(product, 'LOT-77');
    const line = t.line(product, { trackingIdentityId: batch, quantity: '103' });

    const first = await created(MANAGER, [line]);
    expect(first.lines[0]).toMatchObject({ recordedBatchQuantity: '100.0000' });

    const approved = await t.approve(OWNER, first.id);
    expect(approved.body).toMatchObject({ state: 'approved' });
    expect(approved.body.lines[0].recordedBatchQuantity).toBeNull();

    // The approved write-off left the batch below zero, and the next approver sees it. Stock of another status is not in it.
    await t.stock(product, '7', { batch, status: 'damaged' });
    const next = await created(MANAGER, [line, t.line(await t.product(), { quantity: '1' })]);
    expect(next.lines.map((l: { recordedBatchQuantity: string | null }) => l.recordedBatchQuantity)).toEqual(['-3.0000', null]);
  });

  it('waits for a hold of the batch that is being placed at the same moment, and then writes nothing', async () => {
    const product = await t.product({ mode: 'batch' });
    const batch = await t.batch(product);
    const request = await created(MANAGER, [t.line(product, { trackingIdentityId: batch })]);
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(`SELECT 1 FROM tracking_identities WHERE id = $1 FOR UPDATE`, [batch]);
      const approval = t.approve(OWNER, request.id).then((res) => res);
      await waitForLock(t.db, tx);
      // What placing a hold does: the hold row, and the batch's stock moved into the hold's status.
      await tx.query(
        `INSERT INTO tracking_holds
           (id, tenant_id, tracking_identity_id, tenant_product_ref, kind, reason_code, command_fingerprint, placed_by)
         VALUES (gen_random_uuid(), $1, $2::uuid, $3, 'quality_hold', 'quality_hold', encode(sha256($2::uuid::text::bytea), 'hex'), $4)`,
        [TENANT_A, batch, product, OWNER.userId],
      );
      await tx.query(
        `INSERT INTO stock_movements
           (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason, occurred_at,
            created_by, stock_location_id, inventory_status, tracking_identity_id)
         SELECT gen_random_uuid(), tenant_id, store_id, 'adjustment', sign * quantity, stocking_unit, tenant_product_ref, 'hold', now(),
                created_by, stock_location_id, status, tracking_identity_id
           FROM stock_movements CROSS JOIN (VALUES (-1, 'sellable'), (1, 'quality_hold')) AS side(sign, status)
          WHERE tenant_product_ref = $1`,
        [product],
      );
      await tx.query('COMMIT');
      expect((await approval).status).toBe(409);
    } finally {
      await tx.query('ROLLBACK');
      tx.release(true);
    }
    expect([await t.onHand(product), await t.onHand(product, 'quality_hold')]).toEqual([0, 100]);
  });

  it('serial products are refused', async () => {
    const res = await t.create(MANAGER, [t.line(await t.product({ mode: 'serial' }))]);
    expect(res.status).toBe(409);
  });
});

describe('a shortage found by counting', () => {
  const shortage = (product: string, more: Partial<LineBody> = {}) => t.line(product, { kind: 'counted_shortage', ...more });
  const countSessionsOn = () =>
    t.db.query(`INSERT INTO tenant_inventory_settings (tenant_id, updated_by, count_sessions_enabled) VALUES ($1, $1, true)`, [TENANT_A]);

  it('is a request only when a Count Session cannot take it', async () => {
    const product = await t.product();
    expect((await created(MANAGER, [shortage(product)])).lines[0].kind).toBe('counted_shortage');
    await countSessionsOn();
    expect(codeOf(await t.create(MANAGER, [shortage(product)]))).toEqual([409, 'counted_shortage_needs_count_session']);
    expect((await t.create(MANAGER, [t.line(product)])).status).toBe(201);
    const batchProduct = await t.product({ mode: 'batch' });
    expect((await t.create(MANAGER, [shortage(batchProduct, { trackingIdentityId: await t.batch(batchProduct) })])).status).toBe(201);
  });

  it('is a request when the last approved count left the product uncorrected', async () => {
    await countSessionsOn();
    const product = await t.product();
    const approvedCount = async (daysAgo: number, refusal: string | null) => {
      const id = randomUUID();
      await t.db.query(
        `INSERT INTO count_sessions (id, tenant_id, store_id, scope_product_ids, opened_by, state, cut_at, cut_watermark, cut_taken_by,
                                     submitted_by, submitted_at, approved_by, approved_at, approval_policy, self_approved)
         VALUES ($1, $2, $3, ARRAY[$4::uuid], $5, 'closed', now(), 'w', $5, $5, now(), $5, now() - make_interval(days => $6), 'strict_separation', false)`,
        [id, TENANT_A, STORE_A_X, product, OWNER.userId, daysAgo],
      );
      await t.db.query(
        `INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref, refusal_code) VALUES ($1, $2, $3, $4, $5)`,
        [id, TENANT_A, STORE_A_X, product, refusal],
      );
    };
    await approvedCount(5, 'count_line_unmapped');
    expect((await t.create(MANAGER, [shortage(product)])).status).toBe(201);
    await approvedCount(3, 'count_up_without_valuation_history');
    expect((await t.create(MANAGER, [shortage(product)])).status).toBe(409);
    await approvedCount(2, 'count_line_unmapped');
    expect((await t.create(MANAGER, [shortage(product)])).status).toBe(201);
    await approvedCount(1, null);
    expect((await t.create(MANAGER, [shortage(product)])).status).toBe(409);
  });
});

describe('the list', () => {
  it('shows the waiting requests of the stores the caller reaches, oldest first, in pages', async () => {
    const product = await t.product();
    await t.stock(product, '10', { storeId: STORE_A_Y });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await created(MANAGER, [t.line(product, { quantity: String(i + 1) })])).id);
    const elsewhere = (await t.create(OWNER, [t.line(product)], {}, STORE_A_Y)).body.id;
    await t.age(ids[2]!, '2 days');

    const page1 = (await t.list(OWNER, '?limit=2')).body;
    expect(page1.items.map((r: { id: string }) => r.id)).toEqual([ids[2], ids[0]]);
    expect(page1).toMatchObject({ waitingCount: 4, blockedCount: 0, ownExpiredCount: 0 });
    expect(page1.oldestWaitingAt).toBe(page1.items[0].createdAt);
    const page2 = (await t.list(OWNER, `?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`)).body;
    expect(page2.items.map((r: { id: string }) => r.id)).toEqual([ids[1], elsewhere]);
    expect(page2.nextCursor).toBeNull();
    // A cursor belongs to the filter it was issued for.
    expect((await t.list(OWNER, `?limit=2&canApprove=true&cursor=${encodeURIComponent(page1.nextCursor)}`)).status).toBe(400);
    expect((await t.list(OWNER, '?cursor=nonsense')).status).toBe(400);

    expect((await t.list(MANAGER)).body).toMatchObject({ waitingCount: 3 });
    expect((await t.list(MANAGER_Y)).body.items.map((r: { id: string }) => r.id)).toEqual([elsewhere]);
    expect((await t.list(MANAGER, `?storeId=${STORE_A_Y}`)).status).toBe(404);
    expect((await t.list(OWNER, `?storeId=${STORE_A_Y}`)).body).toMatchObject({ waitingCount: 1 });
    expect((await t.list(OWNER_B)).body).toMatchObject({ items: [], waitingCount: 0 });
  });

  it('an owner or admin decides for every store of theirs, whichever is active; a manager only for the active one', async () => {
    const product = await t.product();
    await t.stock(product, '100', { storeId: STORE_A_Y });
    const atX = await created(MANAGER, [t.line(product)]);
    await t.create(MANAGER_Y, [t.line(product)], {}, STORE_A_Y).expect(201);
    await setActiveStore(ADMIN, STORE_A_Y);
    try {
      expect((await t.list(ADMIN)).body).toMatchObject({ waitingCount: 2 });
      expect((await t.list(ADMIN, `?storeId=${STORE_A_X}`)).body).toMatchObject({ waitingCount: 1 });
      expect((await t.approve(ADMIN, atX.id)).status).toBe(200);
    } finally {
      await setActiveStore(ADMIN, null);
    }
    expect((await t.list(MANAGER_Y)).body).toMatchObject({ waitingCount: 1 });
    expect((await t.list(MANAGER_Y, `?storeId=${STORE_A_X}`)).status).toBe(404);
  });

  it('"I can approve" follows the same rule as the approval', async () => {
    const product = await t.product();
    const plain = (await created(MANAGER, [t.line(product)])).id;
    const expired = (await created(MANAGER, [t.line(product, { inventoryStatus: 'expired' })])).id;
    const ownersExpired = (await created(OWNER, [t.line(product, { inventoryStatus: 'expired' })])).id;
    for (const who of [OWNER, OWNER_2, ADMIN, MANAGER, MANAGER_2, PLATFORM]) {
      const all = (await t.list(who)).body.items as { id: string; callerMayApprove: boolean }[];
      const mine = (await t.list(who, '?canApprove=true')).body.items as { id: string }[];
      expect(mine.map((r) => r.id)).toEqual(all.filter((r) => r.callerMayApprove).map((r) => r.id));
    }
    const ids = async (who: Person) => (await t.list(who, '?canApprove=true')).body.items.map((r: { id: string }) => r.id);
    expect(await ids(MANAGER_2)).toEqual([plain, ownersExpired]);
    expect(await ids(OWNER)).toEqual([plain, expired]);
    expect(await ids(PLATFORM)).toEqual([]);
  });
});
