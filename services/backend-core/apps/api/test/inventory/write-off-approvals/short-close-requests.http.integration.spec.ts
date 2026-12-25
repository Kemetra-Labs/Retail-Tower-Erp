/**
 * Jira RTV-46: closing a transfer short with a second person, over HTTP on real Postgres: who may ask, who may approve, and
 * what happens when goods still arrive.
 */
import 'reflect-metadata';

import type { PoolClient } from 'pg';

import { kindTools, type KindTools } from './__approval-kind-fixtures';
import {
  ADMIN, conforms, MANAGER, MANAGER_2, MANAGER_Y, OWNER, OWNER_2, OWNER_B, PLATFORM, STAFF, STORE_A_X, STORE_A_Y, TENANT_A,
  startHarness, stopHarness, tools, waitForLock, type Harness, type Person, type Tools,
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
  await k.transfersOn();
});

type Transfer = Awaited<ReturnType<KindTools['transfer']>>;

const codeOf = (res: { status: number; body: { error?: { code?: string } } }) => [res.status, res.body.error?.code];

/** Ask for a short close that must wait; its body. */
async function waiting(who: Person, transfer: Transfer) {
  const res = await k.requestShortClose(who, transfer);
  expect([res.status, res.body.state]).toEqual([201, 'pending']);
  return res.body;
}

const approve = (who: Person, id: string) => t.approve(who, id, [], undefined, STORE_A_Y);
const refusalOf = async (who: Person, id: string) => {
  const res = await approve(who, id);
  return res.status === 200 ? null : (res.body.error.details?.cause ?? res.status);
};
const noLimit = () => t.setLimit(OWNER, { mode: 'none', reason: 'our shop' }).expect(200);

async function lost(transfer: Transfer): Promise<{ closedBy: string | null; quantity: number }> {
  const r = await t.db.query(
    `SELECT closed_by AS "closedBy",
            (SELECT sum(short_closed_quantity)::float FROM shipment_transfer_lines WHERE transfer_id = $1) AS quantity
       FROM shipment_transfers WHERE id = $1`,
    [transfer['id']],
  );
  return r.rows[0];
}

/** Store Y is deleted while `work` runs. */
async function withoutStoreY(work: () => Promise<void>): Promise<void> {
  const deleted = (at: string) => t.db.query(`UPDATE stores SET deleted_at = ${at} WHERE id = $1`, [STORE_A_Y]);
  await deleted('now()');
  try {
    await work();
  } finally {
    await deleted('NULL');
  }
}

describe('at the starting limit', () => {
  it('the transfer stays open until a second person approves, and is then closed once', async () => {
    const [a, b] = [await t.product(), await t.product()];
    const transfer = await k.transfer([a, b]);
    expect((await k.receive(MANAGER_Y, transfer, '10', 0)).status).toBe(201);
    expect((await k.receive(MANAGER_Y, transfer, '4', 1)).status).toBe(201);
    const before = [await t.onHand(a), await t.onHand(b)];
    const body = await waiting(MANAGER_Y, transfer);
    expect(body).toMatchObject({
      kind: 'transfer_short_close', storeId: STORE_A_Y, createdBy: MANAGER_Y.userId, approvalCause: 'always', totalValue: '60.00000000',
      blocks: [], overlaps: [], callerRefusal: 'own_request', callerMayReject: false, someoneElseCanApprove: true, supplierReturn: null,
      // Only the second line of the transfer has something on the way, and it keeps its number.
      lines: [{ lineNo: 2, kind: 'short_close', tenantProductRef: b, quantity: '6.0000', reason: 'lost on the road' }],
      shortClose: {
        transferId: transfer['id'], sourceStoreId: STORE_A_X, destinationStoreId: STORE_A_Y, reason: 'lost on the road',
        dispatchedBy: OWNER.userId, receivedBy: [MANAGER_Y.userId],
      },
    });
    expect([await k.transferState(transfer), (await lost(transfer)).quantity]).toEqual(['partially_received', 0]);

    const answers = await Promise.all([approve(OWNER_2, body.id), approve(ADMIN, body.id)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([await k.transferState(transfer), await lost(transfer)]).toEqual(['closed', { closedBy: MANAGER_Y.userId, quantity: 6 }]);
    expect([await t.onHand(a), await t.onHand(b)]).toEqual(before);
    const audit = await t.db.query(
      `SELECT action, actor_user_id AS actor FROM audit_events WHERE target_id = ANY($1::uuid[]) AND action ~ 'write_off|close' ORDER BY action`,
      [[body.id, transfer['id']]],
    );
    expect(audit.rows.filter((r) => /approve|close/.test(r.action))).toHaveLength(2);
    expect(audit.rows.filter((r) => /approve|close/.test(r.action)).every((r) => [OWNER_2.userId, ADMIN.userId].includes(r.actor))).toBe(true);
    const discrepancy = await t.db.query(`SELECT count(*)::int AS n FROM shipment_transfer_discrepancies WHERE transfer_id = $1`, [transfer['id']]);
    expect(discrepancy.rows[0].n).toBe(1);
  });

  it('rejected, cancelled or expired: the transfer stays on the way and can be asked for again', async () => {
    const transfer = await k.transfer([await t.product()]);
    const rejected = await waiting(MANAGER_Y, transfer);
    expect((await t.reject(OWNER_2, rejected.id, 'look again', STORE_A_Y)).body.state).toBe('rejected');
    const cancelled = await waiting(MANAGER_Y, transfer);
    expect((await t.cancel(MANAGER_Y, cancelled.id, STORE_A_Y)).body.state).toBe('cancelled');
    const expired = await waiting(MANAGER_Y, transfer);
    await t.age(expired.id, '31 days');
    expect(codeOf(await approve(OWNER_2, expired.id))).toEqual([409, 'write_off_request_not_pending']);
    expect([await k.transferState(transfer), (await lost(transfer)).quantity]).toEqual(['in_transit', 0]);
    await waiting(MANAGER_Y, transfer);
  });

  it('one request at a time for a transfer', async () => {
    const transfer = await k.transfer([await t.product()]);
    const first = await waiting(MANAGER_Y, transfer);
    const second = await k.requestShortClose(OWNER_2, transfer);
    expect(codeOf(second)).toEqual([409, 'short_close_already_requested']);
    expect(second.body.error.details).toEqual({ requestId: first.id });
    const other = await k.transfer([await t.product()]);
    const answers = await Promise.all([OWNER_2, ADMIN].map((who) => k.requestShortClose(who, other)));
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('who decides', () => {
  it('whoever dispatched the goods never approves it, but may reject it', async () => {
    const transfer = await k.transfer([await t.product()], OWNER);
    const { id } = await waiting(MANAGER_Y, transfer);
    expect(await refusalOf(OWNER, id)).toBe('dispatched_transfer');
    expect((await t.get(OWNER, id, STORE_A_Y)).body).toMatchObject({
      callerMayApprove: false, callerMayReject: true, callerRefusal: 'dispatched_transfer', someoneElseCanApprove: true,
    });
    const mine = async (who: Person) => (await t.list(who, '?canApprove=true')).body.items.map((r: { id: string }) => r.id);
    expect([await mine(OWNER), await mine(OWNER_2)]).toEqual([[], [id]]);
    expect((await t.reject(OWNER, id, 'they are on the shelf', STORE_A_Y)).status).toBe(200);
  });

  it('needs an owner or tenant admin as the one who asks or the one who approves', async () => {
    await t.db.query(
      `INSERT INTO store_access (membership_id, tenant_id, store_id)
       SELECT id, tenant_id, $2 FROM memberships WHERE tenant_id = $1 AND user_id = $3 ON CONFLICT DO NOTHING`,
      [TENANT_A, STORE_A_Y, MANAGER_2.userId],
    );
    const byManager = await waiting(MANAGER_Y, await k.transfer([await t.product()]));
    expect(await refusalOf(MANAGER_2, byManager.id)).toBe('needs_owner_or_admin');
    expect((await t.reject(MANAGER_2, byManager.id, 'no', STORE_A_Y)).status).toBe(403);
    expect(await refusalOf(ADMIN, byManager.id)).toBeNull();
    const byOwner = await waiting(OWNER_2, await k.transfer([await t.product()]));
    expect(await refusalOf(MANAGER_2, byOwner.id)).toBeNull();
  });

  it('Retail Tower staff can ask, and neither approve nor close it alone, whatever the limit', async () => {
    const transfer = await k.transfer([await t.product()]);
    const { id } = await waiting(OWNER_2, transfer);
    expect(await refusalOf(PLATFORM, id)).toBe('not_an_approver');
    expect((await t.cancel(OWNER_2, id, STORE_A_Y)).status).toBe(200);
    await noLimit();
    expect((await waiting(PLATFORM, transfer)).approvalCause).toBe('needs_owner_or_admin');
  });

  it('is asked for by those who may close the transfer today', async () => {
    const transfer = await k.transfer([await t.product()]);
    // The source store's manager sees the transfer, and may not say that it did not arrive.
    expect(codeOf(await k.requestShortClose(MANAGER, transfer))).toEqual([403, 'forbidden']);
    expect((await k.requestShortClose(STAFF, transfer)).status).toBe(403);
    expect((await k.requestShortClose(OWNER_B, transfer)).status).toBe(404);
    expect((await t.list(OWNER)).body.waitingCount).toBe(0);
  });

  it('a tenant admin of the source store only can close it when nothing has to wait, and otherwise not ask', async () => {
    const access = (kind: 'all' | 'specific') =>
      t.db.query(`UPDATE memberships SET store_access_kind = $3 WHERE tenant_id = $1 AND user_id = $2`, [TENANT_A, ADMIN.userId, kind]);
    const transfer = await k.transfer([await t.product()]);
    await access('specific');
    await t.db.query(
      `INSERT INTO store_access (membership_id, tenant_id, store_id)
       SELECT id, tenant_id, $2 FROM memberships WHERE tenant_id = $1 AND user_id = $3 ON CONFLICT DO NOTHING`,
      [TENANT_A, STORE_A_X, ADMIN.userId],
    );
    try {
      // Its own code: the role is right, only the destination store is missing.
      expect(codeOf(await k.requestShortClose(ADMIN, transfer))).toEqual([403, 'short_close_needs_destination']);
      expect((await t.list(OWNER)).body.waitingCount).toBe(0);
      await noLimit();
      expect((await k.requestShortClose(ADMIN, transfer)).body).toMatchObject({ state: 'recorded', storeId: STORE_A_Y });
      expect(await k.transferState(transfer)).toBe('closed');
    } finally {
      await access('all');
    }
  });

  it.each(['directClose', 'requestShortClose'] as const)(
    'a store access taken away while %s waits no longer counts',
    async (route) => {
      const membership = `SELECT id, tenant_id, $2::uuid FROM memberships WHERE tenant_id = $1 AND user_id = $3`;
      const transfer = await k.transfer([await t.product()]);
      await noLimit();
      await t.db.query(`UPDATE memberships SET store_access_kind = 'specific' WHERE tenant_id = $1 AND user_id = $2`, [TENANT_A, ADMIN.userId]);
      await t.db.query(
        `INSERT INTO store_access (membership_id, tenant_id, store_id) ${membership} ON CONFLICT DO NOTHING`,
        [TENANT_A, STORE_A_X, ADMIN.userId],
      );
      const tx = await t.db.connect();
      try {
        await tx.query('BEGIN');
        await tx.query(
          `SELECT pg_advisory_xact_lock(hashtextextended('write_off_recorder:' || $1::uuid || ':' || $2::uuid || ':' || $3::uuid, 0))`,
          [TENANT_A, STORE_A_Y, ADMIN.userId],
        );
        const closing = k[route](ADMIN, transfer, 'gone').then((res) => res);
        await waitForLock(t.db, tx);
        await t.db.query(
          `DELETE FROM store_access WHERE (membership_id, tenant_id, store_id) IN (${membership})`,
          [TENANT_A, STORE_A_X, ADMIN.userId],
        );
        await tx.query('COMMIT');
        expect((await closing).status).toBe(404);
        expect(await k.transferState(transfer)).not.toBe('closed');
      } finally {
        await tx.query('ROLLBACK');
        tx.release();
        await t.db.query(`UPDATE memberships SET store_access_kind = 'all' WHERE tenant_id = $1 AND user_id = $2`, [TENANT_A, ADMIN.userId]);
      }
    },
  );
});

describe('the limit', () => {
  it('without a limit an owner closes it at once, and a store manager still waits for one', async () => {
    await noLimit();
    const transfer = await k.transfer([await t.product()]);
    const { id, approvalCause } = await waiting(MANAGER_Y, transfer);
    expect(approvalCause).toBe('needs_owner_or_admin');
    expect((await t.cancel(MANAGER_Y, id, STORE_A_Y)).status).toBe(200);
    // The one who dispatched it may close it alone when the shop has no limit.
    expect((await k.requestShortClose(OWNER, transfer)).body).toMatchObject({ state: 'recorded', approvalCause: null, totalValue: '100.00000000' });
    expect([await k.transferState(transfer), await lost(transfer)]).toEqual(['closed', { closedBy: OWNER.userId, quantity: 10 }]);
  });

  it('somebody who loses their role while the request waits for a lock closes nothing', async () => {
    const transfer = await k.transfer([await t.product()]);
    const lock = (tx: PoolClient) => tx.query(`SELECT 1 FROM shipment_transfers WHERE id = $1 FOR UPDATE`, [transfer.id]);
    expect((await t.demotedWhileWaiting(MANAGER_Y, lock, () => k.requestShortClose(MANAGER_Y, transfer))).status).toBe(404);
    expect(await lost(transfer)).toMatchObject({ closedBy: null });
    // Nothing waits either, so the next request is not a second one.
    await waiting(MANAGER_Y, transfer);
  });

  it('is measured with what the same person wrote off at the destination', async () => {
    await t.setLimit(OWNER, { mode: 'limit', limitAmount: '105', reason: 'our shop' }).expect(200);
    const product = await t.product();
    await t.stock(product, '50', { storeId: STORE_A_Y });
    expect((await k.requestShortClose(OWNER_2, await k.transfer([product]))).body.state).toBe('recorded');
    expect((await t.create(OWNER_2, [t.line(product)], {}, STORE_A_Y)).body).toMatchObject({ state: 'pending', approvalCause: 'over_limit' });
    expect((await t.create(OWNER_2, [t.line(product)], {}, STORE_A_X)).body.state).toBe('recorded');
  });
});

describe('the older route holds the same limit', () => {
  const refused = (cause: string) => ({ code: 'adjustment_approval_required', details: { cause, route: 'short_close_request' } });
  const kept = async (transfer: Transfer) =>
    (
      await t.db.query(
        `SELECT r.state, r.created_by AS by FROM transfer_short_close_requests s JOIN write_off_requests r ON r.id = s.request_id
          WHERE s.transfer_id = $1`,
        [transfer['id']],
      )
    ).rows;

  it('at the starting limit one person closes nothing short by it', async () => {
    const transfer = await k.transfer([await t.product()]);
    const res = await k.directClose(OWNER, transfer, 'gone');
    expect(res.status).toBe(409);
    conforms('ShipmentTransfer', 'ShortCloseApprovalError')(res);
    expect(res.body.error).toMatchObject(refused('always'));
    expect([await k.transferState(transfer), (await lost(transfer)).quantity]).toEqual(['in_transit', 0]);
    expect(await kept(transfer)).toEqual([]);
  });

  it('with no limit an owner closes it short and the evidence is kept; Retail Tower staff still cannot alone', async () => {
    const transfer = await k.transfer([await t.product()]);
    await noLimit();
    const staff = await k.directClose(PLATFORM, transfer, 'gone');
    expect(staff.status).toBe(409);
    expect(staff.body.error).toMatchObject(refused('needs_owner_or_admin'));
    expect((await k.directClose(OWNER, transfer, 'gone')).status).toBe(200);
    expect(await kept(transfer)).toEqual([{ state: 'recorded', by: OWNER.userId }]);
    expect(await lost(transfer)).toEqual({ closedBy: OWNER.userId, quantity: 10 });
  });
});

describe('goods that still arrive', () => {
  const changed = [409, 'transfer_changed'];

  it('part of them: the request can no longer be approved, and a new one asks for what is left', async () => {
    const transfer = await k.transfer([await t.product()]);
    const { id } = await waiting(OWNER_2, transfer);
    expect((await k.receive(MANAGER_Y, transfer, '4')).status).toBe(201);
    expect((await t.get(ADMIN, id, STORE_A_Y)).body.blocks).toEqual([{ lineNo: null, cause: 'transfer_changed' }]);
    expect((await t.list(ADMIN)).body).toMatchObject({ waitingCount: 1, blockedCount: 1 });
    expect(codeOf(await approve(ADMIN, id))).toEqual(changed);
    expect((await lost(transfer)).quantity).toBe(0);
    expect((await t.cancel(OWNER_2, id, STORE_A_Y)).status).toBe(200);
    const again = await waiting(OWNER_2, transfer);
    expect(again.lines).toMatchObject([{ quantity: '6.0000' }]);
    expect((await approve(ADMIN, again.id)).status).toBe(200);
    expect((await lost(transfer)).quantity).toBe(6);
  });

  it('all of them: receiving and closing work as before while a request waits, and nothing is left to ask for', async () => {
    const transfer = await k.transfer([await t.product()]);
    const { id } = await waiting(OWNER_2, transfer);
    expect((await k.receive(MANAGER_Y, transfer, '10')).status).toBe(201);
    expect((await t.cancel(OWNER_2, id, STORE_A_Y)).status).toBe(200);
    expect(codeOf(await k.requestShortClose(OWNER_2, transfer))).toEqual([409, 'shipment_transfer_not_in_state']);
    expect((await k.directClose(MANAGER_Y, transfer, null)).status).toBe(200);
    expect([await k.transferState(transfer), (await lost(transfer)).quantity]).toEqual(['closed', 0]);
  });

  it('at the same moment as the approval: whichever is second is refused', async () => {
    const transfer = await k.transfer([await t.product()]);
    const { id } = await waiting(OWNER_2, transfer);
    const tx = await t.db.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(`SELECT 1 FROM shipment_transfers WHERE id = $1 FOR UPDATE`, [transfer['id']]);
      const approval = approve(ADMIN, id).then((res) => res);
      await waitForLock(t.db, tx);
      await tx.query(`UPDATE shipment_transfer_lines SET received_quantity = received_quantity + 1 WHERE transfer_id = $1`, [transfer['id']]);
      await tx.query('COMMIT');
      expect(codeOf(await approval)).toEqual(changed);
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
    expect((await lost(transfer)).quantity).toBe(0);
  });

  it('closed on the older route meanwhile: the request is refused', async () => {
    const transfer = await k.transfer([await t.product()]);
    const { id } = await waiting(MANAGER_Y, transfer);
    await noLimit();
    expect((await k.directClose(OWNER, transfer, 'gone')).status).toBe(200);
    expect(codeOf(await approve(OWNER_2, id))).toEqual(changed);
    expect(codeOf(await k.requestShortClose(OWNER_2, transfer))[0]).toBe(409);
    expect((await lost(transfer)).closedBy).toBe(OWNER.userId);
  });
});

describe('a destination store that was deleted', () => {
  it('those with access to every store ask and approve; its manager does neither', async () => {
    const [transfer, other] = [await k.transfer([await t.product()]), await k.transfer([await t.product()])];
    const earlier = await waiting(MANAGER_Y, transfer);
    await withoutStoreY(async () => {
      expect(await refusalOf(MANAGER_Y, earlier.id)).toBe(404);
      expect((await approve(OWNER_2, earlier.id)).status).toBe(200);
      const later = await waiting(OWNER_2, other);
      expect(later.someoneElseCanApprove).toBe(true);
      expect((await t.list(ADMIN, '?canApprove=true')).body.items.map((r: { id: string }) => r.id)).toEqual([later.id]);
      expect((await approve(ADMIN, later.id)).status).toBe(200);
    });
    expect([await k.transferState(transfer), await k.transferState(other)]).toEqual(['closed', 'closed']);
  });
});
