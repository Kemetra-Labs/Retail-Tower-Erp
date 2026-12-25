/**
 * RTV-20 B4 — the staged switch between the catalogue price and the price list (spec 043 §5.2,
 * spec 044 §7.3).
 *
 * The till's own authority is that of the catalogue it holds (`catalogue_sync_state.pricing_authority`,
 * NULL = legacy), written in one transaction with the catalogue rows. The manifest only says what the
 * server wants. The till leaves `legacy` when it promotes a `pricing` catalogue, which waits until the
 * price list is there, and comes back when it promotes a `legacy` one.
 */
import type { DatabaseHandle } from '../db/client.js';
import type { Statement } from './projection-store.js';

/** The price list state of the till's current pairing. */
export const OF_THIS_PAIRING = `pricing_sync_state s JOIN terminal_assignment t
  ON t.id = 1 AND t.tenant_id = s.tenant_id AND t.branch_id = s.branch_id
  AND t.terminal_id = s.terminal_id AND t.paired_at = s.paired_at`;

/**
 * Whether the till holds the list that the last manifest named under `pricing`. The tag says so: it is
 * kept only for the applied pair, so a list left from an earlier cutover does not count.
 */
export function isPriceListReady(db: DatabaseHandle): boolean {
  const row = (
    db.prepare(
      `SELECT 1 FROM ${OF_THIS_PAIRING}
       WHERE s.id = 1 AND s.authority = 'pricing' AND s.applied_revision IS NOT NULL
         AND s.etag IS NOT NULL`,
    ) as Statement
  ).get();
  return row !== undefined;
}

/** After a return to `legacy` the list is no longer vouched for; the next manifest must do it again. */
export function forgetPriceListTag(db: DatabaseHandle): void {
  (db.prepare('UPDATE pricing_sync_state SET etag = NULL WHERE id = 1') as Statement).run();
}

/** Whether a new catalogue would now bring the till to the authority the last manifest named. */
export function needsCatalogueRefresh(db: DatabaseHandle): boolean {
  const row = (
    db.prepare(
      `SELECT s.authority AS wanted, COALESCE(c.pricing_authority, 'legacy') AS held
       FROM ${OF_THIS_PAIRING} LEFT JOIN catalogue_sync_state c ON c.tenant_id = s.tenant_id
       WHERE s.id = 1`,
    ) as Statement
  ).get() as { wanted: string | null; held: string } | undefined;
  if (row === undefined || row.wanted === null || row.wanted === row.held) return false;
  return row.wanted === 'legacy' || isPriceListReady(db);
}
