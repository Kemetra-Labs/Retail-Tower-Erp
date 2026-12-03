/**
 * RT-1695 — the SQL of the lost-demand record (`lost_demand_events`, 0151). Every function runs on the caller's
 * client inside `runWithTenantContext`, with `app.current_store` already set: the 0151 policies confine the reads to
 * the tenant and the store sentinel, and the INSERT to the pinned store. Raw parameterised SQL; every statement also
 * carries the explicit tenant (and store) predicate.
 */
import type { PoolClient } from "pg";

import type { LostDemandItemKind, LostDemandReason, SummaryGroup } from "./lost-demand.dto";
import type { SummaryGroupRow } from "./lost-demand.summary";

type Queryable = Pick<PoolClient, "query">;

/** A recorded event, as the capture answers it (no barcode, description, terminal or operator). */
export interface LostDemandEventRow {
  readonly id: string;
  readonly client_event_id: string;
  readonly store_id: string;
  readonly reason: LostDemandReason;
  readonly item_kind: LostDemandItemKind;
  readonly product_id: string | null;
  readonly quantity_requested: number;
  readonly business_day: string;
  readonly captured_at: Date;
  readonly received_at: Date;
  readonly source: "cashier_manual";
}

export interface NewLostDemandEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly storeId: string;
  readonly clientEventId: string;
  readonly terminalId: string;
  readonly operatorId: string;
  readonly reason: LostDemandReason;
  readonly itemKind: LostDemandItemKind;
  readonly productId: string | null;
  readonly barcode: string | null;
  readonly description: string | null;
  readonly quantityRequested: number;
  readonly businessDay: string;
  readonly capturedAt: string;
}

const EVENT_COLUMNS = `id, client_event_id, store_id, reason, item_kind, product_id, quantity_requested,
  business_day::text AS business_day, captured_at, received_at, source`;

/** The event recorded under `clientEventId` at the store, or null. */
export async function findEvent(
  client: Queryable,
  key: { readonly tenantId: string; readonly storeId: string; readonly clientEventId: string },
): Promise<LostDemandEventRow | null> {
  const r = await client.query<LostDemandEventRow>(
    `SELECT ${EVENT_COLUMNS} FROM lost_demand_events
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND client_event_id = $3::uuid`,
    [key.tenantId, key.storeId, key.clientEventId],
  );
  return r.rows[0] ?? null;
}

/**
 * The events already accepted at the store for `businessDay`, counted under a transaction-scoped advisory lock on
 * (tenant, store, day), so two concurrent captures cannot both pass the daily cap.
 */
export async function lockAndCountDay(
  client: Queryable,
  day: { readonly tenantId: string; readonly storeId: string; readonly businessDay: string },
): Promise<number> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `lost_demand_day:${day.tenantId}:${day.storeId}:${day.businessDay}`,
  ]);
  const r = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM lost_demand_events
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND business_day = $3::date`,
    [day.tenantId, day.storeId, day.businessDay],
  );
  return r.rows[0]?.n ?? 0;
}

/** Insert the event; null when (tenant, store, client_event_id) already holds one (a concurrent first write). */
export async function insertEvent(client: Queryable, e: NewLostDemandEvent): Promise<LostDemandEventRow | null> {
  const r = await client.query<LostDemandEventRow>(
    `INSERT INTO lost_demand_events
       (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind,
        product_id, barcode, description, quantity_requested, business_day, captured_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::date, $14::timestamptz)
     ON CONFLICT (tenant_id, store_id, client_event_id) DO NOTHING
     RETURNING ${EVENT_COLUMNS}`,
    [
      e.id,
      e.tenantId,
      e.storeId,
      e.clientEventId,
      e.terminalId,
      e.operatorId,
      e.reason,
      e.itemKind,
      e.productId,
      e.barcode,
      e.description,
      e.quantityRequested,
      e.businessDay,
      e.capturedAt,
    ],
  );
  return r.rows[0] ?? null;
}

/** The group key of each `group_by`, as (`k_kind`, `k_value`). Fixed SQL: no request value reaches it. */
const GROUP_KEY_SQL: Readonly<Record<SummaryGroup, string>> = {
  item: "item_kind, COALESCE(product_id::text, barcode, lower(description))",
  reason: "NULL::text, reason",
  store: "NULL::text, store_id::text",
  day: "NULL::text, business_day::text",
};

const GROUP_ORDER_SQL: Readonly<Record<SummaryGroup, string>> = {
  item: "events DESC, quantity DESC, k_kind, k_value",
  reason: "events DESC, quantity DESC, k_value",
  store: "events DESC, quantity DESC, k_value",
  day: "k_value",
};

/**
 * $1 tenant, $2 from, $3 to, $4 store ids (null = the RLS store sentinel alone), $5 reason (null = any), $6 row
 * limit. ONE statement, so the totals and the groups come from one snapshot: the first row (`part` 0) is the totals
 * (with the distinct stores), then the groups (`part` 1) in wire order (`ord`).
 */
function summarySql(groupBy: SummaryGroup): string {
  const order = GROUP_ORDER_SQL[groupBy];
  return `
  WITH ev (k_kind, k_value, store_id, business_day, quantity_requested) AS MATERIALIZED (
    SELECT ${GROUP_KEY_SQL[groupBy]}, store_id, business_day, quantity_requested
      FROM lost_demand_events
     WHERE tenant_id = $1::uuid AND business_day BETWEEN $2::date AND $3::date
       AND ($4::uuid[] IS NULL OR store_id = ANY($4::uuid[]))
       AND ($5::text IS NULL OR reason = $5::text)
  ),
  grp AS (
    SELECT k_kind, k_value, count(*) AS events, sum(quantity_requested) AS quantity,
           min(business_day)::text AS first_day, max(business_day)::text AS last_day
      FROM ev
     GROUP BY k_kind, k_value
     ORDER BY ${order}
     LIMIT $6
  )
  SELECT part, k_kind, k_value, events, quantity, first_day, last_day, stores FROM (
    SELECT 0 AS part, 0::bigint AS ord, NULL::text AS k_kind, 'total' AS k_value, count(*)::text AS events,
           COALESCE(sum(quantity_requested), 0)::text AS quantity, NULL::text AS first_day, NULL::text AS last_day,
           count(DISTINCT store_id)::text AS stores
      FROM ev
    UNION ALL
    SELECT 1, row_number() OVER (ORDER BY ${order}), k_kind, k_value, events::text, quantity::text, first_day, last_day,
           NULL::text
      FROM grp
  ) AS out
  ORDER BY part, ord`;
}

export interface SummaryRead {
  /** `stores`: the distinct stores that hold a matching event. */
  readonly totals: { readonly events: string; readonly quantity: string; readonly stores: string };
  readonly groups: SummaryGroupRow[];
}

/** The totals and up to `rowLimit` groups of the matching events. */
export async function readSummary(
  client: Queryable,
  input: {
    readonly tenantId: string;
    readonly from: string;
    readonly to: string;
    readonly storeIds: readonly string[] | null;
    readonly reason: LostDemandReason | null;
    readonly groupBy: SummaryGroup;
    readonly rowLimit: number;
  },
): Promise<SummaryRead> {
  const r = await client.query<SummaryGroupRow & { readonly part: number; readonly stores: string | null }>(summarySql(input.groupBy), [
    input.tenantId,
    input.from,
    input.to,
    input.storeIds,
    input.reason,
    input.rowLimit,
  ]);
  const [total, ...groups] = r.rows;
  const totals = { events: total?.events ?? "0", quantity: total?.quantity ?? "0", stores: total?.stores ?? "0" };
  return { totals, groups };
}
