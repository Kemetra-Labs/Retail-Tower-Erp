/**
 * write-off.spec.ts — 009-US2-MANUAL (T041, RED).
 *
 * FR-002 (write-off clause): a write-off (damaged / expired / shrinkage) is
 * recorded as a REASON-CODED `outbound` — NOT a new `movement_type` enum
 * member. The set of movement types stays {inbound, outbound, adjustment,
 * transfer, count_correction}; "write-off" is a semantic of the `reason` on an
 * outbound, so on-hand decreases like any outbound and the reason makes it
 * distinguishable on the movement list.
 *
 * Layer: service + DB against the RLS-active `env.app` pool. Docker-gated.
 * RED until T044.
 */
import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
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
  ACTOR_A,
} from '../../catalog/__support__/isolation-harness';
import { seedInventoryFixture } from '../__support__/seed-inventory';
import { InventoryService } from '../../../src/inventory/inventory.service';
import { switchWriteOffCheckOff } from '../__support__/write-off-limit';

let env: PgTestEnv | null = null;
let dockerSkipped = false;
let service: InventoryService;

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
    await seedCatalogIsolationFixture(env);
    await switchWriteOffCheckOff(env.admin, TENANT_A);
    await seedInventoryFixture(env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env['MIGRATION_TEST_ALLOW_SKIP'] === '1') {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[write-off] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  service = new InventoryService(env.app as unknown as Pool);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

function maybeSkip(): boolean {
  if (dockerSkipped) {
    // eslint-disable-next-line no-console
    console.warn('[write-off] skipping — Docker unavailable');
    return true;
  }
  return false;
}

/** Tenant A's ledger, audit and outbox row counts, read past RLS. */
async function writtenRows(): Promise<unknown> {
  const r = await env!.admin.query(
    `SELECT (SELECT COUNT(*)::int FROM stock_movements WHERE tenant_id = $1) AS movements,
            (SELECT COUNT(*)::int FROM audit_events    WHERE tenant_id = $1) AS audits,
            (SELECT COUNT(*)::int FROM outbox_events   WHERE tenant_id = $1) AS outbox`,
    [TENANT_A],
  );
  return r.rows[0];
}

const principal = { tenantId: TENANT_A, storeId: STORE_A_X, userId: ACTOR_A };

describe('createStockMovement — write-off is a reason-coded outbound (FR-002)', () => {
  it('a damaged-stock write-off records an OUTBOUND distinguished by reason, not a new type', async () => {
    if (maybeSkip()) return;
    const before = await service.getOnHand({
      tenantId: TENANT_A,
      storeId: STORE_A_X,
      productId: PRODUCT_A_ACTIVE,
    });
    const m = await service.createStockMovement({
      ...principal,
      movementType: 'outbound',
      quantity: '-2.0000',
      stockingUnit: 'ea',
      tenantProductRef: PRODUCT_A_ACTIVE,
      reason: 'write-off:damaged',
    });
    // The type stays "outbound"; the reason carries the write-off semantic.
    expect(m.movementType).toBe('outbound');
    expect(m.reason).toBe('write-off:damaged');
    const after = await service.getOnHand({
      tenantId: TENANT_A,
      storeId: STORE_A_X,
      productId: PRODUCT_A_ACTIVE,
    });
    expect(Number(after.quantity) - Number(before.quantity)).toBe(-2);
  });

  it("'write-off' is NOT an accepted movementType (no enum member)", async () => {
    if (maybeSkip()) return;
    await expect(
      service.createStockMovement({
        ...principal,
        // @ts-expect-error — write-off is not a movementType; this must be rejected
        movementType: 'write-off',
        quantity: '-2.0000',
        stockingUnit: 'ea',
        tenantProductRef: PRODUCT_A_ACTIVE,
        reason: 'damaged',
      }),
    ).rejects.toThrow(/movementType must be one of/i);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['only spaces', '   '],
  ])('RTV-23: an outbound whose reason is %s is a 400 and writes nothing', async (_name, reason) => {
    if (maybeSkip()) return;
    const before = await writtenRows();
    const attempt = service.createStockMovement({
      ...principal,
      movementType: 'outbound',
      quantity: '-1.0000',
      stockingUnit: 'ea',
      tenantProductRef: PRODUCT_A_ACTIVE,
      reason,
    });
    await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
    await expect(attempt).rejects.toThrow('outbound requires a reason');
    expect(await writtenRows()).toEqual(before);
  });

  it('the write-off outbound is visible on the movement list with its reason', async () => {
    if (maybeSkip()) return;
    const m = await service.createStockMovement({
      ...principal,
      movementType: 'outbound',
      quantity: '-1.0000',
      stockingUnit: 'ea',
      tenantProductRef: PRODUCT_A_ACTIVE,
      reason: 'write-off:expired',
    });
    const list = await service.listStockMovements({
      tenantId: TENANT_A,
      storeId: STORE_A_X,
      productId: PRODUCT_A_ACTIVE,
    });
    const found = list.items.find((x) => x.id === m.id);
    expect(found?.reason).toBe('write-off:expired');
    expect(found?.movementType).toBe('outbound');
  });
});
