/**
 * The figures behind the reorder reads, shared by the list (`reorder-suggestions.service.ts`, RT-1840) and the
 * explanation of one product (`reorder-explanation.service.ts`, RTV-54): the per-store window and the one computing
 * statement. Both reads take their on-hand, pace and cover from here, so they never compute them differently.
 */
import type { PoolClient } from "pg";

import { availableStoreProducts, lostProductDemandInWindows } from "../../catalog";
import type { InventorySalesHistory, StoreDateWindow } from "../inventory-sales-history.port";
import type { DirectoryStoreProfile } from "../inventory-store-directory.port";
import { readOpenTransferQuantities } from "../shipment-transfers/open-transfer-quantities";
import type { ReorderKeyset } from "./reorder-suggestions.cursor";

/** Complete store-local days in the velocity window, ending yesterday. */
export const REORDER_WINDOW_DAYS = 28;

export type CoverState = "ok" | "no_recent_sales" | "unknown";

/** One row as `REORDER_SQL` returns it. */
export interface ReorderRow {
  readonly store_id: string;
  readonly store_name: string;
  readonly store_active: boolean;
  readonly product_id: string;
  readonly product_name: string;
  readonly stocking_unit: string | null;
  readonly on_hand_known: boolean;
  readonly sellable: string;
  readonly inbound: string;
  readonly units_sold: string;
  readonly mismatch_lines: number;
  readonly window_from: string;
  readonly window_to: string;
  readonly covered_days: number;
  readonly velocity: string;
  readonly cover_state: CoverState;
  readonly days_of_cover: string | null;
  readonly asked_events: number;
  readonly asked_quantity: number;
  readonly may_understate: boolean;
  readonly suggested: string | null;
  readonly state_rank: 0 | 1 | 2;
  readonly cover_key: string;
}

/** A window's first and last day (`YYYY-MM-DD`). */
export interface StoreWindowSpan {
  readonly window_from: string;
  readonly window_to: string;
}

/** One store's window as `WINDOWS_SQL` returns it. */
export interface StoreWindowRow extends StoreWindowSpan {
  readonly store_id: string;
  readonly covered_from: string;
  readonly covered_days: number;
}

/**
 * The window of each store: $1 store ids, $2 time zones, $3 creation instants, $4 the tenant's sale-effects activation
 * (null = not limiting). A day is covered only when it is complete: an instant at local midnight covers that day, any
 * later instant starts at the next day (`(t AT TIME ZONE tz − 1 µs)::date + 1`). `GREATEST` ignores the null activation.
 */
const WINDOWS_SQL = `
  SELECT u.store_id::text AS store_id,
         (u.today - ${REORDER_WINDOW_DAYS})::text AS window_from,
         (u.today - 1)::text AS window_to,
         LEAST(GREATEST(u.today - ${REORDER_WINDOW_DAYS}, u.store_from, u.activation_from), u.today)::text AS covered_from,
         GREATEST(0, (u.today - 1) - GREATEST(u.today - ${REORDER_WINDOW_DAYS}, u.store_from, u.activation_from) + 1)::int
           AS covered_days
    FROM (
      SELECT s.store_id,
             (now() AT TIME ZONE s.tz)::date AS today,
             ((s.created_at AT TIME ZONE s.tz) - interval '1 microsecond')::date + 1 AS store_from,
             ((($4::timestamptz) AT TIME ZONE s.tz) - interval '1 microsecond')::date + 1 AS activation_from
        FROM unnest($1::uuid[], $2::text[], $3::timestamptz[]) AS s(store_id, tz, created_at)
    ) u
   ORDER BY u.store_id`;

/** The tenant's sale-effects activation instant (RT-427), or no row / null when it is off. */
const ACTIVATION_SQL = `
  SELECT to_char(sale_effects_activated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS activated_at
    FROM tenant_inventory_settings
   WHERE tenant_id = $1::uuid`;

/** $1 tenant, $2 store ids: the store × product pairs whose sellable on-hand is above zero. */
const POSITIVE_ON_HAND_SQL = `
  SELECT sm.store_id::text AS store_id, sm.tenant_product_ref::text AS product_id
    FROM stock_movements sm
   WHERE sm.tenant_id = $1::uuid AND sm.store_id = ANY($2::uuid[]) AND sm.tenant_product_ref IS NOT NULL
   GROUP BY sm.store_id, sm.tenant_product_ref
  HAVING COALESCE(sum(sm.quantity) FILTER (WHERE COALESCE(sm.inventory_status, 'sellable') = 'sellable'), 0) > 0`;

/**
 * The one computing statement. $1 tenant; $2..$6 JSON record sets (stores with their windows, evaluated pairs, sales
 * facts, lost demand, inbound); $7 target cover days; $8..$11 the cursor position (all null on the first page); $12 the
 * page size + 1. Every quantity is `numeric`: the JSON strings are read by `numeric`'s own input function.
 *
 *   - on-hand (as low-stock LS-3): the `sellable` share of the pair's movements (no status = `sellable`), its stocking
 *     unit the unit of those movements (one per pair, the 0016 guard);
 *   - unitsSold: sold − returned in that unit only; other units are counted in `mismatch_lines`;
 *   - velocity = unitsSold / coveredDays (0 when no day is covered); the wire value is rounded to 4 digits, every
 *     decision uses the exact quotient, written as `unitsSold × k / coveredDays` so no rounded value is reused;
 *   - suggestion = max(0, ceil(unitsSold × target / coveredDays) − onHand − inbound): the ceiling of an exact quotient
 *     (unitsSold has 6 decimals and coveredDays <= 28, so a non-integer quotient is at least 1/28,000,000 away from the
 *     next integer, far above `numeric` division's precision);
 *   - cover key = div(onHand × coveredDays × 10^40, unitsSold), the exact days of cover truncated far below any
 *     difference two real values can have, so ties are only true ties.
 */
const REORDER_SQL = `
  WITH st AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb)
      AS s(store_id uuid, store_name text, store_active boolean, covered_from date, window_to date, covered_days int)
  ),
  pr AS (
    SELECT * FROM jsonb_to_recordset($3::jsonb) AS p(store_id uuid, product_id uuid, product_name text)
  ),
  sf AS (
    SELECT * FROM jsonb_to_recordset($4::jsonb)
      AS f(store_id uuid, product_id uuid, unit text, sold numeric, sold_lines int, returned numeric, returned_lines int)
  ),
  ld AS (
    SELECT * FROM jsonb_to_recordset($5::jsonb) AS d(store_id uuid, product_id uuid, events int, quantity int)
  ),
  ib AS (
    SELECT * FROM jsonb_to_recordset($6::jsonb) AS i(store_id uuid, product_id uuid, unit text, quantity numeric)
  ),
  oh AS MATERIALIZED (
    SELECT pr.store_id, pr.product_id, pr.product_name, st.store_name, st.store_active,
           st.covered_from, st.window_to, st.covered_days, m.movement_count, m.sellable, m.stocking_unit
      FROM pr
      JOIN st ON st.store_id = pr.store_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS movement_count,
               COALESCE(sum(sm.quantity) FILTER (WHERE COALESCE(sm.inventory_status, 'sellable') = 'sellable'), 0)
                 ::numeric(19,4) AS sellable,
               min(sm.stocking_unit) AS stocking_unit
          FROM stock_movements sm
         WHERE sm.tenant_id = $1::uuid AND sm.store_id = pr.store_id AND sm.tenant_product_ref = pr.product_id
      ) m
  ),
  sfa AS (
    SELECT oh.store_id, oh.product_id,
           sum(f.sold - f.returned) FILTER (WHERE f.unit = oh.stocking_unit) AS units_sold,
           sum(f.sold_lines + f.returned_lines) FILTER (WHERE f.unit IS DISTINCT FROM oh.stocking_unit) AS mismatch_lines
      FROM oh
      JOIN sf f ON f.store_id = oh.store_id AND f.product_id = oh.product_id
     GROUP BY oh.store_id, oh.product_id
  ),
  iba AS (
    SELECT oh.store_id, oh.product_id, sum(i.quantity) AS quantity
      FROM oh
      JOIN ib i ON i.store_id = oh.store_id AND i.product_id = oh.product_id AND i.unit = oh.stocking_unit
     GROUP BY oh.store_id, oh.product_id
  ),
  fx AS (
    SELECT oh.*,
           COALESCE(a.units_sold, 0) AS units_sold,
           COALESCE(a.mismatch_lines, 0)::int AS mismatch_lines,
           COALESCE(i.quantity, 0)::numeric(19,4) AS inbound,
           COALESCE(d.events, 0) AS asked_events,
           COALESCE(d.quantity, 0) AS asked_quantity
      FROM oh
      LEFT JOIN sfa a ON a.store_id = oh.store_id AND a.product_id = oh.product_id
      LEFT JOIN iba i ON i.store_id = oh.store_id AND i.product_id = oh.product_id
      LEFT JOIN ld d ON d.store_id = oh.store_id AND d.product_id = oh.product_id
  ),
  cs AS (
    SELECT fx.*,
           CASE WHEN fx.movement_count = 0 OR fx.sellable < 0 THEN 'unknown'
                WHEN fx.covered_days = 0 OR fx.units_sold <= 0 THEN 'no_recent_sales'
                ELSE 'ok' END AS cover_state
      FROM fx
  ),
  rk AS (
    SELECT cs.*,
           CASE cs.cover_state WHEN 'ok' THEN 0 WHEN 'no_recent_sales' THEN 1 ELSE 2 END AS state_rank,
           CASE WHEN cs.cover_state = 'ok'
                THEN div(cs.sellable * cs.covered_days * '1e40'::numeric, cs.units_sold) ELSE 0 END AS cover_key
      FROM cs
  )
  SELECT rk.store_id::text AS store_id, rk.store_name, rk.store_active,
         rk.product_id::text AS product_id, rk.product_name, rk.stocking_unit,
         (rk.movement_count > 0) AS on_hand_known,
         rk.sellable::text AS sellable,
         rk.inbound::text AS inbound,
         round(rk.units_sold, 4)::text AS units_sold,
         rk.mismatch_lines,
         rk.covered_from::text AS window_from,
         rk.window_to::text AS window_to,
         rk.covered_days,
         round(CASE WHEN rk.covered_days > 0 THEN rk.units_sold / rk.covered_days ELSE 0 END, 4)::text AS velocity,
         rk.cover_state,
         CASE WHEN rk.cover_state = 'ok'
              THEN round(rk.sellable * rk.covered_days / rk.units_sold, 1)::text END AS days_of_cover,
         rk.asked_events,
         rk.asked_quantity,
         ((rk.movement_count > 0 AND rk.sellable <= 0) OR rk.asked_events > 0) AS may_understate,
         CASE rk.cover_state
              WHEN 'unknown' THEN NULL
              WHEN 'no_recent_sales' THEN round(0::numeric, 4)::text
              ELSE round(GREATEST(0, ceil(rk.units_sold * $7::int / rk.covered_days) - rk.sellable - rk.inbound), 4)::text
         END AS suggested,
         rk.state_rank,
         rk.cover_key::text AS cover_key
    FROM rk
   WHERE $8::int IS NULL
      OR (rk.state_rank, rk.cover_key, rk.store_id, rk.product_id) > ($8::int, $9::numeric, $10::uuid, $11::uuid)
   ORDER BY rk.state_rank, rk.cover_key, rk.store_id, rk.product_id
   LIMIT $12`;

const pairKey = (storeId: string, productId: string): string => `${storeId}|${productId}`;

/** The tenant's sale-effects activation instant (UTC, microseconds), or null when it is off. */
export async function readSaleEffectsActivatedAt(client: PoolClient, tenantId: string): Promise<string | null> {
  const r = await client.query<{ activated_at: string | null }>(ACTIVATION_SQL, [tenantId]);
  return r.rows[0]?.activated_at ?? null;
}

export async function readReorderWindows(
  client: PoolClient,
  tenantId: string,
  profiles: readonly DirectoryStoreProfile[],
): Promise<StoreWindowRow[]> {
  if (profiles.length === 0) return [];
  const r = await client.query<StoreWindowRow>(WINDOWS_SQL, [
    profiles.map((p) => p.id),
    profiles.map((p) => p.timezone),
    profiles.map((p) => p.createdAt),
    await readSaleEffectsActivatedAt(client, tenantId),
  ]);
  return r.rows;
}

/** The stores' windows with at least one covered day, as the sales and lost-demand ports take them. */
export const coveredWindows = (windows: readonly StoreWindowRow[]): StoreDateWindow[] =>
  windows.filter((w) => w.covered_days > 0).map((w) => ({ storeId: w.store_id, from: w.covered_from, to: w.window_to }));

export interface ReorderRowsInput {
  readonly tenantId: string;
  readonly profiles: readonly DirectoryStoreProfile[];
  readonly windows: readonly StoreWindowRow[];
  readonly targetCoverDays: number;
  readonly after: ReorderKeyset | null;
  readonly limit: number;
  /** Evaluate this product alone, whether or not it sold or holds stock. Absent: every pair the list evaluates. */
  readonly productId?: string;
}

/** The evaluated pairs' rows in contract order, from the ports' facts and the one computing statement. */
export async function computeReorderRows(
  client: PoolClient,
  sales: InventorySalesHistory,
  input: ReorderRowsInput,
): Promise<ReorderRow[]> {
  const { profiles, windows, after, productId } = input;
  const storeIds = profiles.map((p) => p.id);
  const covered = coveredWindows(windows);
  const sold = await sales.unitsSoldInWindows(client, input.tenantId, covered, productId);
  const candidates = new Map<string, { storeId: string; productId: string }>();
  if (productId === undefined) {
    const positive = await client.query<{ store_id: string; product_id: string }>(POSITIVE_ON_HAND_SQL, [input.tenantId, storeIds]);
    for (const p of positive.rows) candidates.set(pairKey(p.store_id, p.product_id), { storeId: p.store_id, productId: p.product_id });
  } else {
    for (const storeId of storeIds) candidates.set(pairKey(storeId, productId), { storeId, productId });
  }
  for (const f of sold) candidates.set(pairKey(f.storeId, f.productId), { storeId: f.storeId, productId: f.productId });
  const pairs = await availableStoreProducts(client, input.tenantId, [...candidates.values()]);
  if (pairs.length === 0) return [];
  const demand = await lostProductDemandInWindows(client, input.tenantId, covered, productId);
  const inbound = await readOpenTransferQuantities(client, { storeIds });
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const storeFacts = windows.map((w) => ({
    store_id: w.store_id,
    store_name: byId.get(w.store_id)?.name,
    store_active: byId.get(w.store_id)?.isActive,
    covered_from: w.covered_from,
    window_to: w.window_to,
    covered_days: w.covered_days,
  }));
  const r = await client.query<ReorderRow>(REORDER_SQL, [
    input.tenantId,
    JSON.stringify(storeFacts),
    JSON.stringify(pairs.map((p) => ({ store_id: p.storeId, product_id: p.productId, product_name: p.productName }))),
    JSON.stringify(
      sold.map((f) => ({
        store_id: f.storeId,
        product_id: f.productId,
        unit: f.unit,
        sold: f.soldQuantity,
        sold_lines: f.soldLines,
        returned: f.returnedQuantity,
        returned_lines: f.returnedLines,
      })),
    ),
    JSON.stringify(demand.map((d) => ({ store_id: d.storeId, product_id: d.productId, events: d.events, quantity: d.quantityRequested }))),
    JSON.stringify(
      inbound.map((i) => ({ store_id: i.storeId, product_id: i.productId, unit: i.stockingUnit, quantity: i.inboundInTransit })),
    ),
    input.targetCoverDays,
    after?.stateRank ?? null,
    after?.coverKey ?? null,
    after?.storeId ?? null,
    after?.productId ?? null,
    input.limit,
  ]);
  return r.rows;
}
