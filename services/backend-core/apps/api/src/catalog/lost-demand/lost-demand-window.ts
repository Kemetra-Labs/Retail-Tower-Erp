/**
 * RT-1840 — the lost demand of each store × product over a window of the store's business days: the catalog's port for
 * the inventory reorder suggestions (`inventory/reorder-suggestions.yaml`, `askedButUnavailable`).
 *
 * Counts only `item_kind = 'product'` records (RT-1695): a barcode or a free-text record names no catalogue product.
 * `events` is the number of records, `quantityRequested` the sum of their `quantity_requested` (1..99 each). The reorder
 * read shows them beside the sales velocity and never adds them to it.
 *
 * Runs on the caller's tenant-scoped client. `lost_demand_events` is FORCE RLS by tenant and by the 0011 store sentinel,
 * so this sets `app.current_store` to `*` (transaction-local); the explicit store predicate bounds the rows.
 */
import type { PoolClient } from "pg";

/** One store × product with at least one lost-demand record in its window. */
interface WindowLostDemand {
  readonly storeId: string;
  readonly productId: string;
  readonly events: number;
  readonly quantityRequested: number;
}

const LOST_DEMAND_SQL = `
  SELECT e.store_id::text AS "storeId", e.product_id::text AS "productId",
         count(*)::int AS events, sum(e.quantity_requested)::int AS "quantityRequested"
    FROM jsonb_to_recordset($2::jsonb) AS w("storeId" uuid, "from" date, "to" date)
    JOIN lost_demand_events e
      ON e.tenant_id = $1::uuid AND e.store_id = w."storeId"
     AND e.business_day BETWEEN w."from" AND w."to"
   WHERE e.item_kind = 'product' AND ($3::uuid IS NULL OR e.product_id = $3::uuid)
   GROUP BY e.store_id, e.product_id
   ORDER BY 1, 2`;

/** The product lost demand of every store in `windows` (`from`..`to` business days, both included), or of `productId` alone. */
export async function lostProductDemandInWindows(
  client: PoolClient,
  tenantId: string,
  windows: readonly { readonly storeId: string; readonly from: string; readonly to: string }[],
  productId?: string,
): Promise<WindowLostDemand[]> {
  if (windows.length === 0) return [];
  await client.query("SELECT set_config('app.current_store', '*', true)");
  const r = await client.query<WindowLostDemand>(LOST_DEMAND_SQL, [tenantId, JSON.stringify(windows), productId ?? null]);
  return r.rows;
}
