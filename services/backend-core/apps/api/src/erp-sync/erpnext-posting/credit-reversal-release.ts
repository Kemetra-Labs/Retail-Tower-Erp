/**
 * RTV-112: what happens to a credit sale's waiting voids and returns when the sale's own posting is decided. The feed
 * holds them until the sale is posted (the credit-sale hold in sales/posting-sql.ts), so their `sequence` is behind the Connector's
 * cursor by then.
 *
 * Both run inside the ack transaction, under the tenant's feed sequence lock. A credit sale is told from an ordinary
 * one by the payer link frozen on its posting lines.
 */
import { RESOLUTION_TRACKING_COLUMNS } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

/**
 * RT-418: every frozen line of the intent's current resolution version carries its payer's ERPNext Customer link (the
 * frozen branch of the credit-sale hold in sales/posting-sql.ts).
 */
export const FROZEN_PAYERS_LINKED_SQL = `EXISTS (
                            SELECT 1 FROM erpnext_posting_resolution fr
                             WHERE fr.intent_id = erpnext_posting_status.id
                               AND fr.resolution_version = erpnext_posting_status.current_resolution_version
                               AND fr.payer_external_ref ~ '[^[:space:]]')`;

/** RTV-112: the reversal's sale is posted to ERPNext, so there is an invoice the credit note can lower. */
export const SALE_POSTED_SQL = `EXISTS (
                            SELECT 1 FROM erpnext_posting_status sp
                             WHERE sp.tenant_id = $5::uuid
                               AND sp.source_ref_id = erpnext_posting_status.sale_id
                               AND sp.kind = 'sale_post' AND sp.status = 'posted')`;

/** The pending reversals of this credit `sale_post`, oldest first; none for any other row. */
const PENDING_CREDIT_REVERSALS_SQL = `SELECT r.id, r.current_resolution_version AS version,
          sp.id AS sale_post_id, sp.current_resolution_version AS sale_post_version
     FROM erpnext_posting_status sp
     JOIN erpnext_posting_status r
       ON r.tenant_id = sp.tenant_id AND r.sale_id = sp.sale_id AND r.kind = 'reversal' AND r.status = 'pending'
    WHERE sp.id = $1 AND sp.kind = 'sale_post'
      AND EXISTS (SELECT 1 FROM erpnext_posting_resolution pr
                   WHERE pr.intent_id = sp.id AND pr.payer_external_ref IS NOT NULL)
    ORDER BY r.sequence
      FOR UPDATE OF r`;

interface PendingReversal {
  readonly id: string;
  readonly version: number | null;
  readonly sale_post_id: string;
  readonly sale_post_version: number | null;
}

const MAPPING_COLUMNS = `sale_line_id, erpnext_item_ref, item_map_id, warehouse_ref, warehouse_map_id,
            payer_external_ref, ${RESOLUTION_TRACKING_COLUMNS}`;

/**
 * Re-head each waiting reversal (in order), first giving it the mapping the sale was posted with when an operator
 * re-resolved the sale after the reversal was recorded.
 */
export async function releaseCreditReversalsOfSale(client: PoolClient, salePostRef: string): Promise<void> {
  const pending = await client.query<PendingReversal>(PENDING_CREDIT_REVERSALS_SQL, [salePostRef]);
  // sequential: each re-head draws the next sequence, which must keep the reversals in their order.
  for (const reversal of pending.rows) {
    const version = await copySaleMapping(client, reversal);
    await client.query(
      `UPDATE erpnext_posting_status
          SET current_resolution_version = $2, sequence = DEFAULT, updated_at = now()
        WHERE id = $1`,
      [reversal.id, version],
    );
  }
}

/** The version the reversal should post with: its own, or a new copy of the sale's when the two differ. */
async function copySaleMapping(client: PoolClient, reversal: PendingReversal): Promise<number | null> {
  if (reversal.sale_post_version === null) return reversal.version;
  const differs = await client.query(
    `SELECT ${MAPPING_COLUMNS} FROM erpnext_posting_resolution
      WHERE intent_id = $1 AND resolution_version = $2
     EXCEPT
     SELECT ${MAPPING_COLUMNS} FROM erpnext_posting_resolution
      WHERE intent_id = $3 AND resolution_version = $4`,
    [reversal.sale_post_id, reversal.sale_post_version, reversal.id, reversal.version],
  );
  if (differs.rows.length === 0) return reversal.version;
  const next = (reversal.version ?? 0) + 1;
  await client.query(
    `INSERT INTO erpnext_posting_resolution
       (tenant_id, intent_id, resolution_version, resolved_by, ${MAPPING_COLUMNS})
     SELECT tenant_id, $3, $4, 'system', ${MAPPING_COLUMNS}
       FROM erpnext_posting_resolution
      WHERE intent_id = $1 AND resolution_version = $2`,
    [reversal.sale_post_id, reversal.sale_post_version, reversal.id, next],
  );
  return next;
}

const LOST_SALE = "Its sale needs reconciliation. If ERPNext holds the sale's invoice, lower the debt by hand.";

/** Close the waiting reversals of a credit `sale_post` rejected as `reconciliation_required`, oldest first. */
export async function closeCreditReversalsOfSale(
  client: PoolClient,
  rejection: { readonly workItemRef: string; readonly category: string },
  reject: (closed: { workItemRef: string; category: string; message: string }) => Promise<unknown>,
): Promise<void> {
  if (rejection.category !== "reconciliation_required") return;
  const pending = await client.query<PendingReversal>(PENDING_CREDIT_REVERSALS_SQL, [rejection.workItemRef]);
  // sequential: one transaction, one client.
  for (const reversal of pending.rows) {
    await reject({ workItemRef: reversal.id, category: rejection.category, message: LOST_SALE });
  }
}
