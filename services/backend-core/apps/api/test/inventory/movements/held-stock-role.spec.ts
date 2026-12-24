/**
 * held-stock-role.spec.ts — RTV-29.
 *
 * Stock in `quality_hold` or `recall_hold` may leave through a manual movement
 * (`outbound` or a negative `adjustment`) only for an owner or tenant_admin, the
 * same role rule a status move out of a hold already follows (RT-435 D2).
 * Before RTV-29 a store_manager could write held stock off on the manual
 * movement route, past the hold release and recall disposition workflows.
 *
 * Layer: service + DB against the RLS-active `env.app` pool. Docker-gated.
 */
import 'reflect-metadata';

import { ForbiddenException } from '@nestjs/common';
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
} from '../../catalog/__support__/isolation-harness';
import { InventoryService } from '../../../src/inventory/inventory.service';
import type { CreateStockMovementInput } from '../../../src/inventory/inventory.types';
import { switchWriteOffCheckOff } from '../__support__/write-off-limit';

const OWNER = '29292929-0000-4000-8000-000000000001';
const ADMIN = '29292929-0000-4000-8000-000000000002';
const MANAGER = '29292929-0000-4000-8000-000000000003';
/** A user with no membership in the tenant. */
const OUTSIDER = '29292929-0000-4000-8000-000000000004';

let env: PgTestEnv | null = null;
let dockerSkipped = false;
let service: InventoryService;

async function seedMember(admin: Pool, userId: string, roleCode: string): Promise<void> {
  await admin.query(
    `INSERT INTO roles (id, tenant_id, code, name) VALUES (gen_random_uuid(), $1, $2, $2) ON CONFLICT DO NOTHING`,
    [TENANT_A, roleCode],
  );
  await admin.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
     SELECT gen_random_uuid(), $1, $2, r.id, 'all' FROM roles r WHERE r.tenant_id = $1 AND r.code = $3`,
    [TENANT_A, userId, roleCode],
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
      console.warn(`\n[held-stock-role] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await applyAllUpAndCreateAppRole(env);
  await seedCatalogIsolationFixture(env);
  await switchWriteOffCheckOff(env.admin, TENANT_A);
  await env.admin.query(
    `INSERT INTO users (id, email)
     SELECT id::uuid, 'rtv29-' || right(id, 4) || '@fixture.invalid' FROM unnest($1::text[]) AS id`,
    [[OWNER, ADMIN, MANAGER, OUTSIDER]],
  );
  await seedMember(env.admin, OWNER, 'owner');
  await seedMember(env.admin, ADMIN, 'tenant_admin');
  await seedMember(env.admin, MANAGER, 'store_manager');
  service = new InventoryService(env.app as unknown as Pool);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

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

type Overrides = Partial<CreateStockMovementInput> & Pick<CreateStockMovementInput, 'userId'>;

function movement(overrides: Overrides): CreateStockMovementInput {
  return {
    tenantId: TENANT_A,
    storeId: STORE_A_X,
    movementType: 'outbound',
    quantity: '-1.0000',
    stockingUnit: 'ea',
    tenantProductRef: PRODUCT_A_ACTIVE,
    reason: 'write-off:damaged',
    ...overrides,
  };
}

const HELD = ['quality_hold', 'recall_hold'] as const;
const LEAVING = ['outbound', 'adjustment'] as const;
const HELD_LEAVING = HELD.flatMap((status) => LEAVING.map((type) => [type, status] as const));

describe('createStockMovement — stock on hold leaves only for owner / tenant_admin (RTV-29)', () => {
  describe.each(HELD_LEAVING)('a negative %s from %s', (movementType, inventoryStatus) => {
    it.each([
      ['a store_manager', MANAGER],
      ['a user with no role in the tenant', OUTSIDER],
    ])('is a 403 for %s and writes nothing', async (_name, userId) => {
      if (dockerSkipped) return;
      const before = await writtenRows();
      const attempt = service.createStockMovement(movement({ userId, movementType, inventoryStatus }));
      await expect(attempt).rejects.toBeInstanceOf(ForbiddenException);
      await expect(attempt).rejects.toMatchObject({ response: { code: 'sensitive_move_forbidden' } });
      expect(await writtenRows()).toEqual(before);
    });

    it.each([
      ['an owner', OWNER],
      ['a tenant_admin', ADMIN],
    ])('is recorded for %s', async (_name, userId) => {
      if (dockerSkipped) return;
      const m = await service.createStockMovement(movement({ userId, movementType, inventoryStatus }));
      expect(m).toMatchObject({ movementType, inventoryStatus, quantity: '-1.0000', createdBy: userId });
    });

    it('waits for a second person when a platform admin without a membership records it (RTV-28)', async () => {
      if (dockerSkipped) return;
      await expect(
        service.createStockMovement(movement({ userId: OUTSIDER, isPlatformAdmin: true, movementType, inventoryStatus })),
      ).rejects.toMatchObject({ response: { code: 'adjustment_approval_required', details: { cause: 'held_stock' } } });
    });
  });

  it.each(['sellable', 'damaged', 'expired', 'return_inspection'] as const)(
    'a store_manager may still take stock out of %s',
    async (inventoryStatus) => {
      if (dockerSkipped) return;
      const m = await service.createStockMovement(movement({ userId: MANAGER, inventoryStatus }));
      expect(m).toMatchObject({ movementType: 'outbound', inventoryStatus });
    },
  );

  it.each(HELD.flatMap((s) => [['inbound', s] as const, ['adjustment', s] as const]))(
    'a store_manager may still add stock: a positive %s into %s',
    async (movementType, inventoryStatus) => {
      if (dockerSkipped) return;
      const m = await service.createStockMovement(
        movement({ userId: MANAGER, movementType, quantity: '1.0000', inventoryStatus }),
      );
      expect(m).toMatchObject({ movementType, inventoryStatus, quantity: '1.0000' });
    },
  );
});
