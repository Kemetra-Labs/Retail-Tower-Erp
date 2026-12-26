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
import {
  linkedItemsMissingFrom,
  lockItemSetup,
  readSetting,
  recordPersonsWish,
  type ItemSetupMode,
  type MissingItem,
} from "./item-setup.store";

export type { MissingItem };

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
  const rows = await linkedItemsMissingFrom(client, tenantId, erpItems);
  const again = rows.filter((m) => m.canBeMadeAgain).map((m) => m.productId);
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
  return { mode, asked: ask !== null, missing: rows };
}
