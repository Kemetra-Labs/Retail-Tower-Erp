/**
 * RTV-71: `listWriteOffBatches`, the batches one store has a history of, for one product. It lets a store manager name
 * any batch of their own store on a write-off, without the tenant-wide batch list (which stays owner / tenant_admin).
 *
 * Runs on the RTV-28 HTTP harness: real InventoryModule, real Postgres with every migration and the NOBYPASSRLS role.
 */
import { randomUUID } from 'node:crypto';

import request from 'supertest';

import { SAFETY_REASON_CODE_INPUTS } from '../../../src/inventory/safety/safety.common';
import { seedConsoleMember } from '../../_helpers/console-members';
import { PRODUCT_B_ACTIVE } from '../../catalog/__support__/isolation-harness';
import { allContracts, contractDocument } from '../../_helpers/openapi-contract';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import {
  ADMIN,
  MANAGER,
  MANAGER_Y,
  OWNER,
  OWNER_B,
  PLATFORM,
  STAFF,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  startHarness,
  stopHarness,
  tools,
  type Harness,
  type Person,
  type Tools,
} from '../write-off-approvals/__http-harness';

let harness: Harness | null = null;
let t: Tools;

/** A manager of both stores whose session has store X active. */
const TWO_STORES: Person = {
  userId: '71710000-0000-4000-8000-000000000001',
  session: '71710000-0000-4000-8000-000000000101',
};

beforeAll(async () => {
  harness = await startHarness();
  t = tools(harness);
  await seedConsoleMember(harness.env.admin, {
    tenantId: TENANT_A,
    userId: TWO_STORES.userId,
    email: 'rtv71-two-stores@example.test',
    membershipId: randomUUID(),
    roleId: randomUUID(),
    roleCode: 'store_manager',
    stores: [STORE_A_X, STORE_A_Y],
    sessions: { [TWO_STORES.session]: STORE_A_X },
  });
}, 300_000);

afterAll(async () => {
  await stopHarness(harness);
}, 60_000);

const path = (productId: string, storeId = STORE_A_X, query = ''): string =>
  `/api/inventory/v1/stores/${storeId}/products/${productId}/write-off-batches${query}`;

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);

interface Position {
  stockLocationId: string;
  inventoryStatus: string;
  quantity: string;
}
interface Batch {
  trackingIdentityId: string;
  code: string;
  expiryDate: string | null;
  positions: Position[];
}
interface Page {
  items: Batch[];
  nextCursor: string | null;
}

/** A 200 that also conforms to the contract. */
async function page(who: Person, productId: string, storeId = STORE_A_X, query = ''): Promise<Page> {
  const res = await t.read(who, path(productId, storeId, query)).expect(200);
  if (!ajv.getSchema('inventory')) ajv.addSchema(contractDocument(allContracts(), 'inventory') as object, 'inventory');
  const validate = ajv.getSchema('inventory#/components/schemas/WriteOffBatchList');
  if (!validate) throw new Error('ajv cannot resolve WriteOffBatchList');
  if (!validate(res.body)) throw new Error(`${JSON.stringify(validate.errors)} in ${JSON.stringify(res.body)}`);
  return res.body as Page;
}

/** A batch with no movement yet. */
async function identity(productId: string, code: string, expiry: string | null = null): Promise<string> {
  const id = randomUUID();
  await t.db.query(
    `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code, expiry_date)
     VALUES ($1, $2, $3, 'batch', $4, $5::date)`,
    [id, TENANT_A, productId, code, expiry],
  );
  return id;
}

const move = (productId: string, batch: string, quantity: string, status = 'sellable', storeId = STORE_A_X) =>
  t.stock(productId, quantity, { batch, status, storeId });

const shown = (items: Batch[]) =>
  items.map((b) => [b.code, b.positions.map((p) => `${p.inventoryStatus}:${p.quantity}`)]);

describe('what a store manager sees', () => {
  it('lists every batch with a history in the store, stocked first, then by expiry and code', async () => {
    const product = await t.product({ mode: 'batch' });
    const healthy = await identity(product, 'HEALTHY', '2030-05-01');
    await move(product, healthy, '10');
    await move(product, healthy, '-3');
    const noDate = await identity(product, 'NODATE');
    await move(product, noDate, '4');
    const damaged = await identity(product, 'DAMAGED', '2029-01-01');
    await move(product, damaged, '2', 'damaged');
    const expired = await identity(product, 'EXPIRED', '2020-01-01');
    await move(product, expired, '1', 'expired');
    const held = await identity(product, 'HELD', '2029-06-01');
    await move(product, held, '5', 'quality_hold');
    const gone = await identity(product, 'GONE', '2028-01-01');
    await move(product, gone, '6');
    await move(product, gone, '-6');
    const short = await identity(product, 'SHORT', '2027-01-01');
    await move(product, short, '-2');
    await identity(product, 'NEVER-HERE', '2027-01-01');

    const body = await page(MANAGER, product);

    expect(shown(body.items)).toEqual([
      ['EXPIRED', ['expired:1.0000']],
      ['DAMAGED', ['damaged:2.0000']],
      ['HELD', ['quality_hold:5.0000']],
      ['HEALTHY', ['sellable:7.0000']],
      ['NODATE', ['sellable:4.0000']],
      ['SHORT', ['sellable:-2.0000']],
      ['GONE', []],
    ]);
    expect(body.nextCursor).toBeNull();
    const location = await t.db.query<{ id: string }>(
      `SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`,
      [STORE_A_X],
    );
    expect(body.items.find((b) => b.code === 'HEALTHY')).toEqual({
      trackingIdentityId: healthy,
      code: 'HEALTHY',
      expiryDate: '2030-05-01',
      positions: [{ stockLocationId: location.rows[0]!.id, inventoryStatus: 'sellable', quantity: '7.0000' }],
    });
    expect(Object.keys(body).sort()).toEqual(['items', 'nextCursor']);
  });

  it('gives each status of a batch its own balance, and ranks by any stock at all', async () => {
    const product = await t.product({ mode: 'batch' });
    const mixed = await identity(product, 'MIXED', '2029-01-01');
    await move(product, mixed, '3', 'damaged');
    await move(product, mixed, '-1');
    await move(product, mixed, '2', 'expired');
    await move(product, mixed, '-2', 'expired');
    const short = await identity(product, 'SHORT', '2027-01-01');
    await move(product, short, '-1');

    expect(shown((await page(MANAGER, product)).items)).toEqual([
      ['MIXED', ['damaged:3.0000', 'sellable:-1.0000']],
      ['SHORT', ['sellable:-1.0000']],
    ]);
  });

  it("shows only the path store's balances and batches", async () => {
    const product = await t.product({ mode: 'batch' });
    const both = await identity(product, 'BOTH');
    await move(product, both, '2');
    await move(product, both, '9', 'sellable', STORE_A_Y);
    const elsewhere = await identity(product, 'ELSEWHERE');
    await move(product, elsewhere, '9', 'sellable', STORE_A_Y);

    expect(shown((await page(MANAGER, product)).items)).toEqual([['BOTH', ['sellable:2.0000']]]);
    expect(shown((await page(MANAGER_Y, product, STORE_A_Y)).items)).toEqual([
      ['BOTH', ['sellable:9.0000']],
      ['ELSEWHERE', ['sellable:9.0000']],
    ]);
  });

  it('answers an empty list for an untracked and for a serial product', async () => {
    const plain = await t.product();
    const serial = await t.product({ mode: 'serial' });
    const unit = randomUUID();
    await t.db.query(
      `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code) VALUES ($1, $2, $3, 'serial', 'SN-1')`,
      [unit, TENANT_A, serial],
    );
    await t.stock(serial, '1', { batch: unit });

    expect(await page(MANAGER, plain)).toEqual({ items: [], nextCursor: null });
    expect(await page(MANAGER, serial)).toEqual({ items: [], nextCursor: null });
  });
});

describe('who may read which store', () => {
  let product: string;
  beforeAll(async () => {
    product = await t.product({ mode: 'batch' });
    await t.batch(product, 'LOT-A');
  });

  it.each([
    ['an owner', OWNER],
    ['a tenant admin', ADMIN],
    ['Retail Tower staff', PLATFORM],
  ])('lets %s read the store', async (_label, who) => {
    expect((await page(who, product)).items).toHaveLength(1);
  });

  it('hides a store the caller does not reach, a foreign tenant and an unknown store alike', async () => {
    const refusals = await Promise.all([
      t.read(MANAGER_Y, path(product)),
      t.read(OWNER_B, path(product)),
      t.read(MANAGER, path(product, STORE_A_Y)),
      t.read(MANAGER, path(product, randomUUID())),
      t.read(OWNER, path(product, randomUUID())),
    ]);
    for (const res of refusals) {
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Not Found');
    }
  });

  it('answers 404 for a product that is not in the tenant', async () => {
    await t.read(MANAGER, path(randomUUID())).expect(404);
    await t.read(MANAGER, path(PRODUCT_B_ACTIVE)).expect(404);
  });

  it('narrows a manager to the active store, but not an owner', async () => {
    await page(TWO_STORES, product);
    await t.read(TWO_STORES, path(product, STORE_A_Y)).expect(404);
    await page(OWNER, product, STORE_A_Y);
  });

  it('refuses store staff and every bearer token', async () => {
    await t.read(STAFF, path(product)).expect(403);
    await request(harness!.app.getHttpServer()).get(path(product)).set('Authorization', 'Bearer any-token').expect(401);
    await request(harness!.app.getHttpServer()).get(path(product)).expect(401);
  });

  it('leaves the tenant-wide batch list closed to a manager', async () => {
    await t.read(MANAGER, `/api/inventory/v1/products/${product}/tracking-identities`).expect(404);
  });

  it('answers 404 for a deleted store, even to the owner', async () => {
    await t.db.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [STORE_A_Y]);
    try {
      await t.read(OWNER, path(product, STORE_A_Y)).expect(404);
    } finally {
      await t.db.query(`UPDATE stores SET deleted_at = NULL WHERE id = $1`, [STORE_A_Y]);
    }
  });
});

describe('pages', () => {
  it('walks every batch once, across the stocked and empty groups, tied and missing expiry dates', async () => {
    const product = await t.product({ mode: 'batch' });
    const rows: ReadonlyArray<readonly [string, string | null, string]> = [
      ['B', '2030-01-01', '1'],
      ['A', '2030-01-01', '1'],
      ['C', null, '1'],
      ['D', '2028-01-01', '-1'],
      ['E', null, '-1'],
    ];
    for (const [code, expiry, quantity] of rows) await move(product, await identity(product, code, expiry), quantity);

    const seen: string[] = [];
    let cursor: string | null = null;
    // One at a time: every sort key, a tied expiry and a missing expiry included, is carried by a cursor once.
    do {
      const body: Page = await page(MANAGER, product, STORE_A_X, `?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...body.items.map((b) => b.code));
      cursor = body.nextCursor;
    } while (cursor);

    expect(seen).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('refuses a cursor of another store or product, a broken one and a limit out of range', async () => {
    const product = await t.product({ mode: 'batch' });
    const other = await t.product({ mode: 'batch' });
    for (const code of ['A', 'B']) {
      const batch = await identity(product, code);
      await move(product, batch, '1');
      await move(product, batch, '1', 'sellable', STORE_A_Y);
    }
    const { nextCursor } = await page(OWNER, product, STORE_A_X, '?limit=1');
    expect(nextCursor).not.toBeNull();

    await t.read(OWNER, path(other, STORE_A_X, `?cursor=${nextCursor}`)).expect(400);
    await t.read(OWNER, path(product, STORE_A_Y, `?cursor=${nextCursor}`)).expect(400);
    await t.read(OWNER, path(product, STORE_A_X, '?cursor=nonsense')).expect(400);
    await t.read(OWNER, path(product, STORE_A_X, '?limit=0')).expect(400);
    await t.read(OWNER, path(product, STORE_A_X, '?limit=201')).expect(400);
  });
});

describe('a write-off that names a listed batch', () => {
  beforeEach(async () => {
    await t.reset();
  });

  const line = (product: string, batch: string) => t.line(product, { trackingIdentityId: batch });

  it('is accepted from the manager who read it', async () => {
    const product = await t.product({ mode: 'batch' });
    await t.batch(product, 'BROKEN');
    const [listed] = (await page(MANAGER, product)).items;

    const res = await t.create(MANAGER, [line(product, listed!.trackingIdentityId)]).expect(201);

    expect(res.body.state).toBe('pending');
  });

  // RTV-71 keeps this on purpose (records lag shelves); RTV-77 shows the approver the batch's stock.
  it('is still accepted for a batch with no recorded stock in the store', async () => {
    const product = await t.product({ mode: 'batch' });
    const elsewhere = await identity(product, 'ELSEWHERE');
    await move(product, elsewhere, '9', 'sellable', STORE_A_Y);
    expect((await page(MANAGER, product)).items).toEqual([]);

    await t.create(MANAGER, [line(product, elsewhere)]).expect(201);
  });

  it('cannot be approved once the batch is put on hold', async () => {
    const product = await t.product({ mode: 'batch' });
    const batch = await t.batch(product, 'LATER-HELD');
    const created = await t.create(MANAGER, [line(product, batch)]).expect(201);
    await t
      .send('post', OWNER, '/api/inventory/v1/tracking-holds', {
        trackingIdentityId: batch,
        reasonCode: SAFETY_REASON_CODE_INPUTS[0],
      })
      .expect(201);

    const res = await t.approve(OWNER, created.body.id).expect(409);

    // The hold moves the batch to `quality_hold`, so the request no longer describes the stock it was made for.
    expect(res.body.error.code).toBe('adjustment_superseded');
  });
});
