/**
 * RTV-144 — the cash differences of each store: what the received shift closes say was short or over.
 *
 * ONE statement, so every figure and `as_of` come from one database snapshot. Short and over are summed
 * apart and never netted. Money stays `numeric` in SQL and leaves as text. No user, device or shift id
 * is returned.
 *
 * The caller runs this under the tenant's own context and passes the stores the member may read.
 * Every table also carries an explicit `tenant_id` predicate.
 */
import type { PoolClient } from "pg";

/** The review limits (Egypt first). Not the cash variance approval policy. */
export const CASH_DIFFERENCE_LIMITS = {
  currencyCode: "EGP",
  perShift: "50.0000",
  repeated: { minShortCloses: 3, minShortTotal: "200.0000", days: 7 },
} as const;

/** A till silent for less than this is not called silent: activity is stamped only every few minutes. */
const SILENT_TOLERANCE = "1 hour";
/** A till is counted only if it was in use in the period, or in this many days before its end when that is longer. */
const TILL_RECENT_DAYS = 14;

interface CurrencyDifferences {
  readonly currencyCode: string;
  readonly shortTotal: string;
  readonly overTotal: string;
  readonly shortCloses: number;
  readonly overCloses: number;
  readonly countedCloses: number;
  readonly countedForcedCloses: number;
  readonly closesWithDifference: number;
  /** Null for a currency with no limit. */
  readonly closesAtOrOverLimit: number | null;
}

interface RepeatedShortage {
  readonly windowFrom: string;
  readonly windowTo: string;
  readonly shortCloses: number;
  readonly shortTotal: string;
}

export interface StoreCashDifferences {
  readonly storeRef: string;
  readonly storeName: string;
  readonly currencies: readonly CurrencyDifferences[];
  readonly repeatedShortage: RepeatedShortage | null;
  readonly uncountedForcedCloses: number;
  readonly openShifts: number;
  readonly silentTills: number;
}

interface CashDifferencesInput {
  readonly tenantId: string;
  /** null = every live store of the tenant; an empty list matches nothing. */
  readonly storeIds: readonly string[] | null;
  /** Business days in each store's time zone, inclusive. */
  readonly from: string;
  readonly to: string;
}

/**
 * $1 tenant, $2 store ids or null, $3 from, $4 to, $5 limit currency, $6 per-shift limit,
 * $7 repeated: closes, $8 repeated: total, $9 repeated: days.
 * One row, also with no store: `as_of` and `stores` (by name, then id).
 * The ±UTC windows keep each read on a slice of the `closed_at` index; the local date then decides.
 */
const CASH_DIFFERENCES_SQL = `
  WITH clk AS MATERIALIZED (SELECT clock_timestamp() AS at),
  st AS MATERIALIZED (
    SELECT s.id, s.name, s.timezone, clk.at, (clk.at AT TIME ZONE s.timezone)::date AS today
      FROM stores s CROSS JOIN clk
     WHERE s.tenant_id = $1::uuid AND ($2::uuid[] IS NULL OR s.id = ANY($2::uuid[])) AND s.deleted_at IS NULL
  )
  SELECT clk.at AS as_of, COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'storeRef', st.id,
      'storeName', st.name,
      'currencies', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'currencyCode', g.currency_code,
                 'shortTotal', g.short_total::text,
                 'overTotal', g.over_total::text,
                 'shortCloses', g.short_closes,
                 'overCloses', g.over_closes,
                 'countedCloses', g.counted_closes,
                 'countedForcedCloses', g.forced_closes,
                 'closesWithDifference', g.short_closes + g.over_closes,
                 'closesAtOrOverLimit', CASE WHEN g.currency_code = $5 THEN g.at_limit END
               ) ORDER BY g.currency_code)
          FROM (
            SELECT c.currency_code,
                   COALESCE(sum(-c.variance) FILTER (WHERE c.variance < 0), 0)::numeric(38,4) AS short_total,
                   COALESCE(sum(c.variance) FILTER (WHERE c.variance > 0), 0)::numeric(38,4) AS over_total,
                   count(*) FILTER (WHERE c.variance < 0) AS short_closes,
                   count(*) FILTER (WHERE c.variance > 0) AS over_closes,
                   count(*) AS counted_closes,
                   count(*) FILTER (WHERE c.close_kind = 'forced') AS forced_closes,
                   count(*) FILTER (WHERE abs(c.variance) >= $6::numeric) AS at_limit
              FROM shift_closes c
             WHERE c.tenant_id = $1::uuid AND c.store_id = st.id
               AND c.closed_at >= ($3::date - 1)::timestamp AT TIME ZONE 'UTC'
               AND c.closed_at < ($4::date + 2)::timestamp AT TIME ZONE 'UTC'
               AND (c.closed_at AT TIME ZONE st.timezone)::date BETWEEN $3::date AND $4::date
             GROUP BY c.currency_code
          ) g), '[]'::jsonb),
      'repeatedShortage', (
        SELECT jsonb_build_object(
                 'windowFrom', (st.today - ($9::int - 1))::text,
                 'windowTo', st.today::text,
                 'shortCloses', count(*),
                 'shortTotal', sum(-c.variance)::numeric(38,4)::text)
          FROM shift_closes c
         WHERE c.tenant_id = $1::uuid AND c.store_id = st.id AND c.currency_code = $5 AND c.variance < 0
           AND c.closed_at >= now() - make_interval(days => $9::int + 1)
           AND (c.closed_at AT TIME ZONE st.timezone)::date BETWEEN st.today - ($9::int - 1) AND st.today
        HAVING count(*) >= $7::int AND sum(-c.variance) >= $8::numeric),
      'uncountedForcedCloses', (
        SELECT count(*) FROM shift_forced_closes f
          JOIN shifts sh ON sh.tenant_id = f.tenant_id AND sh.shift_id = f.shift_id AND sh.source = 'cash_up'
         WHERE f.tenant_id = $1::uuid AND f.store_id = st.id
           AND (f.closed_at AT TIME ZONE st.timezone)::date BETWEEN $3::date AND $4::date),
      'openShifts', (
        SELECT count(*) FROM shifts sh
         WHERE sh.tenant_id = $1::uuid AND sh.store_id = st.id
           AND sh.source = 'cash_up' AND sh.lifecycle_state = 'open' AND sh.business_date <= $4::date),
      'silentTills', (
        SELECT count(*) FROM devices d
         WHERE d.tenant_id = $1::uuid AND d.store_id = st.id
           AND d.revoked_at IS NULL AND d.retired_at IS NULL
           AND d.last_seen_at < LEAST(($4::date + 1)::timestamp AT TIME ZONE st.timezone,
                                      st.at - interval '${SILENT_TOLERANCE}')
           AND d.last_seen_at >= LEAST($3::date, LEAST($4::date, st.today) - ${TILL_RECENT_DAYS})::timestamp AT TIME ZONE st.timezone)
    ) ORDER BY st.name, st.id)
      FROM st), '[]'::jsonb) AS stores
    FROM clk`;

/** Every live store of the scope, by name. `client` must be inside the tenant's context. */
export async function readCashDifferences(
  client: Pick<PoolClient, "query">,
  input: CashDifferencesInput,
): Promise<{ readonly asOf: Date; readonly stores: readonly StoreCashDifferences[] }> {
  const { currencyCode, perShift, repeated } = CASH_DIFFERENCE_LIMITS;
  const r = await client.query<{ as_of: Date; stores: StoreCashDifferences[] }>(CASH_DIFFERENCES_SQL, [
    input.tenantId,
    input.storeIds,
    input.from,
    input.to,
    currencyCode,
    perShift,
    repeated.minShortCloses,
    repeated.minShortTotal,
    repeated.days,
  ]);
  const row = r.rows[0]!;
  return { asOf: row.as_of, stores: row.stores };
}
