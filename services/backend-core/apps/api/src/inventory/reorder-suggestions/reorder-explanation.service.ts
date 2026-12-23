/**
 * ReorderExplanationService — RTV-54: the runtime of `consoleGetReorderExplanation` (`inventory/reorder-suggestions.yaml`).
 * For one product at one store: whether its recorded stock can be trusted, days of cover only when it can, and what the
 * records show about why it is running out. Read only; no model is involved.
 *
 * Everything runs in ONE `runWithTenantContext` transaction (tenant RLS, `isPlatformAdmin: false`) that sees one snapshot,
 * so the figure and its trust are of the same moment. Every quantity crosses JavaScript as a decimal string:
 *   - the pair's figures, the store scope and the 404 are the list's own (`ConsoleReorderSuggestionsService.pairFigures`);
 *   - trust is `readStockTrust` (`inventory/stock-trust`), the one place that decides it;
 *   - pace, movements, last delivery and causes are computed by ONE statement in SQL `numeric` (`RECORDS_SQL`).
 *
 * A figure that is not trusted has no days of cover (`coverState` `unknown`). The causes are given either way: they are
 * facts of the records, not of the figure.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import { Inject, Injectable } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import type { ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { INVENTORY_OPEN_QUARANTINE, type InventoryOpenQuarantine } from "../count-open-quarantine.port";
import { INVENTORY_ERP_STOCK_GAPS, type InventoryErpStockGaps } from "../inventory-erp-stock-gaps.port";
import { INVENTORY_PURCHASE_DATES, type InventoryPurchaseDates } from "../inventory-purchase-dates.port";
import { INVENTORY_SALES_HISTORY, type InventorySalesHistory, type WindowUnitsSoldRow } from "../inventory-sales-history.port";
import { readStockTrust, type StockPair, type StockTrust } from "../stock-trust/stock-trust";
import {
  ConsoleReorderSuggestionsService,
  REORDER_WINDOW_DAYS,
  toReorderSuggestion,
  type PairFigures,
  type ReorderSuggestion,
} from "./reorder-suggestions.service";

type MovementKind =
  | "sold"
  | "customer_returns"
  | "delivered"
  | "returned_to_supplier"
  | "transferred_in"
  | "transferred_out"
  | "count_corrections"
  | "other";

type CauseCode =
  | "selling_faster"
  | "transferred_out"
  | "returned_to_supplier"
  | "corrected_down"
  | "sold_more_than_received"
  | "no_delivery";

interface PacePart {
  readonly unitsSold: string;
  readonly velocityPerDay: string;
}

/** What the pair's records show, as `RECORDS_SQL` builds it. */
interface PairRecords {
  readonly paceChange: { readonly last7Days: PacePart; readonly previous21Days: PacePart } | null;
  readonly movements: readonly { readonly kind: MovementKind; readonly quantity: string; readonly count: number }[];
  readonly lastDelivery: { readonly at: string; readonly quantity: string; readonly source: "supplier" | "transfer" } | null;
  readonly causes: readonly { readonly code: CauseCode; readonly quantity: string | null }[];
}

/** `ReorderExplanation` on the wire. */
export interface ReorderExplanation
  extends Omit<ReorderSuggestion, "shortHistory" | "suggestedQuantity">, PairRecords {
  readonly trust: StockTrust;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly gaps: readonly ["terminals_may_hold_unsent_sales"];
}

interface ReorderExplanationInput extends StockPair {
  readonly context: ResolvedContext;
}

/** The recent part of the window that the pace is compared on. */
const RECENT_DAYS = 7;

interface RecordsRow {
  readonly pace_change: PairRecords["paceChange"];
  readonly movements: PairRecords["movements"];
  readonly delivered_at: Date | null;
  readonly delivered_quantity: string | null;
  readonly delivered_by: "supplier" | "transfer" | null;
  readonly causes: PairRecords["causes"];
}

/**
 * $1 tenant, $2 store, $3 product; $4 the store's time zone, $5..$6 its covered window (empty when `from` is after `to`), $7 the
 * covered days; $8 the pair's stocking unit; $9 the sold units of the window (`recent` false) and of its last 7 days
 * (`recent` true) as JSON; $10 whether sales lower stock.
 *
 *   - Units: sold minus returned in the stocking unit only, as the list.
 *   - Pace: 1.5 times the earlier rate is `recent / 7 >= 1.5 × earlier / 21`, so `2 × recent >= earlier`; the extra units
 *     `recent − earlier / 3` are at least 3 when `3 × recent − earlier >= 9`. No quotient is compared. An earlier part with
 *     more returns than sales counts as none sold.
 *   - Movements: `sellable` ones (no status = `sellable`) whose store-local day is in the covered window.
 *   - Received: deliveries, Transfers in, and what any other entry added.
 *   - Last delivery: of any age, one event's quantity at one moment. It and "any other entry" skip what ERPNext cancelled later.
 */
const RECORDS_SQL = `
  WITH units AS (
    SELECT COALESCE(sum(f.sold - f.returned) FILTER (WHERE NOT f.recent), 0) AS total,
           COALESCE(sum(f.sold - f.returned) FILTER (WHERE f.recent), 0) AS recent
      FROM jsonb_to_recordset($9::jsonb) AS f(recent boolean, unit text, sold numeric, returned numeric)
     WHERE f.unit = $8::text
  ),
  pace AS (
    SELECT total, recent, total - recent AS earlier, GREATEST(total - recent, 0) AS earlier_sold FROM units
  ),
  mv AS (
    SELECT m.id, m.quantity, m.occurred_at, COALESCE(m.event_ref_id, m.transfer_group_id, m.id) AS event_id,
           CASE WHEN m.event_type = 'sale' THEN 'sold'
                WHEN m.event_type IN ('sale_void', 'sale_return') THEN 'customer_returns'
                WHEN m.event_type IN ('purchase_receipt', 'erp_procurement_receipt') THEN 'delivered'
                WHEN m.event_type = 'purchase_return' THEN 'returned_to_supplier'
                WHEN m.movement_type = 'transfer_in' THEN 'transferred_in'
                WHEN m.movement_type = 'transfer_out' THEN 'transferred_out'
                WHEN m.movement_type = 'count_correction' THEN 'count_corrections'
                ELSE 'other' END AS kind
      FROM stock_movements m
     WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
       AND COALESCE(m.inventory_status, 'sellable') = 'sellable'
  ),
  cancelled AS (
    SELECT c.compensates_effect_id AS id
      FROM stock_movements c
     WHERE c.tenant_id = $1::uuid AND c.store_id = $2::uuid AND c.tenant_product_ref = $3::uuid AND c.compensates_effect_id IS NOT NULL
  ),
  in_window AS (
    SELECT mv.* FROM mv WHERE (mv.occurred_at AT TIME ZONE $4::text)::date BETWEEN $5::date AND $6::date
  ),
  kinds AS (
    SELECT mv.kind, sum(mv.quantity) AS quantity, count(*)::int AS moves
      FROM in_window mv
     GROUP BY mv.kind
  ),
  flow AS (
    SELECT COALESCE(sum(quantity) FILTER (WHERE kind IN ('delivered', 'transferred_in')), 0)
             + COALESCE((SELECT sum(a.quantity) FROM in_window a
                          WHERE a.kind = 'other' AND a.quantity > 0 AND NOT EXISTS (SELECT 1 FROM cancelled c WHERE c.id = a.id)), 0)
             AS received,
           -COALESCE(sum(quantity) FILTER (WHERE kind = 'transferred_out'), 0) AS transferred_out,
           -COALESCE(sum(quantity) FILTER (WHERE kind = 'returned_to_supplier'), 0) AS returned,
           -COALESCE(sum(quantity) FILTER (WHERE kind = 'count_corrections'), 0) AS corrected
      FROM kinds
  ),
  delivery AS (
    SELECT mv.occurred_at AS at, sum(mv.quantity) AS quantity,
           CASE mv.kind WHEN 'delivered' THEN 'supplier' ELSE 'transfer' END AS source
      FROM mv
     WHERE mv.kind IN ('delivered', 'transferred_in')
       AND NOT EXISTS (SELECT 1 FROM cancelled c WHERE c.id = mv.id)
     GROUP BY mv.occurred_at, mv.event_id, mv.kind
    HAVING sum(mv.quantity) > 0
     ORDER BY mv.occurred_at DESC, mv.event_id DESC
     LIMIT 1
  ),
  causes AS (
    SELECT c.ord, c.code, c.quantity
      FROM pace CROSS JOIN flow
     CROSS JOIN LATERAL (VALUES
       (1, 'selling_faster', pace.recent - pace.earlier_sold / 3,
        $7::int = ${REORDER_WINDOW_DAYS} AND 2 * pace.recent >= pace.earlier_sold AND 3 * pace.recent - pace.earlier_sold >= 9),
       (2, 'transferred_out', flow.transferred_out, flow.transferred_out > 0),
       (3, 'returned_to_supplier', flow.returned, flow.returned > 0),
       (4, 'corrected_down', flow.corrected, flow.corrected > 0 AND $10::boolean),
       (5, 'sold_more_than_received', pace.total - flow.received, flow.received > 0 AND pace.total > flow.received),
       (6, 'no_delivery', NULL::numeric, flow.received <= 0 AND pace.total > 0)
     ) AS c(ord, code, quantity, applies)
     WHERE c.applies
  )
  SELECT CASE WHEN $7::int = ${REORDER_WINDOW_DAYS} THEN jsonb_build_object(
           'last7Days', jsonb_build_object('unitsSold', round(pace.recent, 4)::text,
                                           'velocityPerDay', round(pace.recent / ${RECENT_DAYS}, 4)::text),
           'previous21Days', jsonb_build_object('unitsSold', round(pace.earlier, 4)::text,
                                                'velocityPerDay', round(pace.earlier / ${REORDER_WINDOW_DAYS - RECENT_DAYS}, 4)::text)
         ) END AS pace_change,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', k.kind, 'quantity', round(k.quantity, 4)::text, 'count', k.moves)
                                    ORDER BY array_position(ARRAY['sold', 'customer_returns', 'delivered', 'returned_to_supplier',
                                                                  'transferred_in', 'transferred_out', 'count_corrections', 'other'],
                                                            k.kind))
                     FROM kinds k), '[]'::jsonb) AS movements,
         delivery.at AS delivered_at, round(delivery.quantity, 4)::text AS delivered_quantity, delivery.source AS delivered_by,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('code', c.code, 'quantity', round(c.quantity, 4)::text)
                                    ORDER BY c.quantity DESC NULLS LAST, c.ord)
                     FROM causes c), '[]'::jsonb) AS causes
    FROM pace LEFT JOIN delivery ON true`;

const soldFacts = (rows: readonly WindowUnitsSoldRow[], recent: boolean) =>
  rows.map((f) => ({ recent, unit: f.unit, sold: f.soldQuantity, returned: f.returnedQuantity }));

/** `days` whole days before `date` (`YYYY-MM-DD`). */
function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

@Injectable()
export class ReorderExplanationService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly suggestions: ConsoleReorderSuggestionsService,
    @Inject(INVENTORY_SALES_HISTORY) private readonly sales: InventorySalesHistory,
    @Inject(INVENTORY_OPEN_QUARANTINE) private readonly quarantine: InventoryOpenQuarantine,
    @Inject(INVENTORY_ERP_STOCK_GAPS) private readonly erpGaps: InventoryErpStockGaps,
    @Inject(INVENTORY_PURCHASE_DATES) private readonly purchaseDates: InventoryPurchaseDates,
  ) {}

  /** consoleGetReorderExplanation. `ReorderNotFoundError`: the store or the product is not the caller's to read. */
  async explain(input: ReorderExplanationInput): Promise<ReorderExplanation> {
    const read = async (client: PoolClient): Promise<ReorderExplanation> => {
      const figures = await this.suggestions.pairFigures(client, input);
      const ports = { sales: this.sales, quarantine: this.quarantine, erpGaps: this.erpGaps, purchaseDates: this.purchaseDates };
      const trust = await readStockTrust(client, ports, { ...input, timezone: figures.timezone });
      const records = await this.records(client, input, figures, trust.salesLowerStock);
      const asOf = await client.query<{ as_of: Date }>("SELECT now() AS as_of");
      const { shortHistory: _short, suggestedQuantity: _suggested, ...row } = toReorderSuggestion(figures.row);
      return {
        ...row,
        ...(trust.state === "trusted" ? {} : { coverState: "unknown" as const, daysOfCover: null }),
        trust,
        ...records,
        asOf: (asOf.rows[0]?.as_of ?? new Date()).toISOString(),
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
      };
    };
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, read, { oneSnapshot: true });
  }

  private async records(client: PoolClient, pair: StockPair, figures: PairFigures, salesLowerStock: boolean): Promise<PairRecords> {
    const { row, sold, timezone } = figures;
    const recentWindow = { storeId: pair.storeId, from: daysBefore(row.window_to, RECENT_DAYS - 1), to: row.window_to };
    const recent =
      row.covered_days === REORDER_WINDOW_DAYS
        ? await this.sales.unitsSoldInWindows(client, pair.tenantId, [recentWindow], pair.productId)
        : [];
    const r = await client.query<RecordsRow>(RECORDS_SQL, [
      pair.tenantId,
      pair.storeId,
      pair.productId,
      timezone,
      row.window_from,
      row.window_to,
      row.covered_days,
      row.stocking_unit,
      JSON.stringify([...soldFacts(sold, false), ...soldFacts(recent, true)]),
      salesLowerStock,
    ]);
    const facts = r.rows[0];
    if (facts === undefined) throw new Error("reorder-explanation: the records statement returned no row");
    const { delivered_at: at, delivered_quantity: quantity, delivered_by: source } = facts;
    return {
      paceChange: facts.pace_change,
      movements: facts.movements,
      lastDelivery: at === null || quantity === null || source === null ? null : { at: at.toISOString(), quantity, source },
      causes: facts.causes,
    };
  }
}
