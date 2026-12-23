/**
 * RTV-33 — sales' implementation of inventory's inverted port `INVENTORY_OPEN_QUARANTINE`
 * (`inventory/count-open-quarantine.port.ts`). Reads only `sale_quarantine_items`, on the caller's client (tenant RLS)
 * with an explicit tenant predicate.
 *
 * For the barrier only `open` items count. A captured or already-captured item is an ordinary captured sale, and a written-off item never
 * becomes one. An `open` item always has an exit: a repair, or a write-off when no repair can succeed.
 *
 * For a stock figure (RTV-54) a written-off item counts too: the goods may have left, and nothing will ever record it.
 */
import type { InventoryOpenQuarantine } from "../../inventory";

export const inventoryOpenQuarantine: InventoryOpenQuarantine = {
  async devicesWithOpenItems(client, tenantId, storeId) {
    const rows = await client.query<{ device_id: string }>(
      `SELECT DISTINCT device_id
         FROM sale_quarantine_items
        WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND state = 'open'
        ORDER BY device_id`,
      [tenantId, storeId],
    );
    return rows.rows.map((r) => r.device_id);
  },

  async mayHoldProductSince(client, tenantId, queries) {
    const r = await client.query<{ held: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM sale_quarantine_items q
          WHERE q.tenant_id = $1::uuid AND q.store_id = p."storeId" AND q.state IN ('open', 'written-off')
            AND (q.summary_occurred_at IS NULL OR q.summary_occurred_at > p."after")
            AND CASE WHEN jsonb_typeof(q.sale_body -> 'lines') = 'array'
                     THEN EXISTS (SELECT 1 FROM jsonb_array_elements(q.sale_body -> 'lines') AS line
                                   WHERE jsonb_typeof(line) <> 'object'
                                      OR lower(line ->> 'tenantProductRef') = lower(p."productId"))
                     ELSE true END
       ) AS held
         FROM jsonb_to_recordset($2::jsonb) AS p(n int, "storeId" uuid, "productId" text, "after" timestamptz)
        ORDER BY p.n`,
      [tenantId, JSON.stringify(queries.map((q, n) => ({ n, ...q })))],
    );
    return r.rows.map((row) => row.held);
  },
};
