/**
 * ConsoleReorderSuggestionsService — RT-1840: the runtime of `consoleListReorderSuggestions`
 * (`inventory/reorder-suggestions.yaml`; decisions owner-delegated 2026-12-15, RT-1824 c20477 and RT-1840 c20480).
 * Read only: a deterministic reorder proposal per store × product for a person to review. Nothing is written, ordered
 * or sent anywhere, and no model is involved.
 *
 * DATA ACCESS — every read runs in ONE `runWithTenantContext` transaction (tenant RLS, `isPlatformAdmin: false`); the
 * reads this slice adds also carry an explicit `tenant_id` predicate, while the reused `readOpenTransferQuantities`
 * relies on FORCE RLS alone. The tenant is the session's, never the request's (§II, §XII). Each fact is read
 * from its owning module, never by naming another module's table (RT-1453):
 *   - stores (name, status, time zone, creation): `INVENTORY_STORE_DIRECTORY` (inverted port, Stores implements it);
 *   - net units sold: `INVENTORY_SALES_HISTORY` (inverted port, sales implements it);
 *   - carried pairs and product names, lost demand: the catalog port (`availableStoreProducts`,
 *     `lostProductDemandInWindows`);
 *   - on-hand and the sale-effects activation: inventory's own `stock_movements` and `tenant_inventory_settings`;
 *   - inbound in transit: `readOpenTransferQuantities` (RT-1597), reused as is;
 *   - on order (RTV-86): `INVENTORY_ON_ORDER` (inverted port, purchasing implements it).
 * Every quantity crosses JavaScript as a decimal string; all arithmetic (velocity, cover, the suggestion) is done by
 * ONE statement in SQL `numeric` (`REORDER_SQL`), never with JavaScript numbers.
 *
 * Invariants (the contract's rules, in order):
 *   - Scope: the operator-surface store scope (`operator-store-scope.ts`), live stores only (an inactive store is read).
 *     A `store_id` outside it, of another tenant or soft-deleted is `ReorderNotFoundError` (→ the non-disclosing 404),
 *     checked before any figure is read.
 *   - Window: per store, the 28 complete store-local calendar days ending yesterday (`stores.timezone`, at the
 *     transaction's `now()`). The covered part starts at the latest of the window's first day, the store's first
 *     complete local day and the tenant's first complete local day after sale-effects activation (NULL = not
 *     limiting); `coveredDays` counts it and `shortHistory` says when it is shorter than 28. When that start is after
 *     yesterday (a store created today) the reported `window.from` is clamped to today, the day after `to`, and
 *     `coveredDays` is 0.
 *   - Evaluated pairs: the low-stock rule (live scoped store × an active, non-retired product carried at the store)
 *     AND at least one sale or return line in the covered window or a positive sellable on-hand. Nothing else is listed.
 *   - unitsSold: sold minus returned, only for lines in the pair's stocking unit (the unit of its movements); a line in
 *     any other unit (two names for one piece are one unit, RTV-107) is counted in `unitMismatchLines`, never summed.
 *     velocityPerDay = unitsSold / coveredDays.
 *   - coverState: `unknown` (no movement, or a negative sellable on-hand), else `no_recent_sales` (velocity <= 0),
 *     else `ok` with daysOfCover = onHand / velocity.
 *   - suggestedQuantity (RTV-86) = max(0, need − onHand − inbound − onOrder), where need is the larger of
 *     ceil(velocity × (target + lead time) × (1 + demand change)) and the product's reorder level; null when `unknown`.
 *     Only the quantity uses the lead time and the demand change: velocity and days of cover are the recorded pace.
 *     askedButUnavailable is shown beside it and never added to the velocity.
 *   - Trust (RTV-61): every listed row carries `StockTrust`; one that is not trusted is `unknown` with no days of cover and no
 *     suggestion, exactly as its explanation says. It keeps the place its recorded figures give it, so an item that looks
 *     short stays near the top. The page is judged after it is cut: the rule reads 100 pairs at most.
 *   - Order: `ok` by days of cover ascending (exact key), then `no_recent_sales`, then `unknown`; then store, then
 *     product. Keyset paging over that order (`reorder-suggestions.cursor.ts`).
 *
 * `pairFigures` (RTV-54) gives the same row for ONE pair on the caller's client, so the explanation of a product
 * (`reorder-explanation.service.ts`) shows the list's figures by construction.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext, sameSaleUnitSql } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { availableStoreProducts, lostProductDemandInWindows } from "../../catalog";
import { MembershipRepository, callerStoreScope, inStoreScope, scopeStoreIds } from "../../context";
import type { ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import {
  INVENTORY_SALES_HISTORY,
  type InventorySalesHistory,
  type StoreDateWindow,
  type WindowUnitsSoldRow,
} from "../inventory-sales-history.port";
import { INVENTORY_ON_ORDER, type InventoryOnOrder } from "../inventory-purchase-dates.port";
import { INVENTORY_STORE_DIRECTORY, type DirectoryStoreProfile, type InventoryStoreDirectory } from "../inventory-store-directory.port";
import { readOpenTransferQuantities } from "../shipment-transfers/open-transfer-quantities";
import { readSalesLowerStock, type StockTrust } from "../stock-trust/stock-trust";
import { StockTrustService } from "../stock-trust/stock-trust.service";
import { decodeReorderCursor, encodeReorderCursor, type ReorderCursorBinding, type ReorderKeyset } from "./reorder-suggestions.cursor";
import { REORDER_TARGET_DEFAULT } from "./reorder-suggestions.query";

/** Complete store-local days in the velocity window, ending yesterday. */
export const REORDER_WINDOW_DAYS = 28;

type CoverState = "ok" | "no_recent_sales" | "unknown";

/** One row on the wire (`ReorderSuggestion`). */
export interface ReorderSuggestion {
  readonly storeId: string;
  readonly storeName: string;
  readonly storeStatus: "active" | "inactive";
  readonly productId: string;
  readonly productName: string;
  readonly stockingUnit: string | null;
  readonly sellableOnHand: string | null;
  readonly inboundInTransit: string;
  readonly onOrder: string;
  readonly reorderLevel: string | null;
  readonly unitsSold: string;
  readonly unitMismatchLines: number;
  readonly window: { readonly from: string; readonly to: string };
  readonly coveredDays: number;
  readonly shortHistory: boolean;
  readonly velocityPerDay: string;
  readonly coverState: CoverState;
  readonly daysOfCover: string | null;
  readonly askedButUnavailable: { readonly events: number; readonly quantityRequested: number };
  readonly velocityMayUnderstate: boolean;
  readonly suggestedQuantity: string | null;
  readonly trust: StockTrust;
}

/** `ConsoleReorderSuggestionList`. */
export interface ConsoleReorderSuggestionList {
  readonly rows: ReorderSuggestion[];
  readonly nextCursor: string | null;
  readonly asOf: string;
  readonly targetCoverDays: number;
  readonly leadTimeDays: number;
  readonly demandChangePercent: number;
  readonly window: { readonly from: string; readonly to: string };
  readonly completeness: "received_only";
  readonly gaps: readonly ["terminals_may_hold_unsent_sales"];
  readonly salesLowerStock: boolean;
}

/** A `store_id` outside the caller's scope, of another tenant or soft-deleted → 404. */
export class ReorderNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "ReorderNotFoundError";
  }
}

/** Whose read it is, and over which stores. */
interface ReorderScope {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  /** Lower-case; null = every store of the scope. */
  readonly storeId: string | null;
}

/** What the suggested quantity aims for. */
interface ReorderTarget {
  readonly targetCoverDays: number;
  readonly leadTimeDays: number;
  readonly demandChangePercent: number;
}

export interface ReorderInput extends ReorderScope, ReorderTarget {
  readonly limit: number;
  readonly cursor: string | null;
}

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
  readonly on_order: string;
  readonly reorder_level: string | null;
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

/** One store × product pair as the list computes it. */
export interface PairFigures {
  readonly row: ReorderRow;
  /** The sales `row.units_sold` is made of, one entry per sold unit. */
  readonly sold: readonly WindowUnitsSoldRow[];
  readonly timezone: string;
}

/** One store's window as `WINDOWS_SQL` returns it. */
interface StoreWindowRow extends StoreWindowSpan {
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

/** The window of an empty scope: the UTC calendar (no store, so no store-local one). */
const UTC_WINDOW_SQL = `
  SELECT ((now() AT TIME ZONE 'UTC')::date - ${REORDER_WINDOW_DAYS})::text AS window_from,
         ((now() AT TIME ZONE 'UTC')::date - 1)::text AS window_to`;

/** $1 tenant, $2 store ids: the store × product pairs whose sellable on-hand is above zero. */
const POSITIVE_ON_HAND_SQL = `
  SELECT sm.store_id::text AS store_id, sm.tenant_product_ref::text AS product_id
    FROM stock_movements sm
   WHERE sm.tenant_id = $1::uuid AND sm.store_id = ANY($2::uuid[]) AND sm.tenant_product_ref IS NOT NULL
   GROUP BY sm.store_id, sm.tenant_product_ref
  HAVING COALESCE(sum(sm.quantity) FILTER (WHERE COALESCE(sm.inventory_status, 'sellable') = 'sellable'), 0) > 0`;

const SOLD_IN_STOCKING_UNIT = sameSaleUnitSql("f.unit", "oh.stocking_unit");

/**
 * The one computing statement. $1 tenant; $2..$6 JSON record sets (stores with their windows, evaluated pairs, sales
 * facts, lost demand, inbound); $7 target cover days; $8..$11 the cursor position (all null on the first page); $12 the
 * page size + 1; $13 the on-order record set; $14 lead time days; $15 demand change percent. Every quantity is `numeric`: the JSON strings are read by `numeric`'s own input function.
 *
 *   - on-hand (as low-stock LS-3): the `sellable` share of the pair's movements (no status = `sellable`), its stocking
 *     unit the unit of those movements (one per pair, the 0016 guard);
 *   - unitsSold: sold − returned in that unit only, where two names for one piece are one unit as they are for the
 *     sale's stock effect (RTV-107); other units are counted in `mismatch_lines`;
 *   - velocity = unitsSold / coveredDays (0 when no day is covered); the wire value is rounded to 4 digits, every
 *     decision uses the exact quotient, written as `unitsSold × k / coveredDays` so no rounded value is reused;
 *   - suggestion = max(0, GREATEST(ceil(unitsSold × (target + lead) × (100 + change) / (coveredDays × 100)), level)
 *     − onHand − inbound − onOrder): the ceiling of an exact quotient (unitsSold has 6 decimals and coveredDays <= 28,
 *     so a non-integer quotient is at least 1/2,800,000,000 away from the next integer, far above `numeric` division's
 *     precision). `GREATEST` ignores a null level;
 *   - cover key = div(onHand × coveredDays × 10^40, unitsSold), the exact days of cover truncated far below any
 *     difference two real values can have, so ties are only true ties.
 */
const REORDER_SQL = `
  WITH st AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb)
      AS s(store_id uuid, store_name text, store_active boolean, covered_from date, window_to date, covered_days int)
  ),
  pr AS (
    SELECT * FROM jsonb_to_recordset($3::jsonb) AS p(store_id uuid, product_id uuid, product_name text, reorder_level numeric)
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
  oo AS (
    SELECT * FROM jsonb_to_recordset($13::jsonb) AS o(store_id uuid, product_id uuid, unit text, quantity numeric)
  ),
  oh AS MATERIALIZED (
    SELECT pr.store_id, pr.product_id, pr.product_name, pr.reorder_level, st.store_name, st.store_active,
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
           sum(f.sold - f.returned) FILTER (WHERE ${SOLD_IN_STOCKING_UNIT}) AS units_sold,
           sum(f.sold_lines + f.returned_lines) FILTER (WHERE ${SOLD_IN_STOCKING_UNIT} IS NOT TRUE) AS mismatch_lines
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
  ooa AS (
    SELECT oh.store_id, oh.product_id, sum(o.quantity) AS quantity
      FROM oh
      JOIN oo o ON o.store_id = oh.store_id AND o.product_id = oh.product_id AND o.unit = oh.stocking_unit
     GROUP BY oh.store_id, oh.product_id
  ),
  fx AS (
    SELECT oh.*,
           COALESCE(p.quantity, 0)::numeric(19,4) AS on_order,
           COALESCE(a.units_sold, 0) AS units_sold,
           COALESCE(a.mismatch_lines, 0)::int AS mismatch_lines,
           COALESCE(i.quantity, 0)::numeric(19,4) AS inbound,
           COALESCE(d.events, 0) AS asked_events,
           COALESCE(d.quantity, 0) AS asked_quantity
      FROM oh
      LEFT JOIN sfa a ON a.store_id = oh.store_id AND a.product_id = oh.product_id
      LEFT JOIN iba i ON i.store_id = oh.store_id AND i.product_id = oh.product_id
      LEFT JOIN ooa p ON p.store_id = oh.store_id AND p.product_id = oh.product_id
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
         rk.on_order::text AS on_order,
         rk.reorder_level::numeric(19,4)::text AS reorder_level,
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
              ELSE round(GREATEST(0,
                     GREATEST(
                       CASE WHEN rk.cover_state = 'ok'
                            THEN ceil(rk.units_sold * ($7::int + $14::int) * (100 + $15::int) / (rk.covered_days * 100))
                            ELSE 0 END,
                       rk.reorder_level)
                     - rk.sellable - rk.inbound - rk.on_order), 4)::text
         END AS suggested,
         rk.state_rank,
         rk.cover_key::text AS cover_key
    FROM rk
   WHERE $8::int IS NULL
      OR (rk.state_rank, rk.cover_key, rk.store_id, rk.product_id) > ($8::int, $9::numeric, $10::uuid, $11::uuid)
   ORDER BY rk.state_rank, rk.cover_key, rk.store_id, rk.product_id
   LIMIT $12`;

const pairKey = (storeId: string, productId: string): string => `${storeId}|${productId}`;

/**
 * A `ReorderRow` as the contract's `ReorderSuggestion`; figures passed through as the statement rendered them. A figure that
 * is not trusted has no cover and no suggestion (RTV-61).
 */
export function toReorderSuggestion(row: ReorderRow, trust: StockTrust): ReorderSuggestion {
  const coverState = trust.state === "trusted" ? row.cover_state : "unknown";
  return {
    storeId: row.store_id,
    storeName: row.store_name,
    storeStatus: row.store_active ? "active" : "inactive",
    productId: row.product_id,
    productName: row.product_name,
    stockingUnit: row.stocking_unit,
    sellableOnHand: row.on_hand_known ? row.sellable : null,
    inboundInTransit: row.inbound,
    onOrder: row.on_order,
    reorderLevel: row.reorder_level,
    unitsSold: row.units_sold,
    unitMismatchLines: row.mismatch_lines,
    window: { from: row.window_from, to: row.window_to },
    coveredDays: row.covered_days,
    shortHistory: row.covered_days < REORDER_WINDOW_DAYS,
    velocityPerDay: row.velocity,
    coverState,
    daysOfCover: coverState === "ok" ? row.days_of_cover : null,
    askedButUnavailable: { events: row.asked_events, quantityRequested: row.asked_quantity },
    velocityMayUnderstate: row.may_understate,
    suggestedQuantity: coverState === "unknown" ? null : row.suggested,
    trust,
  };
}

/** The covered part of each store's window; a store with no covered day has none. */
function coveredWindows(windows: readonly StoreWindowRow[]): StoreDateWindow[] {
  return windows.filter((w) => w.covered_days > 0).map((w) => ({ storeId: w.store_id, from: w.covered_from, to: w.window_to }));
}

/** The sales facts as the JSON a stock statement reads with `jsonb_to_recordset`. */
export function windowUnitsSoldJson(sold: readonly WindowUnitsSoldRow[]): string {
  return JSON.stringify(
    sold.map((f) => ({
      store_id: f.storeId,
      product_id: f.productId,
      unit: f.unit,
      sold: f.soldQuantity,
      sold_lines: f.soldLines,
      returned: f.returnedQuantity,
      returned_lines: f.returnedLines,
    })),
  );
}

/** The response's window: the span of every scoped store's window (equal to each one when they share a time zone). */
export function spanOfWindows(windows: readonly StoreWindowSpan[]): { from: string; to: string } | null {
  let from: string | null = null;
  let to: string | null = null;
  for (const w of windows) {
    if (from === null || w.window_from < from) from = w.window_from;
    if (to === null || w.window_to > to) to = w.window_to;
  }
  return from === null || to === null ? null : { from, to };
}

/** The keyset of a page's last row. */
export function keysetOf(row: ReorderRow): ReorderKeyset {
  return { stateRank: row.state_rank, coverKey: row.cover_key, storeId: row.store_id, productId: row.product_id };
}

@Injectable()
export class ConsoleReorderSuggestionsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly stores: InventoryStoreDirectory,
    @Inject(INVENTORY_SALES_HISTORY) private readonly sales: InventorySalesHistory,
    @Inject(INVENTORY_ON_ORDER) private readonly orders: InventoryOnOrder,
    private readonly trust: StockTrustService,
  ) {}

  /** consoleListReorderSuggestions — one page of the scope's reorder proposals. */
  async list(input: ReorderInput): Promise<ConsoleReorderSuggestionList> {
    const read = async (client: PoolClient): Promise<ConsoleReorderSuggestionList> => {
      const profiles = await this.scopedStores(client, input);
      const binding: ReorderCursorBinding = {
        tenantId: input.tenantId,
        storeId: input.storeId,
        targetCoverDays: input.targetCoverDays,
      };
      const after = input.cursor === null ? null : decodeReorderCursor(binding, input.cursor);
      const windows = await this.windows(client, input.tenantId, profiles);
      const span = spanOfWindows(windows) ?? spanOfWindows((await client.query<StoreWindowSpan>(UTC_WINDOW_SQL)).rows);
      if (span === null) throw new Error("reorder-suggestions: the window statement returned no row");
      const rows = profiles.length === 0 ? [] : await this.compute(client, input, profiles, windows, after);
      const asOf = await client.query<{ as_of: Date }>("SELECT now() AS as_of");
      const page = rows.slice(0, input.limit);
      const last = page.at(-1);
      const zones = new Map(profiles.map((p) => [p.id, p.timezone]));
      const judged = await this.trust.withTrust(client, input.tenantId, page, (row) => ({
        storeId: row.store_id,
        productId: row.product_id,
        timezone: zones.get(row.store_id) ?? "UTC",
      }));
      return {
        rows: judged.map(({ item, trust }) => toReorderSuggestion(item, trust)),
        nextCursor: rows.length > input.limit && last !== undefined ? encodeReorderCursor(binding, keysetOf(last)) : null,
        asOf: (asOf.rows[0]?.as_of ?? new Date()).toISOString(),
        targetCoverDays: input.targetCoverDays,
        leadTimeDays: input.leadTimeDays,
        demandChangePercent: input.demandChangePercent,
        window: span,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: await readSalesLowerStock(client, input.tenantId),
      };
    };
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, read, { oneSnapshot: true });
  }

  /**
   * RTV-54 — the list's row of one pair, on the caller's client and transaction. The same refusal for a store outside the
   * scope and for a product the store does not carry; a carried product the list omits (no sale, no stock) has a row.
   */
  async pairFigures(
    client: PoolClient,
    input: { readonly tenantId: string; readonly context: ResolvedContext; readonly storeId: string; readonly productId: string },
  ): Promise<PairFigures> {
    const [profile] = await this.scopedStores(client, input);
    const pairs = await availableStoreProducts(client, input.tenantId, [{ storeId: input.storeId, productId: input.productId }]);
    if (profile === undefined || pairs.length === 0) throw new ReorderNotFoundError();
    const windows = await this.windows(client, input.tenantId, [profile]);
    const sold = await this.sales.unitsSoldInWindows(client, input.tenantId, coveredWindows(windows), input.productId);
    const page = { tenantId: input.tenantId, targetCoverDays: REORDER_TARGET_DEFAULT, leadTimeDays: 0, demandChangePercent: 0, limit: 1 };
    const [row] = await this.figures(client, page, [profile], windows, sold, pairs, null);
    if (row === undefined) throw new Error("reorder-suggestions: the figures statement returned no row for a carried pair");
    return { row, sold, timezone: profile.timezone };
  }

  /** The live stores of the caller's scope (or `storeId` alone), checked before any figure is read. */
  private async scopedStores(client: PoolClient, input: ReorderScope): Promise<readonly DirectoryStoreProfile[]> {
    const scope = await callerStoreScope(client, this.memberships, input);
    if (input.storeId === null) return await this.stores.stockHoldingStoreProfiles(client, input.tenantId, scopeStoreIds(scope));
    if (!inStoreScope(scope, input.storeId)) throw new ReorderNotFoundError();
    const one = await this.stores.stockHoldingStoreProfiles(client, input.tenantId, [input.storeId]);
    if (one.length === 0) throw new ReorderNotFoundError();
    return one;
  }

  private async windows(client: PoolClient, tenantId: string, profiles: readonly DirectoryStoreProfile[]): Promise<StoreWindowRow[]> {
    if (profiles.length === 0) return [];
    const activation = await client.query<{ activated_at: string | null }>(ACTIVATION_SQL, [tenantId]);
    const r = await client.query<StoreWindowRow>(WINDOWS_SQL, [
      profiles.map((p) => p.id),
      profiles.map((p) => p.timezone),
      profiles.map((p) => p.createdAt),
      activation.rows[0]?.activated_at ?? null,
    ]);
    return r.rows;
  }

  private async compute(
    client: PoolClient,
    input: ReorderInput,
    profiles: readonly DirectoryStoreProfile[],
    windows: readonly StoreWindowRow[],
    after: ReorderKeyset | null,
  ): Promise<ReorderRow[]> {
    const storeIds = profiles.map((p) => p.id);
    const sold = await this.sales.unitsSoldInWindows(client, input.tenantId, coveredWindows(windows));
    const positive = await client.query<{ store_id: string; product_id: string }>(POSITIVE_ON_HAND_SQL, [input.tenantId, storeIds]);
    const candidates = new Map<string, { storeId: string; productId: string }>();
    for (const f of sold) candidates.set(pairKey(f.storeId, f.productId), { storeId: f.storeId, productId: f.productId });
    for (const p of positive.rows) candidates.set(pairKey(p.store_id, p.product_id), { storeId: p.store_id, productId: p.product_id });
    const pairs = await availableStoreProducts(client, input.tenantId, [...candidates.values()]);
    if (pairs.length === 0) return [];
    return await this.figures(client, input, profiles, windows, sold, pairs, after);
  }

  /** The computing statement over `pairs`, whose sales in the covered windows are `sold`. */
  private async figures(
    client: PoolClient,
    input: Pick<ReorderInput, "tenantId" | "limit"> & ReorderTarget,
    profiles: readonly DirectoryStoreProfile[],
    windows: readonly StoreWindowRow[],
    sold: readonly WindowUnitsSoldRow[],
    pairs: Awaited<ReturnType<typeof availableStoreProducts>>,
    after: ReorderKeyset | null,
  ): Promise<ReorderRow[]> {
    const demand = await lostProductDemandInWindows(client, input.tenantId, coveredWindows(windows));
    const inbound = await readOpenTransferQuantities(client, { storeIds: profiles.map((p) => p.id) });
    const ordered = await this.orders.openOrderQuantities(client, input.tenantId, profiles.map((p) => p.id));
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
      JSON.stringify(
        pairs.map((p) => ({ store_id: p.storeId, product_id: p.productId, product_name: p.productName, reorder_level: p.reorderLevel })),
      ),
      windowUnitsSoldJson(sold),
      JSON.stringify(demand.map((d) => ({ store_id: d.storeId, product_id: d.productId, events: d.events, quantity: d.quantityRequested }))),
      JSON.stringify(
        inbound.map((i) => ({ store_id: i.storeId, product_id: i.productId, unit: i.stockingUnit, quantity: i.inboundInTransit })),
      ),
      input.targetCoverDays,
      after?.stateRank ?? null,
      after?.coverKey ?? null,
      after?.storeId ?? null,
      after?.productId ?? null,
      input.limit + 1,
      JSON.stringify(
        ordered.map((o) => ({ store_id: o.storeId, product_id: o.productId, unit: o.stockingUnit, quantity: o.quantity })),
      ),
      input.leadTimeDays,
      input.demandChangePercent,
    ]);
    return r.rows;
  }
}
