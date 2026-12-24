/**
 * RTV-145 — the sales, voids, returns, refunds and sale lines of one store over two adjacent
 * periods, for the console sales change. The `sales` module owns these tables, so the reader asks
 * here. Read only, on the caller's client inside its tenant transaction (RLS).
 *
 * One statement, so every figure comes from one snapshot and the totals, days and lines agree.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** One business date and currency: counted sales, voided sales, returns or legacy refunds. */
export interface StoreSalesFactRow {
  readonly kind: "sale" | "voided" | "return" | "refund";
  readonly business_date: string;
  readonly currency_code: string;
  readonly n: number;
  readonly amount: string;
}

/** The counted sales' lines of one period, currency, product (null = none) and unit. */
export interface StoreSalesLineRow {
  readonly is_current: boolean;
  readonly currency_code: string;
  readonly product_ref: string | null;
  readonly unit: string;
  readonly line_name: string;
  readonly quantity: string;
  readonly amount: string;
}

export interface StoreSalesPeriodsInput {
  readonly tenantId: string;
  readonly storeId: string;
  /** First date of the earlier period. */
  readonly from: string;
  /** Last date of the later period. */
  readonly to: string;
  /** First date of the later period. */
  readonly currentFrom: string;
  /** The store's IANA timezone, for the legacy refunds' local date. */
  readonly timezone: string;
}

/**
 * $1 tenant, $2 store, $3 first date, $4 last date, $5 first date of the later period, $6 the
 * store's timezone. A voided sale is one with a `sale_voids` record; it is counted on the SALE's
 * business date and its lines are left out. Line amounts are grouped by the LINE's currency: capture does not tie it to
 * the sale's, and two currencies are never added.
 */
const PERIODS_SQL = `
  WITH s AS MATERIALIZED (
    SELECT s.id, s.currency_code::text AS currency_code, s.pos_total, s.business_date,
           EXISTS (SELECT 1 FROM sale_voids v WHERE v.tenant_id = s.tenant_id AND v.sale_id = s.id) AS voided
      FROM sales s
     WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.business_date BETWEEN $3::date AND $4::date
  )
  SELECT CASE WHEN voided THEN 'voided' ELSE 'sale' END AS kind, business_date::text AS business_date,
         currency_code, count(*)::int AS n, sum(pos_total)::text AS amount,
         NULL::boolean AS is_current, NULL::text AS product_ref, NULL::text AS unit, NULL::text AS line_name,
         NULL::text AS quantity
    FROM s GROUP BY voided, business_date, currency_code
  UNION ALL
  SELECT 'return', r.business_date::text, r.currency_code::text, count(*)::int, sum(r.return_total)::text,
         NULL, NULL, NULL, NULL, NULL
    FROM sale_returns r
   WHERE r.tenant_id = $1::uuid AND r.store_id = $2::uuid AND r.business_date BETWEEN $3::date AND $4::date
   GROUP BY r.business_date, r.currency_code
  UNION ALL
  SELECT 'refund', g.local_date::text, g.currency_code, count(*)::int, sum(g.amount)::text,
         NULL, NULL, NULL, NULL, NULL
    FROM (SELECT f.currency_code::text AS currency_code, f.pos_refund_amount AS amount,
                 (f.refunded_at AT TIME ZONE $6::text)::date AS local_date
            FROM sale_refunds f
           WHERE f.tenant_id = $1::uuid AND f.store_id = $2::uuid
             AND f.refunded_at >= ($3::date - 1)::timestamp AT TIME ZONE 'UTC'
             AND f.refunded_at < ($4::date + 2)::timestamp AT TIME ZONE 'UTC') g
   WHERE g.local_date BETWEEN $3::date AND $4::date
   GROUP BY g.local_date, g.currency_code
  UNION ALL
  SELECT 'line', NULL, l.currency_code, 0, sum(l.line_amount)::text,
         s.business_date >= $5::date, l.tenant_product_ref::text, l.unit, max(l.line_name), sum(l.quantity)::text
    FROM s
    -- LATERAL with OFFSET 0 reads each sale's lines by sale id. A plain join let the planner read
    -- every line the store ever sold, so the cost grew with the shop's age, not with the period.
   CROSS JOIN LATERAL (
     SELECT x.tenant_product_ref, x.unit, x.line_name, x.line_amount, x.quantity, x.currency_code::text AS currency_code
       FROM sale_lines x
      WHERE x.sale_id = s.id AND x.tenant_id = $1::uuid AND x.store_id = $2::uuid
     OFFSET 0
   ) l
   WHERE NOT s.voided
   GROUP BY s.business_date >= $5::date, l.currency_code, l.tenant_product_ref, l.unit`;

export async function readStoreSalesPeriods(
  client: Queryable,
  input: StoreSalesPeriodsInput,
): Promise<{ facts: StoreSalesFactRow[]; lines: StoreSalesLineRow[] }> {
  const r = await client.query<(StoreSalesFactRow & StoreSalesLineRow) | { kind: "line" }>(PERIODS_SQL, [
    input.tenantId,
    input.storeId,
    input.from,
    input.to,
    input.currentFrom,
    input.timezone,
  ]);
  return {
    facts: r.rows.filter((row) => row.kind !== "line") as StoreSalesFactRow[],
    lines: r.rows.filter((row) => row.kind === "line") as unknown as StoreSalesLineRow[],
  };
}

/** The business date of the store's first received sale, or null with none. */
export async function firstSaleDate(client: Queryable, tenantId: string, storeId: string): Promise<string | null> {
  const r = await client.query<{ business_date: string }>(
    `SELECT business_date::text AS business_date FROM sales
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid
      ORDER BY business_date LIMIT 1`,
    [tenantId, storeId],
  );
  return r.rows[0]?.business_date ?? null;
}
