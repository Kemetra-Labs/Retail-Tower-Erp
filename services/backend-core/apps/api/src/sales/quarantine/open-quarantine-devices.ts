/**
 * RTV-33 — sales' implementation of inventory's inverted port `INVENTORY_OPEN_QUARANTINE`
 * (`inventory/count-open-quarantine.port.ts`). Reads only `sale_quarantine_items`, on the caller's client (tenant RLS)
 * with an explicit tenant predicate.
 *
 * Only `open` items count. A captured or already-captured item is an ordinary captured sale, and a written-off item never
 * becomes one. An `open` item always has an exit: a repair, or a write-off when no repair can succeed.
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
};
