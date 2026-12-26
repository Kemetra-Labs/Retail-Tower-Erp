/**
 * RTV-32: a refused write-off goes out again only while its effect is still its own: once a stock count took the
 * movement over, a second send would count the loss twice.
 */
import type { PoolClient } from "pg";

import { applyPostingSignalToEffects } from "../../inventory/effect-integration/effect-integration.transitions";
import { RECONCILIATION_REQUIRED_CATEGORY } from "../erpnext-posting/erpnext-posting.service";

/** Null once the row is queued again; otherwise why it stays refused, with nothing written. */
export async function resendWriteOff(
  client: PoolClient,
  workItemRef: string,
  rejectionCategory: string | null,
  retryCount: number,
  stillItsOwn: () => Promise<boolean>,
): Promise<string | null> {
  if (rejectionCategory === RECONCILIATION_REQUIRED_CATEGORY) return RECONCILIATION_REQUIRED_CATEGORY;
  if (!(await stillItsOwn())) return "settled_by_count";
  await client.query(
    `UPDATE erpnext_posting_status
        SET status = 'pending', sequence = DEFAULT, rejection_message = NULL, retry_count = $2,
            current_resolution_version = COALESCE(current_resolution_version, 1) + 1, updated_at = now()
      WHERE id = $1`,
    [workItemRef, retryCount],
  );
  await applyPostingSignalToEffects(client, {
    postingStatusId: workItemRef,
    signal: "repair_re_post",
    stateReason: "repair_re_post",
  });
  return null;
}
