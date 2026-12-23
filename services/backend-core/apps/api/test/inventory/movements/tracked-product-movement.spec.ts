/**
 * tracked-product-movement.spec.ts — RTV-35.
 *
 * A manual movement of a batch-tracked product names the batch it moves, so the
 * ledger can say which batch was written off. Before RTV-35 the route had no
 * batch field and recorded such a movement with no batch at all. A product
 * tracked by serial number is refused, and the immediate stock count refuses
 * every tracked product, as Count Sessions already do. Held stock
 * of a batch leaves only through the hold's status, where RTV-29 applies.
 *
 * Layer: service + DB against the RLS-active `env.app` pool. Docker-gated.
 */
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';

import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from '../../_helpers/postgres-container';
import {
  seedCatalogIsolationFixture,
  PRODUCT_A_ACTIVE,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  TENANT_B,
} from '../../catalog/__support__/isolation-harness';
import { lockProductProfiles } from '../../../src/catalog';
import { InventoryService } from '../../../src/inventory/inventory.service';
import type { CreateStockMovementInput } from '../../../src/inventory/inventory.types';
import { switchWriteOffCheckOff } from '../__support__/write-off-limit';

const ACTOR = '35353535-0000-4000-8000-000000000001';
const BATCH_PRODUCT = '35353535-0000-4000-8000-000000000011';
const OTHER_BATCH_PRODUCT = '35353535-0000-4000-8000-000000000012';
const SERIAL_PRODUCT = '35353535-0000-4000-8000-000000000013';
const BATCH_PRODUCT_B = '35353535-0000-4000-8000-000000000014';
const BATCH = '35353535-0000-4000-8000-000000000021';
const OTHER_PRODUCT_BATCH = '35353535-0000-4000-8000-000000000022';
const SERIAL = '35353535-0000-4000-8000-000000000023';
const TENANT_B_BATCH = '35353535-0000-4000-8000-000000000024';
/** Letters in the ids, so an upper-case spelling differs from the stored one. */
const LETTERS_PRODUCT = '35353535-0000-4000-8000-0000000000ab';
const SWITCHING_PRODUCT = '35353535-0000-4000-8000-0000000000ac';
const RACED_BATCH = '35353535-0000-4000-8000-000000000026';
const UNKNOWN_BATCH = '35353535-0000-4000-8000-0000000000ff';

let env: PgTestEnv | null = null;
let dockerSkipped = false;
let service: InventoryService;

async function placeHold(db: Pick<PoolClient, 'query'>, batch: string): Promise<void> {
  await db.query(
    `INSERT INTO tracking_holds
       (id, tenant_id, tracking_identity_id, tenant_product_ref, kind, reason_code, command_fingerprint, placed_by)
     VALUES (gen_random_uuid(), $1, $2::uuid, $3, 'quality_hold', 'quality_hold', encode(sha256($2::uuid::text::bytea), 'hex'), $4)`,
    [TENANT_A, batch, BATCH_PRODUCT, ACTOR],
  );
}

async function placeRecallHold(batch: string): Promise<void> {
  const recall = randomUUID();
  await env!.admin.query(
    `INSERT INTO inventory_recalls
       (id, tenant_id, tenant_product_ref, reason_code, reference, effective_at, command_fingerprint, created_by)
     VALUES ($1::uuid, $2, $3, 'authority_notice', 'RTV-35', now(), encode(sha256($1::uuid::text::bytea), 'hex'), $4)`,
    [recall, TENANT_A, BATCH_PRODUCT, ACTOR],
  );
  await env!.admin.query(
    `INSERT INTO tracking_holds
       (id, tenant_id, tracking_identity_id, tenant_product_ref, kind, reason_code, recall_id, placed_by)
     VALUES (gen_random_uuid(), $1, $2, $3, 'recall_hold', 'recall', $4, $5)`,
    [TENANT_A, batch, BATCH_PRODUCT, recall, ACTOR],
  );
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env['MIGRATION_TEST_ALLOW_SKIP'] === '1') {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[tracked-product-movement] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await applyAllUpAndCreateAppRole(env);
  await seedCatalogIsolationFixture(env);
  await switchWriteOffCheckOff(env.admin, TENANT_A);
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv35@fixture.invalid')`, [ACTOR]);
  await env.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by, tracking_mode) VALUES
       ($1, $5, 'Batch product',       'standard', $7, $7, 'batch'),
       ($2, $5, 'Other batch product', 'standard', $7, $7, 'batch'),
       ($3, $5, 'Serial product',      'standard', $7, $7, 'serial'),
       ($4, $6, 'Batch product B',     'standard', $7, $7, 'batch')`,
    [BATCH_PRODUCT, OTHER_BATCH_PRODUCT, SERIAL_PRODUCT, BATCH_PRODUCT_B, TENANT_A, TENANT_B, ACTOR],
  );
  await env.admin.query(
    `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code) VALUES
       ($1, $9,  $5, 'batch',  'LOT-1'),
       ($2, $9,  $6, 'batch',  'LOT-2'),
       ($3, $9,  $7, 'serial', 'SN-1'),
       ($4, $10, $8, 'batch',  'LOT-B')`,
    [
      BATCH, OTHER_PRODUCT_BATCH, SERIAL, TENANT_B_BATCH,
      BATCH_PRODUCT, OTHER_BATCH_PRODUCT, SERIAL_PRODUCT, BATCH_PRODUCT_B,
      TENANT_A, TENANT_B,
    ],
  );
  await env.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES
       ($1, $3, 'Letters', 'standard', $4, $4), ($2, $3, 'Switching', 'standard', $4, $4)`,
    [LETTERS_PRODUCT, SWITCHING_PRODUCT, TENANT_A, ACTOR],
  );
  await env.admin.query(
    `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code) VALUES
       ($1, $2, $3, 'batch', 'LOT-RACED')`,
    [RACED_BATCH, TENANT_A, BATCH_PRODUCT],
  );
  service = new InventoryService(env.app as unknown as Pool);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

/** Tenant A's ledger, count, audit and outbox row counts, read past RLS. */
async function writtenRows(): Promise<unknown> {
  const r = await env!.admin.query(
    `SELECT (SELECT COUNT(*)::int FROM stock_movements WHERE tenant_id = $1) AS movements,
            (SELECT COUNT(*)::int FROM stock_counts    WHERE tenant_id = $1) AS counts,
            (SELECT COUNT(*)::int FROM audit_events    WHERE tenant_id = $1) AS audits,
            (SELECT COUNT(*)::int FROM outbox_events   WHERE tenant_id = $1) AS outbox`,
    [TENANT_A],
  );
  return r.rows[0];
}

function movement(overrides: Partial<CreateStockMovementInput>): CreateStockMovementInput {
  return {
    tenantId: TENANT_A,
    storeId: STORE_A_X,
    userId: ACTOR,
    movementType: 'outbound',
    quantity: '-1.0000',
    stockingUnit: 'ea',
    tenantProductRef: BATCH_PRODUCT,
    reason: 'write-off:damaged',
    ...overrides,
  };
}

async function expectRefused(
  attempt: () => Promise<unknown>,
  type: typeof BadRequestException | typeof ConflictException,
  code: string,
): Promise<void> {
  const before = await writtenRows();
  const promise = attempt();
  await expect(promise).rejects.toBeInstanceOf(type);
  await expect(promise).rejects.toMatchObject({ response: { code } });
  expect(await writtenRows()).toEqual(before);
}

/** Until another connection waits for a lock that `tx` holds. */
async function waitUntilBlocked(tx: PoolClient): Promise<void> {
  const { processID } = tx as unknown as { processID: number };
  for (let i = 0; i < 200; i++) {
    const waiting = await env!.admin.query(`SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`, [processID]);
    if (waiting.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the attempt never waited for the lock');
}

/**
 * Start `attempt` while another transaction holds uncommitted `work`, check that
 * it waits, commit, and expect the refusal that the committed work calls for.
 */
async function whileUncommitted(
  work: (tx: PoolClient) => Promise<void>,
  attempt: () => Promise<unknown>,
  code: string,
): Promise<void> {
  const tx = await env!.admin.connect();
  try {
    await tx.query('BEGIN');
    await work(tx);
    const outcome = attempt().then(
      () => 'recorded',
      (err: unknown) => (err as { response?: { code?: string } }).response?.code,
    );
    await waitUntilBlocked(tx);
    await tx.query('COMMIT');
    expect(await outcome).toBe(code);
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
  }
}

const MANUAL = [
  ['inbound', '2.0000'],
  ['outbound', '-1.0000'],
  ['adjustment', '-1.0000'],
  ['adjustment', '1.0000'],
] as const;

describe('createStockMovement — a batch product names its batch (RTV-35)', () => {
  it.each(MANUAL)('records a %s of %s on the named batch', async (movementType, quantity) => {
    if (dockerSkipped) return;
    const m = await service.createStockMovement(movement({ movementType, quantity, trackingIdentityId: BATCH }));
    expect(m).toMatchObject({ movementType, quantity, trackingIdentityId: BATCH });
    const row = await env!.admin.query(`SELECT tracking_identity_id FROM stock_movements WHERE id = $1`, [m.id]);
    expect(row.rows[0]).toEqual({ tracking_identity_id: BATCH });
  });

  it.each(MANUAL)('refuses a %s of %s with no batch and writes nothing', async (movementType, quantity) => {
    if (dockerSkipped) return;
    await expectRefused(
      () => service.createStockMovement(movement({ movementType, quantity })),
      ConflictException,
      'tracking_identity_required',
    );
  });

  it.each([
    ['another product', OTHER_PRODUCT_BATCH],
    ['another tenant', TENANT_B_BATCH],
    ['nothing that exists', UNKNOWN_BATCH],
  ])('refuses a batch of %s with the same 400', async (_name, trackingIdentityId) => {
    if (dockerSkipped) return;
    await expectRefused(
      () => service.createStockMovement(movement({ trackingIdentityId })),
      BadRequestException,
      'validation_error',
    );
  });

  it.each([
    ['an untracked product', PRODUCT_A_ACTIVE],
    ['a movement with no product', null],
  ])('refuses a batch on %s', async (_name, tenantProductRef) => {
    if (dockerSkipped) return;
    await expectRefused(
      () => service.createStockMovement(movement({ tenantProductRef, trackingIdentityId: BATCH })),
      BadRequestException,
      'validation_error',
    );
  });

  it.each([
    ['without a serial number', null],
    ['with its serial number', SERIAL],
  ])('refuses a serial product %s', async (_name, trackingIdentityId) => {
    if (dockerSkipped) return;
    await expectRefused(
      () => service.createStockMovement(movement({ tenantProductRef: SERIAL_PRODUCT, trackingIdentityId })),
      ConflictException,
      'serial_movement_not_supported',
    );
  });

  it.each([
    ['an untracked product', PRODUCT_A_ACTIVE],
    ['a movement with no product', null],
  ])('still records %s without a batch', async (_name, tenantProductRef) => {
    if (dockerSkipped) return;
    const m = await service.createStockMovement(movement({ tenantProductRef }));
    expect(m).toMatchObject({ tenantProductRef, trackingIdentityId: null });
  });
});

describe('createStockMovement — a batch on hold or recalled (RTV-35)', () => {
  type Status = NonNullable<CreateStockMovementInput['inventoryStatus']>;
  type Hold = 'none' | 'quality active' | 'quality released' | 'recall active' | 'recall released';

  /** A new batch with `stock` in `status`, then a hold as described. */
  async function batchWith(hold: Hold, status: Status, stock: string): Promise<string> {
    const batch = randomUUID();
    await env!.admin.query(
      `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code) VALUES ($1, $2, $3, 'batch', $4)`,
      [batch, TENANT_A, BATCH_PRODUCT, batch],
    );
    if (stock !== '0') {
      await service.createStockMovement(
        movement({ movementType: 'adjustment', quantity: stock, inventoryStatus: status, trackingIdentityId: batch }),
      );
    }
    const [kind, state] = hold.split(' ');
    if (kind === 'quality') await placeHold(env!.admin, batch);
    if (kind === 'recall') await placeRecallHold(batch);
    if (state === 'released') {
      await env!.admin.query(
        `UPDATE tracking_holds SET released_by = $2, released_at = now() WHERE tracking_identity_id = $1`,
        [batch, ACTOR],
      );
    }
    return batch;
  }

  const adjust = (trackingIdentityId: string, inventoryStatus: Status, quantity: string) =>
    service.createStockMovement(movement({ movementType: 'adjustment', quantity, inventoryStatus, trackingIdentityId }));

  // hold, status, what the batch has there, movement
  it.each<[Hold, Status, string, string]>([
    ['quality active', 'sellable', '0', '-1.0000'],
    ['quality active', 'sellable', '0', '1.0000'],
    ['quality active', 'return_inspection', '0', '-1.0000'],
    ['quality active', 'damaged', '0', '-1.0000'],
    ['quality active', 'expired', '0', '-1.0000'],
    ['quality active', 'damaged', '2.0000', '-3.0000'],
    ['quality active', 'sellable', '-2.0000', '3.0000'],
    ['quality active', 'sellable', '-2.0000', '-1.0000'],
    ['recall active', 'damaged', '0', '-1.0000'],
    ['recall active', 'sellable', '0', '1.0000'],
    ['recall released', 'sellable', '0', '-1.0000'],
    ['recall released', 'damaged', '1.0000', '-2.0000'],
  ])('%s: refuses, in %s with %s, a movement of %s', async (hold, status, stock, quantity) => {
    if (dockerSkipped) return;
    const batch = await batchWith(hold, status, stock);
    await expectRefused(() => adjust(batch, status, quantity), ConflictException, 'tracking_identity_held');
  });

  it.each<[Hold, Status, string, string]>([
    ['quality active', 'damaged', '2.0000', '-2.0000'],
    ['quality active', 'return_inspection', '1.0000', '-1.0000'],
    ['quality active', 'sellable', '-2.0000', '2.0000'],
    ['recall active', 'damaged', '2.0000', '-1.0000'],
    ['recall released', 'sellable', '0', '1.0000'],
    ['recall released', 'sellable', '3.0000', '-3.0000'],
    ['quality released', 'sellable', '0', '-1.0000'],
    ['quality released', 'sellable', '0', '1.0000'],
    ['none', 'damaged', '0', '-1.0000'],
  ])('%s: records, in %s with %s, a movement of %s', async (hold, status, stock, quantity) => {
    if (dockerSkipped) return;
    const batch = await batchWith(hold, status, stock);
    expect(await adjust(batch, status, quantity)).toMatchObject({ quantity, trackingIdentityId: batch });
  });

  it('counts only what the batch has at the store and location of the movement', async () => {
    if (dockerSkipped) return;
    const batch = await batchWith('none', 'damaged', '0');
    await service.createStockMovement(
      movement({
        storeId: STORE_A_Y, movementType: 'inbound', quantity: '5.0000', inventoryStatus: 'damaged', trackingIdentityId: batch,
      }),
    );
    await placeHold(env!.admin, batch);
    await expectRefused(() => adjust(batch, 'damaged', '-1.0000'), ConflictException, 'tracking_identity_held');
  });

  it('two write-offs at once cannot both take the last unit', async () => {
    if (dockerSkipped) return;
    const batch = await batchWith('quality active', 'damaged', '1.0000');
    const both = await Promise.allSettled([adjust(batch, 'damaged', '-1.0000'), adjust(batch, 'damaged', '-1.0000')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = both.find((r) => r.status === 'rejected');
    expect(refused?.reason).toBeInstanceOf(ConflictException);
    expect((refused?.reason as ConflictException).getResponse()).toMatchObject({ code: 'tracking_identity_held' });
  });

  it("still applies the RTV-29 role rule in the hold's own status", async () => {
    if (dockerSkipped) return;
    const batch = await batchWith('quality active', 'damaged', '0');
    const held = movement({ inventoryStatus: 'quality_hold', trackingIdentityId: batch });
    await expect(service.createStockMovement(held)).rejects.toMatchObject({
      response: { code: 'sensitive_move_forbidden' },
    });
    // Past the role rule, a platform admin's own say is still not enough for held stock (RTV-28).
    await expect(service.createStockMovement({ ...held, isPlatformAdmin: true })).rejects.toMatchObject({
      response: { code: 'adjustment_approval_required' },
    });
  });

  it('sees a hold that is being placed at the same moment', async () => {
    if (dockerSkipped) return;
    await whileUncommitted(
      async (tx) => {
        await tx.query(`SELECT id FROM tracking_identities WHERE id = $1 FOR UPDATE`, [RACED_BATCH]);
        await placeHold(tx, RACED_BATCH);
      },
      () => service.createStockMovement(movement({ trackingIdentityId: RACED_BATCH })),
      'tracking_identity_held',
    );
  });
});

describe('tracking mode (RTV-35)', () => {
  it('sees a product that is being switched to batch tracking at the same moment', async () => {
    if (dockerSkipped) return;
    await whileUncommitted(
      async (tx) => {
        await lockProductProfiles(tx, TENANT_A, [SWITCHING_PRODUCT], 'exclusive');
        await tx.query(`UPDATE tenant_products SET tracking_mode = 'batch' WHERE id = $1`, [SWITCHING_PRODUCT]);
      },
      () => service.createStockMovement(movement({ tenantProductRef: SWITCHING_PRODUCT })),
      'tracking_identity_required',
    );
  });

  it('accepts a product id in upper case on both routes', async () => {
    if (dockerSkipped) return;
    const tenantProductRef = LETTERS_PRODUCT.toUpperCase();
    const m = await service.createStockMovement(movement({ tenantProductRef }));
    expect(m.tenantProductRef).toBe(LETTERS_PRODUCT);
    const c = await service.recordStockCount({
      tenantId: TENANT_A,
      storeId: STORE_A_X,
      userId: ACTOR,
      tenantProductRef,
      countedQuantity: '1.0000',
      stockingUnit: 'ea',
    });
    expect(c).toMatchObject({ countedQuantity: '1.0000' });
  });
});

describe('recordStockCount — the immediate count refuses tracked products (RTV-35)', () => {
  const count = (tenantProductRef: string) =>
    service.recordStockCount({
      tenantId: TENANT_A,
      storeId: STORE_A_X,
      userId: ACTOR,
      tenantProductRef,
      countedQuantity: '7.0000',
      stockingUnit: 'ea',
    });

  it.each([
    ['batch', BATCH_PRODUCT],
    ['serial', SERIAL_PRODUCT],
  ])('refuses a %s product and writes nothing', async (_name, product) => {
    if (dockerSkipped) return;
    await expectRefused(() => count(product), ConflictException, 'count_tracked_product_refused');
  });

  it('still counts an untracked product', async () => {
    if (dockerSkipped) return;
    const r = await count(PRODUCT_A_ACTIVE);
    expect(r).toMatchObject({ countedQuantity: '7.0000' });
  });
});
