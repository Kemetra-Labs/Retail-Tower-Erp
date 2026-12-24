/**
 * The HTTP harness of the RTV-28 specs: the real `InventoryModule` (controllers, guards, services, pricing port) on real
 * Postgres with every migration and the NOBYPASSRLS `app_test` role, and the real idempotency interceptor over a fake
 * Redis. Only cookie authentication is faked (the `x-test-session` header names the session).
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import { randomUUID } from 'node:crypto';

import { Module, type INestApplication, type Provider } from '@nestjs/common';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { IdempotencyKeyStore } from '@data-pulse-2/shared';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';

import { TransferErpPortModule } from '../../../src/erp-sync/erpnext-posting/transfer-erp-port.module';
import { IDEMPOTENCY_KEY_STORE, IdempotencyInterceptor } from '../../../src/idempotency/idempotency.interceptor';
import { INFLIGHT_REDIS, InProgressMarker } from '../../../src/idempotency/in-progress-marker';
import { InventoryModule } from '../../../src/inventory/inventory.module';
import { SupplierReturnRequestsModule } from '../../../src/purchasing/supplier-return-requests.module';
import { InventoryOpenQuarantineModule } from '../../../src/sales/inventory-open-quarantine.module';
import { InventoryStoreDirectoryModule } from '../../../src/stores/inventory-store-directory.module';
import { seedConsoleMember } from '../../_helpers/console-members';
import { seedPlatformAdminSession } from '../../_helpers/platform-admin-session';
import { allContracts, contractDocument } from '../../_helpers/openapi-contract';
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from '../../_helpers/postgres-container';
import { bootScopedApp } from '../../catalog/erpnext-reconciliation/__support__/read-store-scope';
import { seedCatalogIsolationFixture, STORE_A_X, STORE_A_Y, TENANT_A, TENANT_B } from '../../catalog/__support__/isolation-harness';

export { STORE_A_X, STORE_A_Y, TENANT_A };

@Module({ imports: [InventoryModule, TransferErpPortModule, InventoryStoreDirectoryModule, InventoryOpenQuarantineModule, SupplierReturnRequestsModule] })
class WriteOffHttpModule {}

class FakeRedis {
  private readonly values = new Map<string, string>();
  async get(k: string): Promise<string | null> {
    return this.values.get(k) ?? null;
  }
  async set(k: string, v: string): Promise<unknown> {
    this.values.set(k, v);
    return 'OK';
  }
}

export interface Person {
  readonly userId: string;
  readonly session: string;
}

const person = (n: number): Person => ({
  userId: `28280000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`,
  session: `28280000-0000-4000-8000-0000000001${n.toString(16).padStart(2, '0')}`,
});

/** Everybody works in tenant A, except the owner of tenant B. */
export const OWNER = person(1);
export const OWNER_2 = person(2);
export const ADMIN = person(3);
export const MANAGER = person(4);
export const MANAGER_2 = person(5);
/** A store manager of store Y only. */
export const MANAGER_Y = person(6);
export const STAFF = person(7);
/** Retail Tower staff with no membership in the tenant. */
export const PLATFORM = person(8);
export const OWNER_B = person(9);

export interface LineBody {
  kind?: 'event' | 'counted_shortage';
  tenantProductRef: string | null;
  quantity: string;
  stockingUnit: string;
  reason: string;
  occurredAt: string;
  inventoryStatus?: string;
  stockLocationId?: string;
  trackingIdentityId?: string;
}

export interface Harness {
  readonly env: PgTestEnv;
  readonly app: INestApplication;
}

export async function startHarness(): Promise<Harness> {
  const env = await startPgEnv();
  await applyAllUpAndCreateAppRole(env);
  await seedCatalogIsolationFixture(env);
  const members: ReadonlyArray<readonly [Person, string, 'all' | readonly string[], string]> = [
    [OWNER, 'owner', 'all', TENANT_A],
    [OWNER_2, 'owner', 'all', TENANT_A],
    [ADMIN, 'tenant_admin', 'all', TENANT_A],
    [MANAGER, 'store_manager', [STORE_A_X], TENANT_A],
    [MANAGER_2, 'store_manager', [STORE_A_X], TENANT_A],
    [MANAGER_Y, 'store_manager', [STORE_A_Y], TENANT_A],
    [STAFF, 'store_staff', [STORE_A_X], TENANT_A],
    [OWNER_B, 'owner', 'all', TENANT_B],
  ];
  for (const [who, roleCode, stores, tenantId] of members) {
    await seedConsoleMember(env.admin, {
      tenantId,
      userId: who.userId,
      email: `rtv28-${who.userId}@example.test`,
      membershipId: randomUUID(),
      roleId: randomUUID(),
      roleCode,
      stores,
      sessions: { [who.session]: null },
    });
  }
  await seedPlatformAdminSession(env.admin, {
    userId: PLATFORM.userId,
    sessionId: PLATFORM.session,
    email: 'rtv28-platform@example.test',
    tenantId: TENANT_A,
  });
  const redis = new FakeRedis();
  const marker = { trySet: async () => true, del: async () => undefined } as unknown as InProgressMarker;
  const store = new IdempotencyKeyStore({
    redis,
    pgWriter: { async insert(): Promise<void> {} },
    pgReader: { async find(): Promise<null> { return null; } },
    defaultTtlMs: 72 * 60 * 60 * 1000,
  });
  const providers: Provider[] = [
    { provide: IDEMPOTENCY_KEY_STORE, useValue: store },
    { provide: INFLIGHT_REDIS, useValue: redis },
    { provide: InProgressMarker, useValue: marker },
    { provide: APP_INTERCEPTOR, useValue: new IdempotencyInterceptor(new Reflector(), store, marker) },
  ];
  const app = await bootScopedApp(env, WriteOffHttpModule, undefined, { authLookupPool: env.admin, providers });
  return { env, app };
}

export async function stopHarness(harness: Harness | null): Promise<void> {
  if (!harness) return;
  await harness.app.close();
  await stopPgEnv(harness.env);
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);

/** Every answer of the new operations is checked against the contract, so a spec that passes also proves the shape. */
export function conforms(success: string, conflict = 'WriteOffRequestConflictError', contract = 'inventory'): (res: request.Response) => void {
  return (res) => {
    if (!ajv.getSchema(contract)) ajv.addSchema(contractDocument(allContracts(), contract) as object, contract);
    const name = res.status < 300 ? success : res.status === 409 ? conflict : 'Error';
    const validate = ajv.getSchema(`${contract}#/components/schemas/${name}`);
    if (!validate) throw new Error(`ajv cannot resolve ${name}`);
    if (!validate(res.body)) throw new Error(`${name}: ${JSON.stringify(validate.errors)} in ${JSON.stringify(res.body)}`);
  };
}

/** Requests and fixtures over a running harness. */
export function tools({ env, app }: Harness) {
  const send = (method: 'post' | 'put', who: Person, path: string, body: unknown, key: string = randomUUID()): request.Test =>
    request(app.getHttpServer())
      [method](path)
      .set('Origin', 'http://127.0.0.1')
      .set('Idempotency-Key', key)
      .set('x-test-session', who.session)
      .send(body as object);
  const read = (who: Person, path: string): request.Test =>
    request(app.getHttpServer()).get(path).set('x-test-session', who.session);

  const requestsOf = (storeId: string): string => `/api/inventory/v1/stores/${storeId}/write-off-requests`;
  const LIMIT = '/api/inventory/v1/settings/write-off-limit';

  return {
    db: env.admin,
    send,
    read,
    /** Close every open request, forget the limit and what was recorded before, and switch Count Sessions off. */
    async reset(): Promise<void> {
      await env.admin.query(`DELETE FROM tenant_inventory_settings WHERE tenant_id = $1`, [TENANT_A]);
      await env.admin.query(
        `UPDATE write_off_requests SET state = 'cancelled', decided_by = created_by, decided_at = now()
          WHERE tenant_id = $1 AND state = 'pending'`,
        [TENANT_A],
      );
      for (const table of ['write_off_records', 'write_off_requests']) {
        await withoutGuards(env, `UPDATE ${table} SET created_at = created_at - interval '3 days' WHERE tenant_id = $1`, [TENANT_A]);
      }
    },
    async setRole(who: Person, roleCode: string): Promise<void> {
      await env.admin.query(
        `UPDATE memberships SET role_id = (SELECT id FROM roles WHERE tenant_id = $1 AND code = $3) WHERE tenant_id = $1 AND user_id = $2`,
        [TENANT_A, who.userId, roleCode],
      );
    },
    async setRevoked(who: Person, revoked: boolean): Promise<void> {
      await env.admin.query(
        `UPDATE memberships SET revoked_at = CASE WHEN $3 THEN now() END WHERE tenant_id = $1 AND user_id = $2`,
        [TENANT_A, who.userId, revoked],
      );
    },
    /** Take the role from somebody while their request waits for the rows that `lock` holds; what the request answered. */
    async demotedWhileWaiting(who: Person, lock: (tx: PoolClient) => Promise<unknown>, ask: () => PromiseLike<request.Response>): Promise<request.Response> {
      const tx = await env.admin.connect();
      try {
        await tx.query('BEGIN');
        await lock(tx);
        const answer = ask().then((res) => res);
        await waitForLock(env.admin, tx);
        await this.setRole(who, 'store_staff');
        await tx.query('COMMIT');
        return await answer;
      } finally {
        await tx.query('ROLLBACK');
        tx.release();
        await this.setRole(who, 'store_manager');
      }
    },
    async product(options: { price?: string | null; mode?: 'none' | 'batch' | 'serial'; stock?: string; unit?: string } = {}): Promise<string> {
      const { price = '10.00', mode = 'none', stock = '100', unit = 'ea' } = options;
      const id = randomUUID();
      await env.admin.query(
        `INSERT INTO tenant_products
           (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by, tracking_mode)
         VALUES ($1, $2, $6, 'standard', $3::numeric, CASE WHEN $3::numeric IS NULL THEN NULL ELSE 'EGP' END, $4, $4, $5)`,
        [id, TENANT_A, price, OWNER.userId, mode, `Water ${id}`],
      );
      if (mode === 'none') for (const status of ['sellable', 'expired', 'quality_hold']) await this.stock(id, stock, { status, unit });
      return id;
    },
    async stock(productId: string, quantity: string, o: { status?: string; batch?: string; unit?: string; storeId?: string } = {}): Promise<void> {
      await env.admin.query(
        `INSERT INTO stock_movements
           (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason, occurred_at,
            received_at, created_by, stock_location_id, inventory_status, tracking_identity_id)
         VALUES (gen_random_uuid(), $1, $2, 'inbound', $3::numeric, $4, $5, 'seed', now() - interval '60 days',
                 now() - interval '60 days', $6,
                 (SELECT id FROM stock_locations WHERE store_id = $2::uuid AND kind = 'primary'), $7, $8)`,
        [TENANT_A, o.storeId ?? STORE_A_X, quantity, o.unit ?? 'ea', productId, OWNER.userId, o.status ?? 'sellable', o.batch ?? null],
      );
    },
    async batch(productId: string, code = 'LOT'): Promise<string> {
      const id = randomUUID();
      await env.admin.query(
        `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code) VALUES ($1, $2, $3, 'batch', $4)`,
        [id, TENANT_A, productId, code],
      );
      await this.stock(productId, '100', { batch: id });
      return id;
    },
    async onHand(productId: string, status = 'sellable'): Promise<number> {
      const r = await env.admin.query<{ n: string }>(
        `SELECT COALESCE(sum(quantity), 0)::text AS n FROM stock_movements WHERE tenant_product_ref = $1 AND inventory_status = $2`,
        [productId, status],
      );
      return Number(r.rows[0]!.n);
    },
    /** Move a request's creation back in time. */
    async age(requestId: string, interval: string): Promise<void> {
      await withoutGuards(env, `UPDATE write_off_requests SET created_at = created_at - $2::interval WHERE id = $1`, [requestId, interval]);
    },
    line(tenantProductRef: string | null, overrides: Partial<LineBody> = {}): LineBody {
      return {
        tenantProductRef,
        quantity: '1',
        stockingUnit: 'ea',
        reason: 'broken',
        occurredAt: new Date(Date.now() - 60_000).toISOString(),
        ...overrides,
      };
    },
    create: (who: Person, lines: LineBody[], more: object = {}, storeId = STORE_A_X, key?: string) =>
      send('post', who, requestsOf(storeId), { lines, ...more }, key).expect(conforms('WriteOffRequest')),
    approve: (who: Person, id: string, confirmedOverlapIds: string[] = [], key?: string, storeId = STORE_A_X) =>
      send('post', who, `${requestsOf(storeId)}/${id}/approve`, { confirmedOverlapIds }, key).expect(conforms('WriteOffRequest')),
    reject: (who: Person, id: string, reason = 'not ours', storeId = STORE_A_X) =>
      send('post', who, `${requestsOf(storeId)}/${id}/reject`, { reason }).expect(conforms('WriteOffRequest')),
    cancel: (who: Person, id: string, storeId = STORE_A_X) =>
      send('post', who, `${requestsOf(storeId)}/${id}/cancel`, {}).expect(conforms('WriteOffRequest')),
    get: (who: Person, id: string, storeId = STORE_A_X) => read(who, `${requestsOf(storeId)}/${id}`).expect(conforms('WriteOffRequest')),
    list: (who: Person, query = '') => read(who, `/api/inventory/v1/write-off-requests${query}`).expect(conforms('WriteOffRequestList')),
    getLimit: (who: Person) => read(who, LIMIT).expect(conforms('WriteOffLimitSetting')),
    setLimit: (who: Person, body: object) => send('put', who, LIMIT, body).expect(conforms('WriteOffLimitSetting')),
    /** The older route that writes one movement at once. */
    direct: (who: Person, productId: string | null, overrides: object = {}) =>
      send('post', who, `/api/inventory/v1/stores/${STORE_A_X}/movements`, {
        movementType: 'outbound',
        quantity: '-1.0000',
        stockingUnit: 'ea',
        tenantProductRef: productId,
        reason: 'broken',
        ...overrides,
      }).expect(conforms('StockMovement', 'WriteOffApprovalRequiredError')),
    count: (who: Person, productId: string, countedQuantity: string) =>
      send('post', who, `/api/inventory/v1/stores/${STORE_A_X}/counts`, { tenantProductRef: productId, countedQuantity, stockingUnit: 'ea' }).expect(
        conforms('StockCountResult', 'StockCountConflictError'),
      ),
    move: (who: Person, productId: string, quantity: string, toStatus = 'expired') =>
      send('post', who, `/api/inventory/v1/stores/${STORE_A_X}/status-moves`, {
        tenantProductRef: productId,
        quantity,
        stockingUnit: 'ea',
        fromStatus: 'sellable',
        toStatus,
        reasonCode: 'expiry',
      }),
  };
}

export type Tools = ReturnType<typeof tools>;

/** Until another connection waits for a lock that `tx` holds. */
export async function waitForLock(db: Pool, tx: PoolClient): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = await db.query(`SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`, [
      (tx as unknown as { processID: number }).processID,
    ]);
    if (r.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('nothing waited for the lock');
}

/** Change rows that are append-only in production, to stand for time that has passed. */
async function withoutGuards(env: PgTestEnv, sql: string, values: unknown[]): Promise<void> {
  const client = await env.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL session_replication_role = replica`);
    await client.query(sql, values);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}
