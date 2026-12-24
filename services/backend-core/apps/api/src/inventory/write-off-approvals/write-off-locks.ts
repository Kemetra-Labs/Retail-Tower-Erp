/**
 * The locks of a write-off and of the other approval requests: Jira RTV-28, RTV-46.
 *
 * Everybody takes them in ONE order, and only those that apply:
 *
 *   1. purchase posting (a supplier return; `purchasing` takes it before anything else);
 *   2. the tenant setting, the store row, the person at the store;
 *   3. the request row;
 *   4. the document: the goods receipt and then the invoice that bills it, or the Transfer and then its lines;
 *   5. the product profiles, the batches in ascending id;
 *   6. the stock positions in ascending product id.
 *
 * A new request has no row of its own to lock in step 3, only the expired one that it replaces; its row is inserted at the
 * end. Closing a Transfer short moves no stock, so it stops after step 4, and a deleted store does not stop it.
 *
 * Code that holds a stock position lock never goes back for an earlier one. All are transaction-scoped, and the checks
 * that depend on them run afterwards in new statements.
 */
import type { PoolClient } from 'pg';

import { assertReferencesInTenant } from '../inventory-write.helpers';

/** The settings advisory lock the other writers of `tenant_inventory_settings` take: shared to use it, exclusive to change it. */
export async function lockTenantSetting(client: PoolClient, tenantId: string, mode: 'shared' | 'exclusive'): Promise<void> {
  const fn = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await client.query(`SELECT ${fn}(hashtextextended('tenant_inventory_settings:' || $1::text, 0))`, [tenantId.toLowerCase()]);
}

/** 404 unless the store is live, and it stays live until the end of the transaction. */
export async function lockLiveStore(client: PoolClient, storeId: string): Promise<void> {
  await assertReferencesInTenant(client, { storeIds: [storeId], keepLive: true });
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

/** The stock of these products at the store, for write-offs, lowering counts, Count Session approvals and position moves. */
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
