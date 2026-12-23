/**
 * The database half of `count-order.ts` — Jira RTV-37: reads what moved for one counted product and has the pure rules
 * judge it. The caller holds the session row lock.
 *
 * Which movements are known is decided by snapshots, never by a timestamp (the 0146 rule): `cut_snapshot` for "part of the
 * frozen expected quantity", `submit_snapshot` for "known when the count was submitted". So an approved line reads the same
 * for ever, whatever arrives later.
 */
import type { PoolClient } from 'pg';

import { parseQuantity } from '../../common/quantity/decimal-quantity';
import { readDeviceClockOffsets } from '../../device-health';
import type { CountSaleFacts, InventoryCountSales } from '../count-sales.port';
import {
  belongsToCount,
  judgeCount,
  type ClockOffsetMs,
  type CountJudgement,
  type CountMovement,
  type CountWindow,
} from './count-order';
import type { SessionRow } from './count-session.store';

/** The stamp ERPNext orders a movement by: the ERP row's own for an ERP-origin effect, else `occurred_at`. */
const STAMP_SQL = `CASE WHEN m.origin = 'erp_external' THEN COALESCE(ei.erp_confirmed_at, m.occurred_at) ELSE m.occurred_at END`;

/** A sale can be finished this long after it was paid (a till left off after a power cut). Bounds the search only. */
const LATE_FINISH_DAYS = 7;

interface MovementRow {
  id: string;
  tenant_product_ref: string;
  quantity: string;
  location_id: string;
  inventory_status: string;
  event_type: string | null;
  event_ref_id: string | null;
  source_system: string | null;
  external_id: string | null;
  origin: string;
  stamp: Date;
  in_cut: boolean;
  at_submit: boolean;
}

interface JudgedMovement {
  readonly row: MovementRow;
  readonly sale: CountSaleFacts | null;
  readonly clockOffsetMs: ClockOffsetMs;
}

/** $1 store, $2 products, $3 cut snapshot (null = a cut before 0146: `received_at` decides), $4 submit snapshot, $5 cut. */
const MOVEMENT_SQL = `
  SELECT m.id, m.tenant_product_ref, m.quantity::text AS quantity,
         COALESCE(m.stock_location_id, (SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary')) AS location_id,
         COALESCE(m.inventory_status, 'sellable') AS inventory_status,
         m.event_type, m.event_ref_id::text AS event_ref_id, m.source_system, m.external_id, m.origin,
         ${STAMP_SQL} AS stamp,
         CASE WHEN $3::pg_snapshot IS NULL THEN m.received_at <= $5::timestamptz
              ELSE pg_visible_in_snapshot(m.writer_xid, $3::pg_snapshot) END AS in_cut,
         ($4::pg_snapshot IS NULL OR pg_visible_in_snapshot(m.writer_xid, $4::pg_snapshot)) AS at_submit
    FROM stock_movements m
    LEFT JOIN inventory_effect_integration ei ON ei.effect_id = m.id
   WHERE m.store_id = $1 AND m.tenant_product_ref = ANY($2::uuid[])`;

/** Attach what sales and the tills' clocks say to each movement. */
async function withSaleFacts(
  client: PoolClient,
  sales: InventoryCountSales,
  tenantId: string,
  rows: readonly MovementRow[],
): Promise<JudgedMovement[]> {
  const saleIdOf = (r: MovementRow): string | null => (r.event_type === 'sale' ? r.event_ref_id : null);
  const saleIds = [...new Set(rows.flatMap((r) => saleIdOf(r) ?? []))];
  const facts = new Map((await sales.saleFacts(client, tenantId, saleIds)).map((f) => [f.saleId, f]));
  const offsets = await readDeviceClockOffsets(
    client,
    [...facts.values()].flatMap((f) => f.deviceId ?? []),
  );
  return rows.map((row) => {
    const sale = facts.get(saleIdOf(row) ?? '') ?? null;
    return { row, sale, clockOffsetMs: offsets.get(sale?.deviceId ?? '') ?? null };
  });
}

const toMovement = (m: JudgedMovement): CountMovement => ({
  id: m.row.id,
  quantity: parseQuantity(m.row.quantity),
  locationId: m.row.location_id,
  inventoryStatus: m.row.inventory_status,
  inCut: m.row.in_cut,
  sale: m.sale,
  clockOffsetMs: m.clockOffsetMs,
});

/**
 * Judge one counted product of a session with a cut. Until approval a movement that arrived after submit makes the
 * product unclear when it belongs to the counted period; afterwards the late-event scan reports it.
 */
export async function judgeProduct(
  client: PoolClient,
  sales: InventoryCountSales,
  session: SessionRow & { readonly cut_at: Date },
  productId: string,
  window: CountWindow,
): Promise<CountJudgement> {
  // After the cut, or sold before it but stamped later: such a sale may post after the count document in ERPNext.
  const r = await client.query<MovementRow>(
    `SELECT * FROM (${MOVEMENT_SQL}) x WHERE NOT x.in_cut OR (x.event_type = 'sale' AND x.stamp > $5::timestamptz)`,
    [session.store_id, [productId], session.cut_snapshot, session.submit_snapshot, session.cut_at],
  );
  const all = await withSaleFacts(client, sales, session.tenant_id, r.rows);
  const known = all.filter((m) => m.row.at_submit).map(toMovement);
  const judged = judgeCount(session.cut_at, window, known);
  const late =
    session.state === 'submitted' &&
    all.some((m) => !m.row.at_submit && belongsToCount({ ...m, stamp: m.row.stamp }, window.lastCountAt));
  return { ...judged, unclear: judged.unclear || late };
}

/**
 * The products with a sold quantity Retail has no movement for, as the submit snapshot sees it: the sale is not processed
 * yet, or was processed without one. ERPNext takes that quantity off whatever the count says, so the line must be skipped.
 * Read AFTER the snapshot was taken: a till that reported itself empty has then handed over every sale it made.
 */
export async function productsWithUnrecordedSales(
  client: PoolClient,
  sales: InventoryCountSales,
  session: SessionRow & { readonly cut_at: Date },
): Promise<Set<string>> {
  const { tenant_id: tenantId, store_id: storeId } = session;
  const lines = await sales.saleLinesToAccountFor(client, tenantId, storeId, session.scope_product_ids, session.cut_at);
  if (lines.length === 0) return new Set();
  const r = await client.query<{ sale_line_id: string }>(
    `SELECT sale_line_id FROM stock_movements
      WHERE tenant_id = $1 AND event_type = 'sale' AND event_ref_id = ANY($2::uuid[]) AND sale_line_id IS NOT NULL
        AND pg_visible_in_snapshot(writer_xid, $3::pg_snapshot)`,
    [tenantId, [...new Set(lines.map((l) => l.saleId))], session.submit_snapshot],
  );
  const recorded = new Set(r.rows.map((m) => m.sale_line_id));
  return new Set(lines.filter((l) => l.unresolved || !recorded.has(l.saleLineId)).map((l) => l.productId));
}

/**
 * What arrived after submit for an approved session and belongs to its counted period, not yet recorded as a finding.
 * `lastCounts` holds the last count of each product that posted; a skipped product is not in it. A session with no submit
 * snapshot (submitted before 0164) counts what the cut did not know as late.
 */
export async function lateForApproved(
  client: PoolClient,
  sales: InventoryCountSales,
  session: SessionRow,
  lastCounts: ReadonlyMap<string, Date>,
): Promise<JudgedMovement[]> {
  const r = await client.query<MovementRow>(
    `SELECT x.* FROM (${MOVEMENT_SQL} AND m.movement_type <> 'count_correction') x
       JOIN unnest($2::uuid[], $8::timestamptz[]) AS c(product, last_count) ON c.product = x.tenant_product_ref
      WHERE NOT (CASE WHEN $4::pg_snapshot IS NULL THEN x.in_cut ELSE x.at_submit END)
        AND x.stamp <= c.last_count + CASE WHEN x.event_type = 'sale' THEN make_interval(days => $6) ELSE interval '0' END
        AND NOT EXISTS (SELECT 1 FROM count_late_event_findings f WHERE f.session_id = $7 AND f.effect_id = x.id)
      ORDER BY x.id`,
    [
      session.store_id,
      [...lastCounts.keys()],
      session.cut_snapshot,
      session.submit_snapshot,
      session.cut_at,
      LATE_FINISH_DAYS,
      session.id,
      [...lastCounts.values()],
    ],
  );
  const all = await withSaleFacts(client, sales, session.tenant_id, r.rows);
  return all.filter((m) => belongsToCount({ ...m, stamp: m.row.stamp }, lastCounts.get(m.row.tenant_product_ref)!));
}
