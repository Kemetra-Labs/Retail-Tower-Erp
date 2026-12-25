/**
 * RTV-92: the goods that were on the way between two stores when the business's books started. They were on neither shelf
 * on the evening of the count, so the owner must name each such Transfer as counted for the receiving store.
 *
 * On the way = dispatched before the start, less what was received or closed short before it. "Before" is the sending
 * store's day for the dispatch (the day stored with its posting, which a later change of the store's zone cannot move) and
 * the receiving store's day for the rest. What is closed short later was still expected at the start, so it stays.
 * Read on the caller's client: its transaction and RLS context stay in force.
 */
import type { PoolClient } from 'pg';

export interface TransferOnTheWay {
  readonly transferId: string;
  readonly sourceStoreId: string;
  readonly destinationStoreId: string;
  readonly dispatchedAt: string;
  readonly lines: ReadonlyArray<{ readonly productId: string; readonly unit: string; readonly quantity: string }>;
}

const ON_THE_WAY_SQL = `
  WITH sent AS (
    SELECT t.id, t.source_store_id, t.destination_store_id, t.dispatched_at
      FROM shipment_transfers t
      LEFT JOIN transfer_postings d ON d.transfer_id = t.id AND d.receipt_id IS NULL
     WHERE t.tenant_id = $1::uuid AND t.dispatched_at IS NOT NULL
       AND COALESCE(d.business_date, store_business_date(t.source_store_id, t.dispatched_at)) < $2::date
  ), line AS (
    SELECT l.transfer_id, l.tenant_product_ref, l.stocking_unit,
           l.dispatched_quantity
           - COALESCE((SELECT sum(rl.quantity) FROM shipment_transfer_receipt_lines rl
                         JOIN shipment_transfer_receipts r ON r.id = rl.receipt_id
                        WHERE rl.transfer_line_id = l.id
                          AND store_business_date(sent.destination_store_id, r.received_at) < $2::date), 0)
           - COALESCE((SELECT sum(x.quantity) FROM shipment_transfer_discrepancies x
                        WHERE x.transfer_line_id = l.id
                          AND store_business_date(sent.destination_store_id, x.approved_at) < $2::date), 0) AS quantity
      FROM sent JOIN shipment_transfer_lines l ON l.transfer_id = sent.id
  ), product AS (
    SELECT transfer_id, tenant_product_ref, stocking_unit, sum(quantity) AS quantity
      FROM line WHERE quantity > 0 GROUP BY transfer_id, tenant_product_ref, stocking_unit
  )
  SELECT sent.id::text AS "transferId", sent.source_store_id::text AS "sourceStoreId",
         sent.destination_store_id::text AS "destinationStoreId", sent.dispatched_at,
         jsonb_agg(jsonb_build_object('productId', p.tenant_product_ref, 'unit', p.stocking_unit,
                                      'quantity', trim_scale(p.quantity)::text) ORDER BY p.tenant_product_ref) AS lines
    FROM sent JOIN product p ON p.transfer_id = sent.id
   GROUP BY sent.id, sent.source_store_id, sent.destination_store_id, sent.dispatched_at
   ORDER BY sent.dispatched_at, sent.id`;

export async function transfersOnTheWayAt(client: PoolClient, tenantId: string, startDate: string): Promise<TransferOnTheWay[]> {
  const r = await client.query<Omit<TransferOnTheWay, 'dispatchedAt'> & { dispatched_at: Date }>(ON_THE_WAY_SQL, [tenantId, startDate]);
  return r.rows.map(({ dispatched_at, ...t }) => ({ ...t, dispatchedAt: dispatched_at.toISOString() }));
}
