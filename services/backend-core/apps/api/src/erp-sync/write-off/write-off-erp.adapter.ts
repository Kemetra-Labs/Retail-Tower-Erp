/** RTV-32: erp-sync's answer to Inventory's port `WRITE_OFF_ERP_PORT`. */
import { newId } from "@data-pulse-2/shared";

import type { WriteOffErpPort } from "../../inventory";
import { latestBooksStart } from "../books-cutover/books-start.store";
import { confirmedItemRefs } from "../erpnext-posting/transfer-posting.port";
import { readPostingSwitch } from "../posting-switch";

export function writeOffErpAdapter(postingAllowed: boolean): WriteOffErpPort {
  return {
    async postsFrom(client, tenantId) {
      if (!postingAllowed) return null;
      if ((await readPostingSwitch(client, "tenant_write_off_posting_settings", tenantId))?.enabled !== true) return null;
      return (await latestBooksStart(client, tenantId))?.startDate ?? null;
    },
    async refs(client, storeId, productId) {
      const itemRef = (await confirmedItemRefs(client, [productId])).get(productId);
      const warehouse = await client.query<{ erpnext_warehouse_ref: string }>(
        `SELECT erpnext_warehouse_ref FROM erpnext_warehouse_map
          WHERE store_id = $1 AND purpose = 'stock' AND retired_at IS NULL`,
        [storeId],
      );
      const warehouseRef = warehouse.rows[0]?.erpnext_warehouse_ref;
      return itemRef === undefined || warehouseRef === undefined ? null : { itemRef, warehouseRef };
    },
    async insertIntent(client, input) {
      // No conflict target of its own: `write_off_postings` is what allows a movement once.
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO erpnext_posting_status
           (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
         VALUES ($1, $2, $3, NULL, 'stock_write_off', $4, 'retail-tower', $5, $6, 'pending')
         RETURNING id`,
        [newId(), input.tenantId, input.storeId, input.movementId, input.externalId, input.payloadHash],
      );
      return inserted.rows[0]!.id;
    },
  };
}
