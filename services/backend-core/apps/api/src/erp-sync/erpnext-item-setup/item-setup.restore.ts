/**
 * RTV-149: after ERPNext went back to an older copy, which linked Items are missing there, and a new question for those
 * Retail Tower made itself. The operator's command (`cli/erp-restore-reoffer.ts`, `items`) is the only caller.
 *
 * Asking is the same as a person's "ask again": the feed then offers the product as it was when its Item was made, with
 * the linked code. `CAN_BE_MADE_AGAIN` (and a live product) says which; every other missing Item is for a person to
 * create.
 */
import type { PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../../audit";
import { tenantProductsRelationSql } from "../../catalog";
import { CAN_BE_MADE_AGAIN, lockItemSetup, readSetting, recordPersonsWish, type ItemSetupMode } from "./item-setup.store";

export interface MissingItem {
  readonly productId: string;
  readonly name: string;
  readonly itemCode: string;
  readonly canBeMadeAgain: boolean;
}

export interface MissingItemsReport {
  /** Creating again happens only in `create`. */
  readonly mode: ItemSetupMode;
  readonly asked: boolean;
  readonly missing: readonly MissingItem[];
}

export interface MissingItemsInput {
  readonly tenantId: string;
  /** Every Item code of the restored ERPNext site. */
  readonly erpItems: readonly string[];
  /** Ask again for those that can be made again, in this person's name; null only lists. */
  readonly ask: { readonly actorUserId: string } | null;
}

/** On the caller's client, in its tenant transaction. */
export async function missingItemsAfterErpRestore(client: PoolClient, input: MissingItemsInput): Promise<MissingItemsReport> {
  const { tenantId, erpItems, ask } = input;
  if (ask !== null) await lockItemSetup(client, tenantId);
  const { mode } = await readSetting(client, tenantId);
  // ERPNext compares codes without case.
  const r = await client.query<MissingItem>(
    `SELECT p.id::text AS "productId", p.name, l.erpnext_item_ref AS "itemCode",
            p.retired_at IS NULL AND p.is_active AND ${CAN_BE_MADE_AGAIN} AS "canBeMadeAgain"
       FROM erpnext_item_map l
       JOIN ${tenantProductsRelationSql("p")} ON p.tenant_id = l.tenant_id AND p.id = l.tenant_product_id
       LEFT JOIN erpnext_item_setup_products s ON s.tenant_id = l.tenant_id AND s.product_id = l.tenant_product_id
      WHERE l.tenant_id = $1::uuid AND l.retired_at IS NULL AND l.state = 'confirmed'
        AND lower(l.erpnext_item_ref) NOT IN (SELECT lower(x) FROM unnest($2::text[]) AS x)
      ORDER BY p.name, p.id`,
    [tenantId, erpItems],
  );
  const again = r.rows.filter((m) => m.canBeMadeAgain).map((m) => m.productId);
  if (ask !== null && again.length > 0) {
    await recordPersonsWish(client, { tenantId, productIds: again, actor: ask.actorUserId, unit: null });
    await insertAuditRowInTransaction(client, {
      tenantId,
      actorUserId: ask.actorUserId,
      storeId: null,
      action: "erpnext_item_setup.asked_again",
      targetType: "erpnext_item_setup",
      targetId: tenantId,
      requestId: null,
      metadata: { product_ids: again, cause: "erpnext_restore" },
    });
  }
  return { mode, asked: ask !== null, missing: r.rows };
}
