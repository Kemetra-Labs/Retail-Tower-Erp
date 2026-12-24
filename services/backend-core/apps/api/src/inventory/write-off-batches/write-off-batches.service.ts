/**
 * WriteOffBatchesService: Jira RTV-71 (contract `inventory/inventory.yaml`, `listWriteOffBatches`).
 *
 * The batches of one product that one store has a history of, so that whoever may record a write-off there can name the
 * batch. The tenant-wide batch list stays owner / tenant_admin; this read shows nothing of another store.
 *
 * A batch is listed once any movement of the store carries it, with its non-zero balances per location and status,
 * negative ones included: a mis-scanned code can leave the real batch at zero or below. Batches with stock come first.
 */
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { runWithTenantContext } from '@data-pulse-2/db';
import type { Pool } from 'pg';

import { MembershipRepository, callerStoreScope, inStoreScope, type ResolvedContext } from '../../context';
import { PG_POOL } from '../../database';
import { assertReferencesInTenant } from '../inventory-write.helpers';
import { decodeWriteOffBatchCursor, encodeWriteOffBatchCursor } from './write-off-batches.cursor';

/** Contract `WriteOffBatchPosition`. */
interface WriteOffBatchPositionBody {
  readonly stockLocationId: string;
  readonly inventoryStatus: string;
  readonly quantity: string;
}

/** Contract `WriteOffBatch`. */
interface WriteOffBatchBody {
  readonly trackingIdentityId: string;
  readonly code: string;
  readonly expiryDate: string | null;
  readonly positions: readonly WriteOffBatchPositionBody[];
}

/** Contract `WriteOffBatchList`. */
export interface WriteOffBatchListBody {
  readonly items: WriteOffBatchBody[];
  readonly nextCursor: string | null;
}

export interface ListWriteOffBatchesInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  readonly storeId: string;
  readonly productId: string;
  readonly limit: number;
  readonly cursor: string | null;
}

interface BatchRow {
  id: string;
  code: string;
  expiry_date: string | null;
  rank: 0 | 1;
  positions: WriteOffBatchPositionBody[];
}

/**
 * `$1` tenant, `$2` store, `$3` product, `$4..$7` the cursor's sort key (all null on the first page), `$8` the page size.
 * The movements are filtered by tenant, store and product, which is what their index covers.
 */
const BATCHES_SQL = `
  WITH balance AS (
    SELECT m.tracking_identity_id AS id, m.stock_location_id,
           COALESCE(m.inventory_status, 'sellable') AS inventory_status,
           SUM(m.quantity)::numeric(19,4) AS quantity
      FROM stock_movements m
     WHERE m.tenant_id = $1 AND m.store_id = $2 AND m.tenant_product_ref = $3 AND m.tracking_identity_id IS NOT NULL
     GROUP BY 1, 2, 3
  ), held AS (
    SELECT id,
           CASE WHEN bool_or(quantity > 0) THEN 0 ELSE 1 END AS rank,
           COALESCE(
             jsonb_agg(
               jsonb_build_object('stockLocationId', stock_location_id, 'inventoryStatus', inventory_status,
                                  'quantity', quantity::text)
               ORDER BY stock_location_id, inventory_status
             ) FILTER (WHERE quantity <> 0),
             '[]'::jsonb
           ) AS positions
      FROM balance
     GROUP BY id
  )
  SELECT t.id, t.code, t.expiry_date::text AS expiry_date, held.rank, held.positions
    FROM held
    JOIN tracking_identities t ON t.id = held.id
   WHERE t.tenant_id = $1 AND t.tenant_product_ref = $3 AND t.kind = 'batch'
     AND ($4::int IS NULL
          OR (held.rank, COALESCE(t.expiry_date, 'infinity'::date), t.code, t.id) > ($4::int, $5::date, $6, $7::uuid))
   ORDER BY held.rank, COALESCE(t.expiry_date, 'infinity'::date), t.code, t.id
   LIMIT $8`;

@Injectable()
export class WriteOffBatchesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
  ) {}

  list(input: ListWriteOffBatchesInput): Promise<WriteOffBatchListBody> {
    const { tenantId, storeId, productId, limit } = input;
    const list = { tenantId, storeId, productId };
    const after =
      input.cursor === null
        ? null
        : decodeWriteOffBatchCursor(input.cursor, list, () => new BadRequestException('Invalid cursor'));
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      // The same store rule as recording a write-off; a store outside it answers as one that does not exist.
      const scope = await callerStoreScope(client, this.memberships, input);
      if (!inStoreScope(scope, storeId)) throw new NotFoundException('Not Found');
      await assertReferencesInTenant(client, { storeIds: [storeId], tenantProductRef: productId });

      const found = await client.query<BatchRow>(BATCHES_SQL, [
        tenantId,
        storeId,
        productId,
        after?.rank ?? null,
        after?.expiry ?? null,
        after?.code ?? null,
        after?.id ?? null,
        limit + 1,
      ]);
      const rows = found.rows.slice(0, limit);
      const last = found.rows.length > limit ? rows[rows.length - 1] : undefined;
      return {
        items: rows.map((row) => ({
          trackingIdentityId: row.id,
          code: row.code,
          expiryDate: row.expiry_date,
          positions: row.positions,
        })),
        nextCursor: last
          ? encodeWriteOffBatchCursor(list, {
              rank: last.rank,
              expiry: last.expiry_date ?? 'infinity',
              code: last.code,
              id: last.id,
            })
          : null,
      };
    });
  }
}
