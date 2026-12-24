/**
 * ConsoleNotSellingService — RTV-143: the runtime of `consoleListNotSellingStock` (`inventory/not-selling.yaml`): the
 * (store, product) pairs that held sellable stock when the window started, still hold it, and had no net sale in the last
 * 60 complete store-local days or today. Read only; nothing is written or suggested, and no model is involved. The
 * contract states the rules; this file applies them.
 *
 * DATA ACCESS — every read runs in ONE `runWithTenantContext` transaction (tenant RLS, `isPlatformAdmin: false`) that
 * sees one snapshot; the tenant is the session's, never the request's (§II, §XII). Each fact is read from its owning
 * module (RT-1453): stores through `INVENTORY_STORE_DIRECTORY`, net units sold through `INVENTORY_SALES_HISTORY`,
 * catalog status and lost demand through the catalog port, trust through `StockTrustService` (the reorder list's rule,
 * judged on the page only), and on-hand, arrivals and the first record from inventory's own `stock_movements`.
 * Quantities cross JavaScript as decimal strings; all arithmetic is SQL `numeric`.
 *
 * The window is NOT clamped to the sale-effects activation, unlike the reorder window: the rule reads sales, not the
 * movements they write, and the clamp would empty the list for 60 days.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext, sameSaleUnitSql } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { lostProductDemandInWindows, storeProductStatuses, type StoreProductStatus } from "../../catalog";
import { MembershipRepository, callerStoreScope, inStoreScope, scopeStoreIds, type ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { INVENTORY_SALES_HISTORY, type InventorySalesHistory, type WindowUnitsSoldRow } from "../inventory-sales-history.port";
import { INVENTORY_STORE_DIRECTORY, type DirectoryStoreProfile, type InventoryStoreDirectory } from "../inventory-store-directory.port";
import { spanOfWindows, windowUnitsSoldJson } from "../reorder-suggestions/reorder-suggestions.service";
import { readSalesLowerStock, type StockTrust } from "../stock-trust/stock-trust";
import { StockTrustService } from "../stock-trust/stock-trust.service";
import { decodeNotSellingCursor, encodeNotSellingCursor, type NotSellingCursorBinding, type NotSellingKeyset } from "./not-selling.cursor";

/** Complete store-local days without a net sale; today so far is read too, so a sale made today counts at once. */
export const NOT_SELLING_WINDOW_DAYS = 60;

interface AskedButUnavailable {
  readonly events: number;
  readonly quantityRequested: number;
}

/** One row on the wire (`NotSellingRow`). */
export interface NotSellingRow {
  readonly storeId: string;
  readonly storeName: string;
  readonly storeStatus: "active" | "inactive";
  readonly productId: string;
  readonly productName: string;
  readonly catalogStatus: StoreProductStatus["catalogStatus"];
  readonly trackingMode: StoreProductStatus["trackingMode"];
  readonly stockingUnit: string;
  readonly sellableOnHand: string;
  readonly salesState: "no_sale" | "cannot_tell";
  readonly unitsSold: string;
  readonly soldLines: number;
  readonly unitMismatchLines: number;
  readonly window: { readonly from: string; readonly to: string };
  readonly lastArrival: { readonly at: string; readonly source: "supplier" | "transfer" | "manufactured" | "manual_entry" } | null;
  readonly askedButUnavailable: AskedButUnavailable;
  readonly trust: StockTrust;
}

/** A store of the scope that has no row because it cannot be judged. */
interface StoreNotEvaluated {
  readonly storeId: string;
  readonly storeName: string;
  readonly reason: "opened_recently" | "no_sales_in_window";
}

/** `ConsoleNotSellingList`. */
export interface ConsoleNotSellingList {
  readonly rows: NotSellingRow[];
  readonly nextCursor: string | null;
  readonly asOf: string;
  readonly windowDays: number;
  readonly window: { readonly from: string; readonly to: string };
  readonly completeness: "received_only";
  readonly gaps: readonly ["terminals_may_hold_unsent_sales"];
  readonly salesLowerStock: boolean;
  readonly storesNotEvaluated: StoreNotEvaluated[];
}

/** A `store_id` outside the caller's scope, of another tenant or soft-deleted → 404. */
export class NotSellingNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "NotSellingNotFoundError";
  }
}

export interface NotSellingInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  /** Lower-case; null = every store of the scope. */
  readonly storeId: string | null;
  readonly limit: number;
  readonly cursor: string | null;
}

/** One row as `NOT_SELLING_SQL` returns it. */
export interface NotSellingDbRow {
  readonly store_id: string;
  readonly product_id: string;
  readonly stocking_unit: string;
  readonly sellable: string;
  readonly units_sold: string;
  readonly sold_lines: number;
  readonly mismatch_lines: number;
  readonly state_rank: 0 | 1;
  readonly arrived_at: Date | null;
  readonly arrived_by: "supplier" | "transfer" | "manufactured" | "manual_entry" | null;
  readonly since_key: string;
}

/** One store's window as `WINDOWS_SQL` returns it. */
interface StoreWindow {
  readonly store_id: string;
  readonly window_from: string;
  readonly window_to: string;
  /** The last business date sales are read to: the day after today, for a till whose clock is ahead. */
  readonly sales_to: string;
  /** The store was created before the window. */
  readonly old_enough: boolean;
}

/** A scoped store with its profile and window. */
interface ScopedStore extends StoreWindow {
  readonly profile: DirectoryStoreProfile;
}

/** $1 store ids, $2 time zones, $3 creation instants. The window of each store, in its own calendar. */
const WINDOWS_SQL = `
  SELECT u.store_id::text AS store_id,
         (u.today - ${NOT_SELLING_WINDOW_DAYS})::text AS window_from,
         u.today::text AS window_to,
         (u.today + 1)::text AS sales_to,
         u.created_on < u.today - ${NOT_SELLING_WINDOW_DAYS} AS old_enough
    FROM (
      SELECT s.store_id, (now() AT TIME ZONE s.tz)::date AS today, (s.created_at AT TIME ZONE s.tz)::date AS created_on
        FROM unnest($1::uuid[], $2::text[], $3::timestamptz[]) AS s(store_id, tz, created_at)
    ) u
   ORDER BY u.store_id`;

/** The window of an empty scope: the UTC calendar (no store, so no store-local one). */
const UTC_WINDOW_SQL = `
  SELECT ((now() AT TIME ZONE 'UTC')::date - ${NOT_SELLING_WINDOW_DAYS})::text AS window_from,
         (now() AT TIME ZONE 'UTC')::date::text AS window_to`;

const SOLD_IN_STOCKING_UNIT = sameSaleUnitSql("f.unit", "w.stocking_unit");

/**
 * The one computing statement. $1 tenant; $2 the evaluated stores (`store_id`, `tz`, `window_from`); $3 the sales facts
 * of their windows; $4..$7 the cursor position (all null on the first page); $8 the page size + 1.
 *
 *   - arrival: goods into sellable stock from a supplier (`purchase_receipt`, ERPNext's `erp_procurement_receipt`), a
 *     Transfer in, goods made or repacked in ERPNext, or a manual inbound entry (rows older than the event columns have no event type). An entry ERPNext
 *     cancelled and the cancelling entry (`compensates_effect_id`) are neither;
 *   - sellable_at_start: the sellable movements dated (`occurred_at`) on a store-local day before the window: a pair with
 *     none left then could not have sold in it, however its stock came back (a return, an adjustment, a status move);
 *   - first record: `created_at`, when the row was written, never `occurred_at`, which a manual entry may back-date;
 *   - sellers: the products each store sold at least one line of, for "the store sold something else";
 *   - units_sold: sold − returned in the stocking unit only, where two names for one piece are one unit (RTV-107);
 *     sold_lines counts the sale lines behind it; lines in another unit are counted apart, never summed.
 */
const NOT_SELLING_SQL = `
  WITH st AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb) AS s(store_id uuid, tz text, window_from date)
  ),
  sf AS (
    SELECT * FROM jsonb_to_recordset($3::jsonb)
      AS f(store_id uuid, product_id uuid, unit text, sold numeric, sold_lines int, returned numeric, returned_lines int)
  ),
  sellers AS (
    SELECT store_id, count(DISTINCT product_id) AS products, min(product_id::text) AS one_product
      FROM sf
     WHERE sold_lines > 0
     GROUP BY store_id
  ),
  cancelled AS (
    SELECT DISTINCT c.compensates_effect_id AS id
      FROM st
      JOIN stock_movements c ON c.tenant_id = $1::uuid AND c.store_id = st.store_id
     WHERE c.compensates_effect_id IS NOT NULL
  ),
  mv AS (
    SELECT m.store_id, m.tenant_product_ref AS product_id,
           COALESCE(sum(m.quantity) FILTER (WHERE COALESCE(m.inventory_status, 'sellable') = 'sellable'), 0)
             ::numeric(19,4) AS sellable,
           sum(m.quantity) FILTER (WHERE COALESCE(m.inventory_status, 'sellable') = 'sellable'
                                     AND (m.occurred_at AT TIME ZONE st.tz)::date < st.window_from) AS sellable_at_start,
           min(m.stocking_unit) AS stocking_unit,
           min(m.created_at) AS first_record_at,
           max(m.occurred_at) FILTER (WHERE a.source IS NOT NULL) AS arrived_at,
           (array_agg(a.source ORDER BY m.occurred_at DESC, m.id DESC) FILTER (WHERE a.source IS NOT NULL))[1] AS arrived_by
      FROM st
      JOIN stock_movements m
        ON m.tenant_id = $1::uuid AND m.store_id = st.store_id AND m.tenant_product_ref IS NOT NULL
      LEFT JOIN cancelled x ON x.id = m.id
     CROSS JOIN LATERAL (
       SELECT CASE
                WHEN x.id IS NOT NULL OR m.compensates_effect_id IS NOT NULL OR m.quantity <= 0
                  OR COALESCE(m.inventory_status, 'sellable') <> 'sellable' THEN NULL
                WHEN m.event_type IN ('purchase_receipt', 'erp_procurement_receipt') THEN 'supplier'
                WHEN m.movement_type = 'transfer_in' THEN 'transfer'
                WHEN m.event_type = 'erp_manufacturing' THEN 'manufactured'
                WHEN m.movement_type = 'inbound' AND COALESCE(m.event_type, 'adjustment') = 'adjustment' THEN 'manual_entry'
              END AS source
     ) a
     GROUP BY m.store_id, m.tenant_product_ref
  ),
  waiting AS (
    SELECT mv.*
      FROM mv
      JOIN st ON st.store_id = mv.store_id
     WHERE mv.sellable > 0 AND mv.sellable_at_start > 0
       AND (mv.first_record_at AT TIME ZONE st.tz)::date < st.window_from
       AND (mv.arrived_at IS NULL OR (mv.arrived_at AT TIME ZONE st.tz)::date < st.window_from)
       AND EXISTS (SELECT 1 FROM sellers s
                    WHERE s.store_id = mv.store_id AND (s.products > 1 OR s.one_product <> mv.product_id::text))
  ),
  sfa AS (
    SELECT w.store_id, w.product_id,
           sum(f.sold - f.returned) FILTER (WHERE ${SOLD_IN_STOCKING_UNIT}) AS units_sold,
           sum(f.sold_lines) FILTER (WHERE ${SOLD_IN_STOCKING_UNIT}) AS sold_lines,
           sum(f.sold_lines + f.returned_lines) FILTER (WHERE ${SOLD_IN_STOCKING_UNIT} IS NOT TRUE) AS mismatch_lines
      FROM waiting w
      JOIN sf f ON f.store_id = w.store_id AND f.product_id = w.product_id
     GROUP BY w.store_id, w.product_id
  ),
  rk AS (
    SELECT w.*,
           COALESCE(a.units_sold, 0) AS units_sold,
           COALESCE(a.sold_lines, 0)::int AS sold_lines,
           COALESCE(a.mismatch_lines, 0)::int AS mismatch_lines,
           CASE WHEN COALESCE(a.mismatch_lines, 0) > 0 THEN 1 ELSE 0 END AS state_rank,
           COALESCE(w.arrived_at, w.first_record_at) AS since_at
      FROM waiting w
      LEFT JOIN sfa a ON a.store_id = w.store_id AND a.product_id = w.product_id
     WHERE COALESCE(a.units_sold, 0) <= 0
  )
  SELECT rk.store_id::text AS store_id, rk.product_id::text AS product_id, rk.stocking_unit,
         rk.sellable::text AS sellable,
         round(rk.units_sold, 4)::text AS units_sold,
         rk.sold_lines, rk.mismatch_lines, rk.state_rank, rk.arrived_at, rk.arrived_by,
         to_char(rk.since_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS since_key
    FROM rk
   WHERE $4::int IS NULL
      OR (rk.state_rank, rk.since_at, rk.store_id, rk.product_id) > ($4::int, $5::timestamptz, $6::uuid, $7::uuid)
   ORDER BY rk.state_rank, rk.since_at, rk.store_id, rk.product_id
   LIMIT $8`;

const pairKey = (storeId: string, productId: string): string => `${storeId}|${productId}`;

/** A `NotSellingDbRow` with its store's and product's facts as the contract's `NotSellingRow`. */
export function toNotSellingRow(
  row: NotSellingDbRow,
  store: Pick<DirectoryStoreProfile, "name" | "isActive"> & { readonly window: { readonly from: string; readonly to: string } },
  product: Pick<StoreProductStatus, "productName" | "catalogStatus" | "trackingMode">,
  asked: AskedButUnavailable,
  trust: StockTrust,
): NotSellingRow {
  return {
    storeId: row.store_id,
    storeName: store.name,
    storeStatus: store.isActive ? "active" : "inactive",
    productId: row.product_id,
    productName: product.productName,
    catalogStatus: product.catalogStatus,
    trackingMode: product.trackingMode,
    stockingUnit: row.stocking_unit,
    sellableOnHand: row.sellable,
    salesState: row.state_rank === 0 ? "no_sale" : "cannot_tell",
    unitsSold: row.units_sold,
    soldLines: row.sold_lines,
    unitMismatchLines: row.mismatch_lines,
    window: store.window,
    lastArrival:
      row.arrived_at === null || row.arrived_by === null ? null : { at: row.arrived_at.toISOString(), source: row.arrived_by },
    askedButUnavailable: asked,
    trust,
  };
}

const windowOf = (s: StoreWindow): { from: string; to: string } => ({ from: s.window_from, to: s.window_to });

/** The stores that cannot be judged, in the order given (by id). */
function notEvaluated(stores: readonly ScopedStore[], selling: ReadonlySet<string>): StoreNotEvaluated[] {
  return stores.flatMap((s): StoreNotEvaluated[] => {
    if (s.old_enough && selling.has(s.store_id)) return [];
    const reason = s.old_enough ? "no_sales_in_window" : "opened_recently";
    return [{ storeId: s.store_id, storeName: s.profile.name, reason }];
  });
}

@Injectable()
export class ConsoleNotSellingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly directory: InventoryStoreDirectory,
    @Inject(INVENTORY_SALES_HISTORY) private readonly sales: InventorySalesHistory,
    private readonly trust: StockTrustService,
  ) {}

  /** consoleListNotSellingStock — one page. `NotSellingNotFoundError`: the store is not the caller's to read. */
  async list(input: NotSellingInput): Promise<ConsoleNotSellingList> {
    const read = async (client: PoolClient): Promise<ConsoleNotSellingList> => {
      const profiles = await this.scopedStores(client, input);
      const binding: NotSellingCursorBinding = { tenantId: input.tenantId, storeId: input.storeId };
      const after = input.cursor === null ? null : decodeNotSellingCursor(binding, input.cursor);
      const stores = await this.windows(client, profiles);
      const span = spanOfWindows(stores) ?? spanOfWindows((await client.query<StoreWindow>(UTC_WINDOW_SQL)).rows);
      if (span === null) throw new Error("not-selling: the window statement returned no row");

      const oldEnough = stores.filter((s) => s.old_enough);
      const sold =
        oldEnough.length === 0
          ? []
          : await this.sales.unitsSoldInWindows(
              client,
              input.tenantId,
              oldEnough.map((s) => ({ storeId: s.store_id, from: s.window_from, to: s.sales_to })),
            );
      const selling = new Set(sold.filter((f) => f.soldLines > 0).map((f) => f.storeId));
      const evaluated = oldEnough.filter((s) => selling.has(s.store_id));

      const found = await this.compute(client, input, evaluated, sold, after);
      const asOf = await client.query<{ as_of: Date }>("SELECT now() AS as_of");
      const page = found.slice(0, input.limit);
      const last = page.at(-1);
      return {
        rows: await this.describe(client, input.tenantId, page, evaluated),
        nextCursor:
          found.length > input.limit && last !== undefined
            ? encodeNotSellingCursor(binding, {
                stateRank: last.state_rank,
                sinceKey: last.since_key,
                storeId: last.store_id,
                productId: last.product_id,
              })
            : null,
        asOf: (asOf.rows[0]?.as_of ?? new Date()).toISOString(),
        windowDays: NOT_SELLING_WINDOW_DAYS,
        window: span,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: await readSalesLowerStock(client, input.tenantId),
        storesNotEvaluated: notEvaluated(stores, selling),
      };
    };
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, read, { oneSnapshot: true });
  }

  /** The live stores of the caller's scope (or `storeId` alone), checked before any figure is read. */
  private async scopedStores(client: PoolClient, input: NotSellingInput): Promise<readonly DirectoryStoreProfile[]> {
    const scope = await callerStoreScope(client, this.memberships, input);
    if (input.storeId === null) return await this.directory.stockHoldingStoreProfiles(client, input.tenantId, scopeStoreIds(scope));
    if (!inStoreScope(scope, input.storeId)) throw new NotSellingNotFoundError();
    const one = await this.directory.stockHoldingStoreProfiles(client, input.tenantId, [input.storeId]);
    if (one.length === 0) throw new NotSellingNotFoundError();
    return one;
  }

  private async windows(client: PoolClient, profiles: readonly DirectoryStoreProfile[]): Promise<ScopedStore[]> {
    if (profiles.length === 0) return [];
    const r = await client.query<StoreWindow>(WINDOWS_SQL, [
      profiles.map((p) => p.id),
      profiles.map((p) => p.timezone),
      profiles.map((p) => p.createdAt),
    ]);
    const byId = new Map(profiles.map((p) => [p.id, p]));
    return r.rows.map((w) => {
      const profile = byId.get(w.store_id);
      if (profile === undefined) throw new Error("not-selling: a window for a store outside the scope");
      return { ...w, profile };
    });
  }

  private async compute(
    client: PoolClient,
    input: NotSellingInput,
    evaluated: readonly ScopedStore[],
    sold: readonly WindowUnitsSoldRow[],
    after: NotSellingKeyset | null,
  ): Promise<NotSellingDbRow[]> {
    if (evaluated.length === 0) return [];
    const r = await client.query<NotSellingDbRow>(NOT_SELLING_SQL, [
      input.tenantId,
      JSON.stringify(evaluated.map((s) => ({ store_id: s.store_id, tz: s.profile.timezone, window_from: s.window_from }))),
      windowUnitsSoldJson(sold),
      after?.stateRank ?? null,
      after?.sinceKey ?? null,
      after?.storeId ?? null,
      after?.productId ?? null,
      input.limit + 1,
    ]);
    return r.rows;
  }

  /** The page's rows with their catalog facts, lost demand and trust. */
  private async describe(
    client: PoolClient,
    tenantId: string,
    page: readonly NotSellingDbRow[],
    evaluated: readonly ScopedStore[],
  ): Promise<NotSellingRow[]> {
    if (page.length === 0) return [];
    const byId = new Map(evaluated.map((s) => [s.store_id, s]));
    const storeOf = (id: string): ScopedStore => {
      const store = byId.get(id);
      if (store === undefined) throw new Error("not-selling: a row for a store that was not evaluated");
      return store;
    };
    const pairs = page.map((r) => ({ storeId: r.store_id, productId: r.product_id }));
    const statuses = await storeProductStatuses(client, tenantId, pairs);
    const products = new Map(statuses.map((s) => [pairKey(s.storeId, s.productId), s]));
    const windows = [...new Set(page.map((r) => r.store_id))].map((id) => ({ storeId: id, ...windowOf(storeOf(id)) }));
    const demand = await lostProductDemandInWindows(client, tenantId, windows);
    const asked = new Map(demand.map((d) => [pairKey(d.storeId, d.productId), d]));
    const judged = await this.trust.withTrust(client, tenantId, page, (row) => ({
      storeId: row.store_id,
      productId: row.product_id,
      timezone: storeOf(row.store_id).profile.timezone,
    }));
    return judged.map(({ item, trust }) => {
      const key = pairKey(item.store_id, item.product_id);
      const product = products.get(key);
      if (product === undefined) throw new Error("not-selling: stock of a product the catalog does not have");
      const store = storeOf(item.store_id);
      const demanded = asked.get(key);
      return toNotSellingRow(
        item,
        { name: store.profile.name, isActive: store.profile.isActive, window: windowOf(store) },
        product,
        { events: demanded?.events ?? 0, quantityRequested: demanded?.quantityRequested ?? 0 },
        trust,
      );
    });
  }
}
