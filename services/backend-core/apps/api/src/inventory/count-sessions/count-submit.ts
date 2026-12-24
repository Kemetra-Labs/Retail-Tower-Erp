/**
 * The submit of a Count Session — Jira RTV-37: everything up to the last count must be known, and what is known then is
 * stored (`submit_snapshot`, and the lines whose order is not certain). Runs in the submit transaction, session locked.
 */
import { wasCutBeforeAnchor } from '@data-pulse-2/db';
import { ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';

import type { InventoryOpenQuarantine } from '../count-open-quarantine.port';
import type { InventoryCountSales } from '../count-sales.port';
import { readBarrier } from './count-barrier';
import { productsWithUnrecordedSales } from './count-judgement';
import { buildLine, type BuiltLine, type LineRow, type SessionRow } from './count-session.store';
import { SKIPPED_REFUSAL } from './count-session.rules';

/** Refuse the submit until every till and the ERP import have reported past the last count. */
export async function assertReportedPastCounts(
  client: PoolClient,
  store: { readonly tenantId: string; readonly storeId: string },
  built: readonly BuiltLine[],
  quarantine: InventoryOpenQuarantine,
): Promise<void> {
  const lastCountAt = new Date(Math.max(...built.flatMap((b) => b.observed.map((o) => o.countedAt.getTime()))));
  const verdict = await readBarrier(client, store, lastCountAt, quarantine);
  if (verdict.allowed) return;
  throw new ConflictException({
    code: 'count_cut_barrier_not_met',
    message:
      'The count cannot be submitted yet: a device or an ERP stock import has not reported since the last count, or a refused or held sale is still open in the sale quarantine. The counts are kept.',
    details: { devices: verdict.devices, warehouses: verdict.warehouses },
  });
}

/**
 * Move the session to `submitted` and store which lines are skipped; returns how many. The lines are judged again on what
 * the submit snapshot sees, so the stored verdict and the snapshot agree. A verdict stored by an earlier submit stands
 * until a recount of that product is requested.
 */
export async function storeSubmission(
  client: PoolClient,
  sales: InventoryCountSales,
  session: SessionRow & { readonly cut_at: Date },
  lines: readonly LineRow[],
  userId: string,
): Promise<number> {
  const known = await client.query<{ snap: string }>(
    `UPDATE count_sessions
        SET state = 'submitted', submitted_by = $2, submitted_at = now(), submit_snapshot = pg_current_snapshot(), updated_at = now()
      WHERE id = $1
      RETURNING submit_snapshot::text AS snap`,
    [session.id, userId],
  );
  const submitted = { ...session, submit_snapshot: known.rows[0]!.snap };
  const unrecorded = await productsWithUnrecordedSales(client, sales, submitted);
  const skipped: string[] = [];
  for (const l of lines) {
    const product = l.tenant_product_ref;
    if (unrecorded.has(product) || (await buildLine(client, sales, submitted, l)).movementUnclear) skipped.push(product);
  }
  await client.query(
    `UPDATE count_session_lines SET refusal_code = $3, updated_at = now() WHERE session_id = $1 AND tenant_product_ref = ANY($2::uuid[])`,
    [session.id, skipped, SKIPPED_REFUSAL],
  );
  return skipped.length;
}

/** A session submitted before 0164 was counted before its cut, so its counts are not in use: it cannot be approved. */
export function assertSubmittedUnderPresentRules(session: SessionRow): void {
  if (session.submit_snapshot !== null) return;
  throw new ConflictException({
    code: 'count_session_not_in_state',
    message: 'This session was submitted under the earlier counting rules. Request a recount, then submit it again.',
  });
}

/**
 * RTV-40: sale effects were switched on, or the store was added to them, after this count's cut. What the count expected
 * and what the store starts from in ERPNext do not fit together, so its result would be read as a difference for ever.
 */
export async function assertCutAfterAnchor(client: PoolClient, session: SessionRow): Promise<void> {
  if (!(await wasCutBeforeAnchor(client, session.id))) return;
  throw new ConflictException({
    code: 'count_session_not_in_state',
    message: 'Stock posting to ERPNext was switched on for this store after the count began. Cancel this count and start a new one.',
  });
}
