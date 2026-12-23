/**
 * tracked-product-movement.spec.ts — RTV-35.
 *
 * A manual movement of a batch-tracked product names the batch it moves, so the
 * ledger can say which batch was written off. Before RTV-35 the route had no
 * batch field and recorded such a movement with no batch at all. A product
 * tracked by serial number is refused, and the immediate stock count refuses
 * every tracked product, as Count Sessions already do.
 *
 * Layer: service + DB against the RLS-active `env.app` pool. Docker-gated.
 */
import 'reflect-metadata';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Pool } from 'pg';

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
  TENANT_A,
  TENANT_B,
} from '../../catalog/__support__/isolation-harness';
import { InventoryService } from '../../../src/inventory/inventory.service';
import type { CreateStockMovementInput } from '../../../src/inventory/inventory.types';

const ACTOR = '35353535-0000-4000-8000-000000000001';
const BATCH_PRODUCT = '35353535-0000-4000-8000-000000000011';
const OTHER_BATCH_PRODUCT = '35353535-0000-4000-8000-000000000012';
const SERIAL_PRODUCT = '35353535-0000-4000-8000-000000000013';
const BATCH_PRODUCT_B = '35353535-0000-4000-8000-000000000014';
const BATCH = '35353535-0000-4000-8000-000000000021';
const OTHER_PRODUCT_BATCH = '35353535-0000-4000-8000-000000000022';
const SERIAL = '35353535-0000-4000-8000-000000000023';
const TENANT_B_BATCH = '35353535-0000-4000-8000-000000000024';
const UNKNOWN_BATCH = '35353535-0000-4000-8000-0000000000ff';

let env: PgTestEnv | null = null;
let dockerSkipped = false;
let service: InventoryService;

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
