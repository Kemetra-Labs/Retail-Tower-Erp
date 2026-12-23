/**
 * The locks of a write-off: Jira RTV-28.
 *
 * Every write-off takes them in ONE order, and only those that apply: the tenant setting, the store row, the person at the
 * store, the request row, the product profiles, the batches in ascending id, then the stock positions in ascending product id.
 * Code that holds a stock position lock never goes back for an earlier one. All are transaction-scoped, and the checks
 * that depend on them run afterwards in new statements.
 */
import { NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';

/** The settings advisory lock the other writers of `tenant_inventory_settings` take: shared to use it, exclusive to change it. */
export async function lockTenantSetting(client: PoolClient, tenantId: string, mode: 'shared' | 'exclusive'): Promise<void> {
  const fn = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await client.query(`SELECT ${fn}(hashtextextended('tenant_inventory_settings:' || $1::text, 0))`, [tenantId.toLowerCase()]);
}

/** 404 unless the store is live, and it stays live until the end of the transaction. */
export async function lockLiveStore(client: PoolClient, storeId: string): Promise<void> {
  const r = await client.query(`SELECT 1 FROM stores WHERE id = $1 AND deleted_at IS NULL FOR SHARE`, [storeId]);
  if (r.rows.length === 0) throw new NotFoundException('Not Found');
}

/** One person's write-offs at one store run one at a time, so two of them cannot both fit under the same 24-hour total. */
export async function lockRecorder(
  client: PoolClient,
  who: { readonly tenantId: string; readonly storeId: string; readonly userId: string },
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('write_off_recorder:' || $1::uuid || ':' || $2::uuid || ':' || $3::uuid, 0))`, [
    who.tenantId,
    who.storeId,
    who.userId,
  ]);
}

/** The stock of these products at the store, for write-offs, lowering counts and position moves. */
export async function lockStock(
  client: PoolClient,
  storeId: string,
  tenantProductRefs: ReadonlyArray<string | null>,
): Promise<void> {
  const products = [...new Set(tenantProductRefs.flatMap((p) => (p === null ? [] : [p.toLowerCase()])))].sort();
  if (products.length === 0) return;
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('stock_position:' || $1::uuid || ':' || p, 0))
       FROM unnest($2::uuid[]) WITH ORDINALITY AS u(p, n) ORDER BY n`,
    [storeId, products],
  );
}
