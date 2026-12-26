/**
 * RTV-32: a hand movement that lowers stock becomes one ERPNext Stock Entry "Material Issue" (posting-feed.yaml
 * 1.27.0-draft). Its references are resolved and FROZEN in `write_off_postings` in the movement's own transaction, next to
 * the `pending` posting row and the effect's `not_posted -> pending`.
 *
 * A movement that does not qualify (or whose product or store has no ERPNext mapping) stays `not_posted`: a stock count
 * repairs it (`count-sessions/count-repair.ts`).
 */
import { lockPostingFeedSequence } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { payloadHash } from '../count-sessions/count-emission';
import { markEffectsPending } from '../effect-integration-link';
import type { WriteOffErpPort } from './write-off-erp.port';

const WRITE_OFF_POSTING_KIND = 'stock_write_off';

const writeOffExternalId = (movementId: string): string => `${WRITE_OFF_POSTING_KIND}:${movementId}`;

/** Sends one recorded movement; true when it now waits for ERPNext. */
export type PostWriteOff = (movementId: string) => Promise<boolean>;

/**
 * Null while the tenant does not send write-offs. Otherwise the tenant's posting feed lock is taken, so call this before
 * any row lock (RT-456), and call the result after each movement is written.
 */
export async function openWriteOffPosting(
  erp: WriteOffErpPort | null,
  client: PoolClient,
  tenantId: string,
): Promise<PostWriteOff | null> {
  if (erp === null) return null;
  const from = await erp.postsFrom(client, tenantId);
  if (from === null) return null;
  await lockPostingFeedSequence(client, tenantId);
  return (movementId) => postWriteOff(erp, client, { tenantId, movementId, from });
}

/** A time as the wire carries it: UTC, exact to the microsecond. */
const WIRE_TIME = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

interface Candidate {
  readonly store_id: string;
  readonly tenant_product_ref: string;
  readonly quantity: string;
  readonly stocking_unit: string;
  readonly business_date: string;
}

export interface WriteOffPostingBody {
  readonly movementRef: string;
  readonly storeId: string;
  readonly erpnextItemRef: { readonly doctype: 'Item'; readonly name: string };
  readonly warehouseRef: { readonly doctype: 'Warehouse'; readonly name: string };
  readonly quantity: string;
  readonly unit: string;
  readonly postingDatetime: string;
}

export interface FrozenWriteOff {
  readonly businessDate: string;
  readonly body: WriteOffPostingBody;
}

async function postWriteOff(
  erp: WriteOffErpPort,
  client: PoolClient,
  at: { readonly tenantId: string; readonly movementId: string; readonly from: string },
): Promise<boolean> {
  // A hand movement that lowers stock, of no sale and no batch.
  const found = await client.query<Candidate>(
    `SELECT mv.store_id, mv.tenant_product_ref, (-mv.quantity)::text AS quantity, mv.stocking_unit,
            store_business_date(mv.store_id, mv.occurred_at)::text AS business_date
       FROM stock_movements mv
      WHERE mv.id = $1 AND mv.quantity < 0 AND mv.movement_type IN ('outbound', 'adjustment')
        AND mv.sale_id IS NULL AND mv.tracking_identity_id IS NULL AND mv.tenant_product_ref IS NOT NULL`,
    [at.movementId],
  );
  const movement = found.rows[0];
  // Before the books start the loss is part of the opening balances.
  if (!movement || movement.business_date < at.from) return false;
  const refs = await erp.refs(client, movement.store_id, movement.tenant_product_ref);
  if (refs === null) return false;

  const frozen = await client.query<{ occurred_at: string }>(
    `SELECT ${WIRE_TIME('occurred_at')} AS occurred_at FROM stock_movements WHERE id = $1`,
    [at.movementId],
  );
  const body = bodyOf({
    movement_id: at.movementId,
    store_id: movement.store_id,
    erpnext_item_ref: refs.itemRef,
    erpnext_warehouse_ref: refs.warehouseRef,
    quantity: movement.quantity,
    unit: movement.stocking_unit,
    occurred_at: frozen.rows[0]!.occurred_at,
  });
  const intentId = await erp.insertIntent(client, {
    tenantId: at.tenantId,
    storeId: movement.store_id,
    movementId: at.movementId,
    externalId: writeOffExternalId(at.movementId),
    payloadHash: payloadHash({ businessDate: movement.business_date, stockWriteOff: body }),
  });
  await client.query(
    `INSERT INTO write_off_postings
       (intent_id, tenant_id, movement_id, store_id, erpnext_item_ref, erpnext_warehouse_ref, quantity, unit,
        business_date, occurred_at)
     SELECT $1, $2, mv.id, mv.store_id, $3, $4, -mv.quantity, mv.stocking_unit, $5::date, mv.occurred_at
       FROM stock_movements mv WHERE mv.id = $6`,
    [intentId, at.tenantId, refs.itemRef, refs.warehouseRef, movement.business_date, at.movementId],
  );
  if (!(await markEffectsPending(client, intentId, [at.movementId]))) {
    throw new Error(`write-off ${at.movementId}: its stock effect is not fresh`);
  }
  return true;
}

interface PostingRow {
  readonly movement_id: string;
  readonly store_id: string;
  readonly erpnext_item_ref: string;
  readonly erpnext_warehouse_ref: string;
  readonly quantity: string;
  readonly unit: string;
  readonly occurred_at: string;
}

const bodyOf = (row: PostingRow): WriteOffPostingBody => ({
  movementRef: row.movement_id,
  storeId: row.store_id,
  erpnextItemRef: { doctype: 'Item', name: row.erpnext_item_ref },
  warehouseRef: { doctype: 'Warehouse', name: row.erpnext_warehouse_ref },
  quantity: row.quantity,
  unit: row.unit,
  postingDatetime: row.occurred_at,
});

/** The frozen body of a posting row, or null when it is not visible to the tenant. */
export async function loadWriteOffPosting(client: PoolClient, intentId: string): Promise<FrozenWriteOff | null> {
  const r = await client.query<PostingRow & { business_date: string }>(
    `SELECT movement_id, store_id, erpnext_item_ref, erpnext_warehouse_ref, quantity::text AS quantity, unit,
            ${WIRE_TIME('occurred_at')} AS occurred_at, business_date::text AS business_date
       FROM write_off_postings WHERE intent_id = $1`,
    [intentId],
  );
  const row = r.rows[0];
  return row ? { businessDate: row.business_date, body: bodyOf(row) } : null;
}

/** Whether a refused posting still owns its movement's effect: false once a stock count took it over. */
export async function writeOffStillItsOwn(client: PoolClient, intentId: string): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM inventory_effect_integration WHERE posting_status_id = $1 AND state = 'rejected' FOR UPDATE`,
    [intentId],
  );
  return (r.rowCount ?? 0) > 0;
}
