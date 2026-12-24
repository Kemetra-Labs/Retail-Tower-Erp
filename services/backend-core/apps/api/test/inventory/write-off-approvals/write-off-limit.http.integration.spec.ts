/**
 * Jira RTV-28: when a write-off passes alone and when it needs a second person, over HTTP on real Postgres. Covers the
 * tenant's limit, the older manual movement and the immediate count. Requests have their own spec.
 */
import 'reflect-metadata';

import {
  ADMIN, MANAGER, MANAGER_2, OWNER, OWNER_2, PLATFORM, STAFF, STORE_A_X, TENANT_A, startHarness, stopHarness, tools, waitForLock,
  type Harness, type Person, type Tools,
} from './__http-harness';

let harness: Harness | null = null;
let t: Tools;

beforeAll(async () => {
  harness = await startHarness();
  t = tools(harness);
}, 240_000);
afterAll(() => stopHarness(harness), 60_000);
beforeEach(() => t.reset());

const limitOf = (limitAmount: string) => ({ mode: 'limit', limitAmount, reason: 'our shop' });
const NONE = { mode: 'none', reason: 'our shop' };

const refused = (cause: string, more: object = {}) => ({
  error: expect.objectContaining({
    code: 'adjustment_approval_required',
    details: expect.objectContaining({ cause, ...more }),
  }),
});

async function records(productId: string) {
  const r = await t.db.query(
    `SELECT w.source, w.reason, w.recorded_by, w.approved_by, w.limit_mode, w.limit_amount::text, w.unit_price::text,
            w.line_value::text, w.unknown_value_cause
       FROM write_off_records w JOIN stock_movements m ON m.id = w.movement_id
      WHERE m.tenant_product_ref = $1 ORDER BY w.created_at`,
    [productId],
  );
  return r.rows;
}

describe('the setting', () => {
  it('starts at zero and says that nobody chose it', async () => {
    const res = await t.getLimit(MANAGER);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: 'limit', limitAmount: '0.0000', isDefault: true, reason: null, changedAt: null, changedBy: null });
  });

  it('is changed by the owner, with a reason and one audit row; repeating it writes nothing', async () => {
    const audits = async () =>
      (
        await t.db.query(
          `SELECT actor_user_id, metadata FROM audit_events WHERE tenant_id = $1 AND action = 'inventory.write_off_limit.update'`,
          [TENANT_A],
        )
      ).rows;
    const before = (await audits()).length;
    const res = await t.setLimit(OWNER, limitOf('500'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mode: 'limit', limitAmount: '500.0000', isDefault: false, reason: 'our shop', changedBy: OWNER.userId });
    expect((await t.setLimit(OWNER, limitOf('500.00'))).body).toEqual(res.body);
    const rows = await audits();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({
      actor_user_id: OWNER.userId,
      metadata: { old: { mode: 'limit', limitAmount: '0.0000', isDefault: true }, new: { mode: 'limit', limitAmount: '500.0000' }, reason: 'our shop' },
    });
  });

  it('choosing zero is a choice: no longer the default', async () => {
    expect((await t.setLimit(OWNER, limitOf('0'))).body).toMatchObject({ limitAmount: '0.0000', isDefault: false });
  });

  it.each([
    ['a tenant admin', ADMIN],
    ['a store manager', MANAGER],
    ['Retail Tower staff', PLATFORM],
  ])('is not changed by %s', async (_name, who: Person) => {
    const res = await t.setLimit(who, NONE);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('write_off_limit_owner_only');
    expect((await t.getLimit(OWNER)).body.isDefault).toBe(true);
  });

  it.each([
    ['no amount', { mode: 'limit', reason: 'x' }],
    ['an empty amount', { mode: 'limit', limitAmount: '', reason: 'x' }],
    ['a negative amount', { mode: 'limit', limitAmount: '-1', reason: 'x' }],
    ['a null amount', { mode: 'limit', limitAmount: null, reason: 'x' }],
    ['no mode', { limitAmount: '5', reason: 'x' }],
    ['none with an amount', { mode: 'none', limitAmount: '5', reason: 'x' }],
    ['no reason', { mode: 'none' }],
    ['a blank reason', { mode: 'none', reason: '  ' }],
  ])('%s is a 400, never "no check"', async (_name, body) => {
    expect((await t.setLimit(OWNER, body)).status).toBe(400);
    expect((await t.getLimit(OWNER)).body).toMatchObject({ mode: 'limit', limitAmount: '0.0000', isDefault: true });
  });

  it('an owner whose membership ends while the change waits no longer makes it', async () => {
    const tx = await t.db.connect();
    const revoke = (revoked: boolean) =>
      t.db.query(`UPDATE memberships SET revoked_at = CASE WHEN $2 THEN now() END WHERE user_id = $1`, [OWNER_2.userId, revoked]);
    try {
      await tx.query('BEGIN');
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtextextended('tenant_inventory_settings:' || $1::text, 0))`, [TENANT_A]);
      const waiting = t.setLimit(OWNER_2, NONE).then((r) => r);
      await waitForLock(t.db, tx);
      await revoke(true);
      await tx.query('COMMIT');
      expect((await waiting).status).toBe(403);
    } finally {
      tx.release(true);
      await revoke(false);
    }
    expect((await t.getLimit(OWNER)).body).toMatchObject({ mode: 'limit', isDefault: true });
  });

  it('a store employee does not reach it', async () => {
    expect((await t.getLimit(STAFF)).status).toBe(403);
  });
});

describe('the manual movement', () => {
  it.each([
    ['no settings row', null],
    ['a row with no choice', `INSERT INTO tenant_inventory_settings (tenant_id, updated_by) VALUES ($1, $1)`],
    [
      'a limit of zero',
      `INSERT INTO tenant_inventory_settings (tenant_id, updated_by, write_off_limit_mode, write_off_limit_amount,
         write_off_limit_reason, write_off_limit_changed_at, write_off_limit_changed_by) VALUES ($1, $1, 'limit', 0, 'x', now(), $1)`,
    ],
  ])('with %s the smallest write-off is refused, for everybody, and nothing is written', async (_name, sql) => {
    if (sql) await t.db.query(sql, [TENANT_A]);
    const product = await t.product({ price: '0.0001' });
    for (const who of [OWNER, ADMIN, MANAGER, PLATFORM]) {
      const res = await t.direct(who, product, { quantity: '-0.0001' });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject(refused('always', { limit: { mode: 'limit', limitAmount: '0.0000' }, route: 'write_off_request', someoneElseCanApprove: true }));
    }
    expect(await t.onHand(product)).toBe(100);
    expect(await records(product)).toEqual([]);
  });

  it('a negative adjustment is a write-off too; adding stock is not', async () => {
    const product = await t.product();
    expect((await t.direct(MANAGER, product, { movementType: 'adjustment' })).status).toBe(409);
    expect((await t.direct(MANAGER, product, { movementType: 'adjustment', quantity: '1' })).status).toBe(201);
    expect((await t.direct(MANAGER, product, { movementType: 'inbound', quantity: '1' })).status).toBe(201);
    expect(await t.onHand(product)).toBe(102);
  });

  it('passes at the limit and is refused just above it', async () => {
    await t.setLimit(OWNER, limitOf('500'));
    const product = await t.product({ price: '500.00' });
    const over = await t.product({ price: '500.01' });
    expect((await t.direct(MANAGER, over)).body).toMatchObject(refused('over_limit', { limit: { mode: 'limit', limitAmount: '500.0000' } }));
    expect((await t.direct(MANAGER, product)).status).toBe(201);
    expect(await records(product)).toEqual([
      {
        source: 'manual', reason: 'broken', recorded_by: MANAGER.userId, approved_by: null, limit_mode: 'limit',
        limit_amount: '500.0000', unit_price: '500.0000', line_value: '500.00000000', unknown_value_cause: null,
      },
    ]);
  });

  it('adds up what the same person wrote off in 24 hours; another person has their own total', async () => {
    await t.setLimit(OWNER, limitOf('15'));
    const product = await t.product({ price: '10' });
    expect((await t.direct(MANAGER, product)).status).toBe(201);
    expect((await t.direct(MANAGER, product)).body).toMatchObject(refused('over_limit'));
    expect((await t.direct(MANAGER_2, product)).status).toBe(201);
  });

  it('two at the same moment cannot both fit under the total', async () => {
    await t.setLimit(OWNER, limitOf('15'));
    const [a, b] = [await t.product({ price: '10' }), await t.product({ price: '10' })];
    const answers = await Promise.all([t.direct(MANAGER, a), t.direct(MANAGER, b)]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it.each([
    ['no price', { price: null }, {}],
    ['a zero price', { price: '0' }, {}],
    ['a weighed unit', { unit: 'kg' }, { stockingUnit: 'kg' }],
  ])('above zero, %s always needs approval', async (_name, options, overrides) => {
    await t.setLimit(OWNER, limitOf('1000000'));
    expect((await t.direct(OWNER, await t.product(options), overrides)).body).toMatchObject(refused('unknown_value'));
  });

  it('above zero, goods with no product always need approval', async () => {
    await t.setLimit(OWNER, limitOf('1000000'));
    expect((await t.direct(OWNER, null)).body).toMatchObject(refused('unknown_value'));
  });

  it('with the check off it passes and is still recorded', async () => {
    await t.setLimit(OWNER, NONE);
    const product = await t.product({ price: null });
    expect((await t.direct(MANAGER, product)).status).toBe(201);
    expect(await records(product)).toMatchObject([{ limit_mode: 'none', limit_amount: null, line_value: null, unknown_value_cause: 'no_price' }]);
  });

  it('held stock stays closed to a store manager, whatever the limit', async () => {
    await t.setLimit(OWNER, NONE);
    const product = await t.product();
    expect((await t.direct(MANAGER, product, { inventoryStatus: 'quality_hold' })).status).toBe(403);
    expect((await t.direct(OWNER, product, { inventoryStatus: 'quality_hold' })).status).toBe(201);
    const staff = await t.direct(PLATFORM, product, { inventoryStatus: 'quality_hold' });
    expect([staff.status, staff.body.error.details.cause]).toEqual([409, 'held_stock']);
  });

  it('says when nobody else can approve', async () => {
    const product = await t.product();
    const others = [OWNER_2, ADMIN, MANAGER, MANAGER_2].map((p) => p.userId);
    await t.db.query(`UPDATE memberships SET revoked_at = now() WHERE user_id = ANY($1::uuid[])`, [others]);
    try {
      const res = await t.direct(OWNER, product);
      expect(res.body).toMatchObject(refused('always', { someoneElseCanApprove: false }));
      expect(res.body.error.message).toContain('change the limit');
    } finally {
      await t.db.query(`UPDATE memberships SET revoked_at = NULL WHERE user_id = ANY($1::uuid[])`, [others]);
    }
  });
});

describe('the immediate count', () => {
  it('a count that lowers stock is refused at zero, with the shortage, and nothing is written', async () => {
    const product = await t.product();
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
    const res = await t.count(OWNER, product, '97');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject(refused('always', { route: 'write_off_request', shortage: '3.0000' }));
    expect(await t.onHand(product)).toBe(100);
    expect((await t.db.query(`SELECT 1 FROM stock_counts WHERE tenant_product_ref = $1`, [product])).rows).toEqual([]);
    expect((await t.count(OWNER, product, '100')).status).toBe(201);
    expect((await t.count(OWNER, product, '104')).status).toBe(201);
  });

  it('passes under the limit and leaves its own record, which counts in the total', async () => {
    await t.setLimit(OWNER, limitOf('35'));
    const product = await t.product({ price: '10' });
    await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
    expect((await t.count(MANAGER, product, '97')).status).toBe(201);
    expect(await records(product)).toMatchObject([{ source: 'count', reason: null, line_value: '30.00000000' }]);
    expect((await t.direct(MANAGER, product)).body).toMatchObject(refused('over_limit'));
  });

  // RTV-60: the count is written to the primary location as sellable, whatever it was meant to cover.
  describe('a product with stock in another position', () => {
    /** 50 sellable in the primary location and 10 somewhere else. */
    const split = async (elsewhere: 'status' | 'location') => {
      await t.setLimit(OWNER, NONE);
      const product = await t.product({ stock: '50' });
      await t.db.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status <> 'sellable'`, [product]);
      await t.stock(product, '10', { status: elsewhere === 'status' ? 'damaged' : 'sellable' });
      if (elsewhere === 'location') {
        const shelf = await t.db.query<{ id: string }>(
          `INSERT INTO stock_locations (id, tenant_id, store_id, kind, code, name)
           VALUES (gen_random_uuid(), $1, $2, 'storage', left(gen_random_uuid()::text, 8), 'Back room') RETURNING id`,
          [TENANT_A, STORE_A_X],
        );
        await t.db.query(`UPDATE stock_movements SET stock_location_id = $2 WHERE tenant_product_ref = $1 AND quantity = 10`, [product, shelf.rows[0]!.id]);
      }
      return product;
    };

    it.each([
      ['lowers', 'status', '50'], ['matches', 'status', '60'], ['raises', 'status', '65'],
      ['lowers', 'location', '50'], ['matches', 'location', '60'], ['raises', 'location', '65'],
    ] as const)('refuses a count that %s stock (other %s), and writes nothing', async (_does, elsewhere, counted) => {
      const product = await split(elsewhere);
      const audits = (await t.db.query(`SELECT count(*)::int AS n FROM audit_events WHERE action = 'inventory.count.record'`)).rows[0].n;
      const res = await t.count(OWNER, product, counted);
      expect([res.status, res.body.error?.code]).toEqual([409, 'count_position_ambiguous']);
      expect(res.body.error.details.positions).toHaveLength(2);
      const written = await t.db.query(
        `SELECT (SELECT count(*)::int FROM stock_counts WHERE tenant_product_ref = $1) AS counts,
                (SELECT count(*)::int FROM stock_movements WHERE tenant_product_ref = $1) AS movements,
                (SELECT count(*)::int FROM audit_events WHERE action = 'inventory.count.record') AS audits`,
        [product],
      );
      expect(written.rows).toEqual([{ counts: 0, movements: 2, audits }]);
    });

    it('refuses it too when the other position is negative', async () => {
      const product = await split('status');
      await t.stock(product, '-15', { status: 'damaged' });
      expect((await t.count(OWNER, product, '50')).body.error?.code).toBe('count_position_ambiguous');
    });

    it('counts it once the other stock is gone', async () => {
      const product = await split('status');
      await t.stock(product, '-10', { status: 'damaged' });
      expect((await t.count(OWNER, product, '55')).body).toMatchObject({ variance: '5.0000' });
      expect(await t.onHand(product)).toBe(55);
    });
  });
});
