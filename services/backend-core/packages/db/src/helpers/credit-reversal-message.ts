import type { PoolClient } from "pg";

/**
 * RTV-112: what an operator does with a void or return of a credit sale that needs reconciliation. The API (the sale
 * is rejected while the reversal waits) and the worker (the reversal arrives afterwards) record the same words.
 */
export const LOST_CREDIT_SALE_MESSAGE =
  "Its sale needs reconciliation. If ERPNext holds the sale's invoice, lower the debt by hand.";

/**
 * Record those words on a reversal that was born rejected: the only row born `reconciliation_required` is the void or
 * return of a credit sale that needs reconciliation. Nothing for a re-delivery (no new row) or any other verdict.
 */
export async function recordLostCreditSale(
  client: PoolClient,
  postingStatusId: string | undefined,
  verdict: { readonly status: string; readonly rejectionCategory?: string },
): Promise<void> {
  if (postingStatusId === undefined || verdict.rejectionCategory !== "reconciliation_required") return;
  await client.query(`UPDATE erpnext_posting_status SET rejection_message = $2 WHERE id = $1`, [
    postingStatusId,
    LOST_CREDIT_SALE_MESSAGE,
  ]);
}
