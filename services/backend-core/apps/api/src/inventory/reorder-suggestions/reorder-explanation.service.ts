/**
 * ConsoleReorderExplanationService — RTV-54: the runtime of `consoleGetReorderExplanation`
 * (`inventory/reorder-suggestions.yaml`): for one product at one store, whether its recorded stock can be trusted and what
 * the records show about why it is running out. Read only, deterministic, no model.
 *
 *   - One `runWithTenantContext` transaction (tenant RLS) with explicit tenant predicates; the store scope and the
 *     non-disclosing 404 are the list's, checked before any figure is read. A product the store does not carry is the same
 *     404.
 *   - On-hand, inbound, pace and cover are the list's own row (`reorder-facts.ts`), so the two reads never compute them
 *     differently. Cover is withheld (`not_judged`) unless the stock is trusted (`stock-trust.ts`).
 *   - `movements` are the sellable movements since the first day of the 28-day window, sales, voids and returns left out
 *     (the pace covers them).
 *   - `causes` are facts that may explain a shortage, never a proven cause. Their limits are in `CAUSES_SQL` and in the
 *     contract text. All arithmetic is SQL `numeric`.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { availableStoreProducts, lostProductDemandInWindows } from "../../catalog";
import { MembershipRepository, callerStoreScope, inStoreScope } from "../../context";
import type { ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { INVENTORY_ERP_STOCK_CHANGES, type InventoryErpStockChanges } from "../inventory-erp-stock-changes.port";
import { INVENTORY_PURCHASE_DATES, type InventoryPurchaseDates } from "../inventory-purchase-dates.port";
import { INVENTORY_SALES_HISTORY, type InventorySalesHistory, type WindowUnitsSoldRow } from "../inventory-sales-history.port";
import { INVENTORY_STORE_DIRECTORY, type DirectoryStoreProfile, type InventoryStoreDirectory } from "../inventory-store-directory.port";
import {
  REORDER_WINDOW_DAYS,
  computeReorderRows,
  readReorderWindows,
  readSaleEffectsActivatedAt,
  type ReorderRow,
} from "./reorder-facts";
import { REORDER_TARGET_DEFAULT } from "./reorder-suggestions.query";
import { ReorderNotFoundError } from "./reorder-suggestions.service";
import { readStockTrust, type StockDistrustReason, type StockTrust } from "./stock-trust";

type MovementKind =
  | "supplier_receipt"
  | "supplier_return"
  | "transfer_in"
  | "transfer_out"
  | "added_by_hand"
  | "removed_by_hand"
  | "taken_off_sale"
  | "put_back_on_sale"
  | "count_correction"
  | "erpnext_change";

export type ReorderCause = "selling_faster" | "left_without_a_sale" | "no_recent_delivery";

interface PacePart {
  readonly from: string;
  readonly to: string;
  readonly days: number;
  readonly unitsSold: string;
  readonly perDay: string;
}

/** `ConsoleReorderExplanation`. */
export interface ConsoleReorderExplanation {
  readonly storeId: string;
  readonly storeName: string;
  readonly productId: string;
  readonly productName: string;
  readonly stockingUnit: string | null;
  readonly stock: {
    readonly sellableOnHand: string | null;
    readonly inboundInTransit: string;
    readonly trust: "trusted" | "not_trusted";
    readonly reason: StockDistrustReason | null;
    readonly lastCountedAt: string | null;
    readonly salesLowerStock: boolean;
  };
  readonly cover: { readonly state: "ok" | "no_recent_sales" | "not_judged"; readonly daysOfCover: string | null };
  readonly pace: {
    readonly window: { readonly from: string; readonly to: string };
    readonly coveredDays: number;
    readonly unitsSold: string;
    readonly velocityPerDay: string;
    readonly unitMismatchLines: number;
    readonly recent: PacePart | null;
    readonly earlier: PacePart | null;
  };
  readonly movements: {
    readonly since: string;
    readonly kinds: readonly { readonly kind: MovementKind; readonly quantity: string; readonly count: number }[];
    readonly lastReceived: { readonly at: string; readonly kind: MovementKind; readonly quantity: string } | null;
  };
  readonly askedButUnavailable: { readonly events: number; readonly quantityRequested: number };
  readonly causes: readonly ReorderCause[];
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly gaps: readonly ["terminals_may_hold_unsent_sales"];
}

export interface ReorderExplanationInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  /** Lower-case. */
  readonly storeId: string;
  /** Lower-case. */
  readonly productId: string;
}

/** The last complete week, compared with the three before it. */
const RECENT_DAYS = 7;
/** Each side of the comparison needs this many sale lines before "faster" says anything. */
const FASTER_MIN_LINES = 5;

/**
 * Every movement of the pair that is sellable stock and not a sale, void or return, with its kind. $1..$3 the pair. A
 * relocation inside the store is left out, and a change of status (damaged, on hold) has its own kinds: the goods neither
 * left the store nor arrived (`inventory_position_events`, RT-435).
 */
const KINDED_MOVEMENTS = `
  SELECT m.id, m.occurred_at, m.quantity,
         CASE WHEN m.origin = 'erp_external' THEN 'erpnext_change'
              WHEN m.event_type = 'purchase_receipt' THEN 'supplier_receipt'
              WHEN m.event_type = 'purchase_return' THEN 'supplier_return'
              WHEN m.movement_type IN ('transfer_in', 'transfer_out', 'count_correction') THEN m.movement_type
              WHEN pe.kind = 'status_move' AND m.quantity < 0 THEN 'taken_off_sale'
              WHEN pe.kind = 'status_move' THEN 'put_back_on_sale'
              WHEN m.quantity < 0 THEN 'removed_by_hand'
              ELSE 'added_by_hand' END AS kind
    FROM stock_movements m
    LEFT JOIN inventory_position_events pe
      ON m.event_type = 'adjustment' AND pe.tenant_id = $1::uuid AND pe.id = m.event_ref_id
   WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
     AND pe.kind IS DISTINCT FROM 'relocation'
     AND COALESCE(m.inventory_status, 'sellable') = 'sellable'
     AND COALESCE(m.event_type, '') NOT IN ('sale', 'sale_void', 'sale_return')`;

/** $4 the first store-local day, $5 the store's time zone. Kinds in a fixed order. */
const MOVEMENTS_SQL = `
  SELECT k.kind, sum(k.quantity)::numeric(19,4)::text AS quantity, count(*)::int AS count
    FROM (${KINDED_MOVEMENTS}) k
   WHERE k.occurred_at >= ($4::date)::timestamp AT TIME ZONE $5
   GROUP BY k.kind
   ORDER BY array_position(ARRAY['supplier_receipt', 'transfer_in', 'added_by_hand', 'supplier_return', 'transfer_out',
                                 'removed_by_hand', 'taken_off_sale', 'put_back_on_sale', 'count_correction',
                                 'erpnext_change'], k.kind)`;

const RECEIVED_KINDS = `('supplier_receipt', 'transfer_in', 'added_by_hand', 'erpnext_change')`;

const LAST_RECEIVED_SQL = `
  SELECT k.kind, k.occurred_at, k.quantity::numeric(19,4)::text AS quantity
    FROM (${KINDED_MOVEMENTS}) k
   WHERE k.quantity > 0 AND k.kind IN ${RECEIVED_KINDS}
   ORDER BY k.occurred_at DESC, k.id DESC
   LIMIT 1`;

/** $1 the window's last day, $2..$3 the recent and the earlier net units. */
const PACE_SQL = `
  SELECT ($1::date - ${RECENT_DAYS - 1})::text AS recent_from,
         ($1::date - ${REORDER_WINDOW_DAYS - 1})::text AS earlier_from,
         ($1::date - ${RECENT_DAYS})::text AS earlier_to,
         round($2::numeric, 4)::text AS recent_units,
         round($2::numeric / ${RECENT_DAYS}, 4)::text AS recent_per_day,
         round($3::numeric, 4)::text AS earlier_units,
         round($3::numeric / ${REORDER_WINDOW_DAYS - RECENT_DAYS}, 4)::text AS earlier_per_day`;

/**
 * The causes' tests. $6 covered days, $7..$8 recent and earlier net units, $9 whether both sides have enough lines and
 * nobody was turned away earlier, $10 the window's net units, $11 the activation, $12 the quantity on the way.
 *   - faster: the recent daily pace is at least 1.5 times the earlier one: r/7 >= 1.5 × e/21, that is 2r >= e;
 *   - left: what went out without a sale is at least a fifth of all that went out. Only when sales lowered stock for the
 *     whole window: otherwise people take sold goods off by hand, and it would read as a leak;
 *   - no delivery: something sold, nothing came in, and nothing is on the way.
 */
const CAUSES_SQL = `
  WITH w AS (
    SELECT * FROM (${KINDED_MOVEMENTS}) k WHERE k.occurred_at >= ($4::date)::timestamp AT TIME ZONE $5
  ),
  f AS (
    SELECT COALESCE(-sum(w.quantity) FILTER (WHERE w.kind IN ('transfer_out', 'supplier_return', 'removed_by_hand')), 0) AS gone,
           count(*) FILTER (WHERE w.quantity > 0 AND w.kind IN ${RECEIVED_KINDS}) AS received
      FROM w
  )
  SELECT ($6::int = ${REORDER_WINDOW_DAYS} AND $9::boolean AND $8::numeric > 0 AND 2 * $7::numeric >= $8::numeric) AS faster,
         (f.gone > 0 AND COALESCE($11::timestamptz <= ($4::date)::timestamp AT TIME ZONE $5, false)
           AND f.gone * 5 >= f.gone + GREATEST($10::numeric, 0)) AS left_without_sale,
         ($10::numeric > 0 AND f.received = 0 AND $12::numeric = 0) AS no_delivery
    FROM f`;

interface PaceSide {
  readonly units: string;
  readonly soldLines: number;
}

@Injectable()
export class ConsoleReorderExplanationService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly stores: InventoryStoreDirectory,
    @Inject(INVENTORY_SALES_HISTORY) private readonly sales: InventorySalesHistory,
    @Inject(INVENTORY_PURCHASE_DATES) private readonly purchases: InventoryPurchaseDates,
    @Inject(INVENTORY_ERP_STOCK_CHANGES) private readonly erp: InventoryErpStockChanges,
  ) {}

  /** consoleGetReorderExplanation. */
  async explain(input: ReorderExplanationInput): Promise<ConsoleReorderExplanation> {
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const store = await this.store(client, input);
      const pair = (await availableStoreProducts(client, input.tenantId, [input]))[0];
      if (pair === undefined) throw new ReorderNotFoundError();
      const windows = await readReorderWindows(client, input.tenantId, [store]);
      const row = (
        await computeReorderRows(client, this.sales, {
          tenantId: input.tenantId,
          profiles: [store],
          windows,
          targetCoverDays: REORDER_TARGET_DEFAULT,
          after: null,
          limit: 1,
          productId: input.productId,
        })
      )[0];
      const since = windows[0]?.window_from;
      if (row === undefined || since === undefined) throw new ReorderNotFoundError();
      const activatedAt = await readSaleEffectsActivatedAt(client, input.tenantId);
      const trust = await readStockTrust(
        client,
        { sales: this.sales, purchases: this.purchases, erp: this.erp },
        {
          tenantId: input.tenantId,
          storeId: store.id,
          timezone: store.timezone,
          productId: input.productId,
          trackingMode: pair.trackingMode,
          onHandKnown: row.on_hand_known,
          sellable: row.sellable,
          activatedAt,
        },
      );
      const pace = await this.pace(client, input, row);
      const facts = { store, since, activatedAt, row, pace };
      const movements = await this.movements(client, input, facts);
      const causes = await this.causes(client, input, facts);
      const asOf = await client.query<{ as_of: Date }>("SELECT clock_timestamp() AS as_of");
      return toExplanation(row, trust, activatedAt !== null, pace, movements, causes, asOf.rows[0]?.as_of ?? new Date());
    });
  }

  /** The live store, inside the caller's scope: the list's rule and refusal. */
  private async store(client: PoolClient, input: ReorderExplanationInput): Promise<DirectoryStoreProfile> {
    const scope = await callerStoreScope(client, this.memberships, input);
    if (!inStoreScope(scope, input.storeId)) throw new ReorderNotFoundError();
    const store = (await this.stores.stockHoldingStoreProfiles(client, input.tenantId, [input.storeId]))[0];
    if (store === undefined) throw new ReorderNotFoundError();
    return store;
  }

  /** The last week against the three before it, or null while the store has fewer than 28 covered days. */
  private async pace(client: PoolClient, input: ReorderExplanationInput, row: ReorderRow): Promise<Pace | null> {
    if (row.covered_days < REORDER_WINDOW_DAYS) return null;
    const days = await client.query<PaceRow>(PACE_SQL, [row.window_to, "0", "0"]);
    const d = days.rows[0]!;
    const recent = await this.netUnits(client, input, d.recent_from, row.window_to, row.stocking_unit);
    const earlier = await this.netUnits(client, input, d.earlier_from, d.earlier_to, row.stocking_unit);
    const turnedAway = await lostProductDemandInWindows(
      client,
      input.tenantId,
      [{ storeId: input.storeId, from: d.earlier_from, to: d.earlier_to }],
      input.productId,
    );
    const p = (await client.query<PaceRow>(PACE_SQL, [row.window_to, recent.units, earlier.units])).rows[0]!;
    return {
      recent: { from: p.recent_from, to: row.window_to, days: RECENT_DAYS, unitsSold: p.recent_units, perDay: p.recent_per_day },
      earlier: {
        from: p.earlier_from,
        to: p.earlier_to,
        days: REORDER_WINDOW_DAYS - RECENT_DAYS,
        unitsSold: p.earlier_units,
        perDay: p.earlier_per_day,
      },
      comparable:
        row.mismatch_lines === 0 &&
        recent.soldLines >= FASTER_MIN_LINES &&
        earlier.soldLines >= FASTER_MIN_LINES &&
        turnedAway.length === 0,
    };
  }

  /** Sold minus returned in the stocking unit; a line in another unit is left out, as in the list. */
  private async netUnits(
    client: PoolClient,
    input: ReorderExplanationInput,
    from: string,
    to: string,
    unit: string | null,
  ): Promise<PaceSide> {
    const rows = await this.sales.unitsSoldInWindows(client, input.tenantId, [{ storeId: input.storeId, from, to }], input.productId);
    const own: WindowUnitsSoldRow | undefined = rows.find((r) => r.unit === unit);
    if (own === undefined) return { units: "0", soldLines: 0 };
    const net = await client.query<{ units: string }>("SELECT ($1::numeric - $2::numeric)::text AS units", [
      own.soldQuantity,
      own.returnedQuantity,
    ]);
    return { units: net.rows[0]!.units, soldLines: own.soldLines };
  }

  private async movements(
    client: PoolClient,
    input: ReorderExplanationInput,
    facts: ExplanationFacts,
  ): Promise<ConsoleReorderExplanation["movements"]> {
    const key = [input.tenantId, input.storeId, input.productId];
    const kinds = await client.query<{ kind: MovementKind; quantity: string; count: number }>(MOVEMENTS_SQL, [
      ...key,
      facts.since,
      facts.store.timezone,
    ]);
    const last = (await client.query<{ kind: MovementKind; quantity: string; occurred_at: Date }>(LAST_RECEIVED_SQL, key)).rows[0];
    return {
      since: facts.since,
      kinds: kinds.rows,
      lastReceived: last === undefined ? null : { at: last.occurred_at.toISOString(), kind: last.kind, quantity: last.quantity },
    };
  }

  private async causes(client: PoolClient, input: ReorderExplanationInput, facts: ExplanationFacts): Promise<ReorderCause[]> {
    const { row, pace } = facts;
    const r = await client.query<{ faster: boolean; left_without_sale: boolean; no_delivery: boolean }>(CAUSES_SQL, [
      input.tenantId,
      input.storeId,
      input.productId,
      facts.since,
      facts.store.timezone,
      row.covered_days,
      pace?.recent.unitsSold ?? "0",
      pace?.earlier.unitsSold ?? "0",
      pace?.comparable ?? false,
      row.units_sold,
      facts.activatedAt,
      row.inbound,
    ]);
    const c = r.rows[0]!;
    return [
      ...(c.faster ? (["selling_faster"] as const) : []),
      ...(c.left_without_sale ? (["left_without_a_sale"] as const) : []),
      ...(c.no_delivery ? (["no_recent_delivery"] as const) : []),
    ];
  }
}

interface PaceRow {
  readonly recent_from: string;
  readonly earlier_from: string;
  readonly earlier_to: string;
  readonly recent_units: string;
  readonly recent_per_day: string;
  readonly earlier_units: string;
  readonly earlier_per_day: string;
}

interface Pace {
  readonly recent: PacePart;
  readonly earlier: PacePart;
  /** Enough sale lines on both sides, none in another unit, and nobody turned away earlier (an empty shelf would make normal sales look fast). */
  readonly comparable: boolean;
}

interface ExplanationFacts {
  readonly store: DirectoryStoreProfile;
  /** The first store-local day of the 28-day window. */
  readonly since: string;
  readonly activatedAt: string | null;
  readonly row: ReorderRow;
  readonly pace: Pace | null;
}

function toExplanation(
  row: ReorderRow,
  trust: StockTrust,
  salesLowerStock: boolean,
  pace: Pace | null,
  movements: ConsoleReorderExplanation["movements"],
  causes: readonly ReorderCause[],
  asOf: Date,
): ConsoleReorderExplanation {
  const trusted = trust.reason === null;
  // Sales in another unit are not in the pace, so a cover would be too long. A trusted on-hand is recorded and not
  // negative, so the list's `unknown` cannot occur here.
  const judged = trusted && row.mismatch_lines === 0 && row.cover_state !== "unknown" ? row.cover_state : "not_judged";
  return {
    storeId: row.store_id,
    storeName: row.store_name,
    productId: row.product_id,
    productName: row.product_name,
    stockingUnit: row.stocking_unit,
    stock: {
      sellableOnHand: row.on_hand_known ? row.sellable : null,
      inboundInTransit: row.inbound,
      trust: trusted ? "trusted" : "not_trusted",
      reason: trust.reason,
      lastCountedAt: trust.lastCountedAt,
      salesLowerStock,
    },
    cover: { state: judged, daysOfCover: judged === "ok" ? row.days_of_cover : null },
    pace: {
      window: { from: row.window_from, to: row.window_to },
      coveredDays: row.covered_days,
      unitsSold: row.units_sold,
      velocityPerDay: row.velocity,
      unitMismatchLines: row.mismatch_lines,
      recent: pace?.recent ?? null,
      earlier: pace?.earlier ?? null,
    },
    movements,
    askedButUnavailable: { events: row.asked_events, quantityRequested: row.asked_quantity },
    causes,
    asOf: asOf.toISOString(),
    completeness: "received_only",
    gaps: ["terminals_may_hold_unsent_sales"],
  };
}
