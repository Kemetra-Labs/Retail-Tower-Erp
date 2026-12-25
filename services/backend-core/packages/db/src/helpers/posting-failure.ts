/**
 * RTV-92 — when an ERP posting row counts as a failure.
 *
 * A row can be finished without having failed: it is history from before the books started, or a part of an opening
 * balance batch that was replaced. It keeps the status `permanently_rejected` and says why in `closed_reason`
 * (migration 0188). Every list, count and alert of failures uses this one condition.
 */

/** Why a posting row is closed although nobody failed. */
export type PostingClosedReason = "before_books_start" | "return_of_older_sale" | "superseded";

/** SQL: the row of `erpnext_posting_status` under `alias` failed and still needs somebody. */
export const postingFailedSql = (alias: string): string =>
  `(${alias}.status = 'permanently_rejected' AND ${alias}.closed_reason IS NULL)`;
