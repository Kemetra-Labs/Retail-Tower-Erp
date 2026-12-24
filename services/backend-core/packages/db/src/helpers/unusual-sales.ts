/**
 * RTV-82 — a store's last full business day against the same weekday in past weeks.
 *
 * One read and one fixed rule, shared by the API (Today) and the worker (the morning summary email),
 * so both say the same thing. No model, no forecast.
 *
 * The day judged is the store's local date before `at`. It is compared with the same weekday in the
 * previous `UNUSUAL_WEEKS` weeks, counting only weeks since the store's first received sale. A week in
 * that span with no sale counts as zero. Under `UNUSUAL_MIN_WEEKS` weeks the store is not judged.
 *
 *   sales_below      under every compared week AND at most 70% of their median
 *   sales_above      over every compared week AND at least 150% of their median
 *   reversals_above  voids + returns: at least 3, over every compared week AND at least twice the median
 *
 * Sales are the received sales of the day that have not been voided, per currency (never converted or
 * added across currencies). Money is exact: `numeric(19,4)` text in, BigInt ten-thousandths inside.
 *
 * The caller runs this under the tenant's own context and passes the stores the member may read.
 * Every table also carries an explicit `tenant_id` predicate.
 */
import type { PoolClient } from "pg";

export const UNUSUAL_WEEKS = 8;
export const UNUSUAL_MIN_WEEKS = 4;
/** A till is named only if it was in use in this many days before the judged day. */
const TILL_RECENT_DAYS = 14;
const REVERSALS_MIN = 3;

export type UnusualKind = "sales_below" | "sales_above" | "reversals_above";

/** One compared week: the day and its figure (a decimal for sales, a whole number for reversals). */
interface WeekValue {
  readonly businessDate: string;
  readonly value: string;
}

export interface UnusualFinding {
  readonly kind: UnusualKind;
  /** The currency of a sales figure; null for voids and returns. */
  readonly currencyCode: string | null;
  readonly value: string;
  /** The median of the compared weeks. */
  readonly usual: string;
  readonly low: string;
  readonly high: string;
  /** Newest first. */
  readonly weeks: readonly WeekValue[];
}

export interface CurrencyDay {
  readonly currencyCode: string;
  readonly total: string;
  /** Null when the store is not judged. */
  readonly usual: string | null;
}

export interface StoreDay {
  readonly storeId: string;
  readonly storeName: string;
  readonly timezone: string;
  readonly businessDate: string;
  readonly weeksCompared: number;
  readonly judged: boolean;
  /** A till used lately has not been heard from since the day ended: sales may still be unsent. */
  readonly mayBeIncomplete: boolean;
  readonly sales: readonly CurrencyDay[];
  readonly findings: readonly UnusualFinding[];
}

interface UnusualSalesInput {
  readonly tenantId: string;
  /** null = every active store of the tenant; an empty list matches nothing. */
  readonly storeIds: readonly string[] | null;
  readonly at: Date;
}

interface StoreRow {
  readonly store_id: string;
  readonly store_name: string;
  readonly timezone: string;
  readonly day: string;
  readonly first_date: string | null;
  readonly may_be_incomplete: boolean;
}

interface FactRow {
  readonly store_id: string;
  readonly business_date: string;
  readonly kind: "sale" | "reversal";
  readonly currency_code: string | null;
  readonly amount: string | null;
  readonly n: number;
}

/** $1 tenant, $2 store ids or null, $3 the instant. */
const STORE_DAYS = `
  SELECT id, name, timezone, (($3::timestamptz) AT TIME ZONE timezone)::date - 1 AS day
    FROM stores
   WHERE tenant_id = $1::uuid AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
     AND deleted_at IS NULL AND is_active`;

const STORES_SQL = `
  WITH st AS (${STORE_DAYS})
  SELECT st.id::text AS store_id, st.name AS store_name, st.timezone AS timezone, st.day::text AS day,
         (SELECT s.business_date::text FROM sales s
           WHERE s.tenant_id = $1::uuid AND s.store_id = st.id
           ORDER BY s.business_date LIMIT 1) AS first_date,
         EXISTS (SELECT 1 FROM devices d
                  WHERE d.tenant_id = $1::uuid AND d.store_id = st.id
                    AND d.revoked_at IS NULL AND d.retired_at IS NULL
                    AND d.last_seen_at < ((st.day + 1)::timestamp AT TIME ZONE st.timezone)
                    AND d.last_seen_at >= ((st.day - ${TILL_RECENT_DAYS})::timestamp AT TIME ZONE st.timezone)
         ) AS may_be_incomplete
    FROM st
   ORDER BY st.name, st.id`;

const FACTS_SQL = `
  WITH st AS (${STORE_DAYS}),
  d AS (
    SELECT st.id AS store_id, st.day - 7 * k AS date
      FROM st CROSS JOIN generate_series(0, ${UNUSUAL_WEEKS}) AS k
  )
  SELECT d.store_id::text AS store_id, d.date::text AS business_date, 'sale' AS kind,
         s.currency_code::text AS currency_code, sum(s.pos_total)::text AS amount, count(*)::int AS n
    FROM d
    JOIN sales s ON s.tenant_id = $1::uuid AND s.store_id = d.store_id AND s.business_date = d.date
   WHERE NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.tenant_id = s.tenant_id AND v.sale_id = s.id)
   GROUP BY d.store_id, d.date, s.currency_code
  UNION ALL
  SELECT d.store_id::text, d.date::text, 'reversal', NULL, NULL, count(*)::int
    FROM d
    JOIN sale_voids v ON v.tenant_id = $1::uuid AND v.store_id = d.store_id AND v.business_date = d.date
   GROUP BY d.store_id, d.date
  UNION ALL
  SELECT d.store_id::text, d.date::text, 'reversal', NULL, NULL, count(*)::int
    FROM d
    JOIN sale_returns r ON r.tenant_id = $1::uuid AND r.store_id = d.store_id AND r.business_date = d.date
   GROUP BY d.store_id, d.date`;

const SCALE = 10_000n;

/** `numeric(19,4)` text → ten-thousandths. */
export function toUnits(text: string): bigint {
  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = (negative ? text.slice(1) : text).split(".");
  const units = BigInt(whole) * SCALE + BigInt(fraction.padEnd(4, "0").slice(0, 4));
  return negative ? -units : units;
}

export function fromUnits(units: bigint): string {
  const abs = units < 0n ? -units : units;
  return `${units < 0n ? "-" : ""}${abs / SCALE}.${(abs % SCALE).toString().padStart(4, "0")}`;
}

/** The sum of the two middle values (the same one twice for an odd count): exactly twice the median. */
function twiceMedian(values: readonly bigint[]): bigint {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const upper = sorted.length >> 1;
  const lower = (sorted.length - 1) >> 1;
  return sorted[lower]! + sorted[upper]!;
}

const min = (v: readonly bigint[]): bigint => v.reduce((a, b) => (b < a ? b : a));
const max = (v: readonly bigint[]): bigint => v.reduce((a, b) => (b > a ? b : a));

/** `values` are in ten-thousandths, the compared weeks only. */
export function judgeSales(value: bigint, values: readonly bigint[]): "sales_below" | "sales_above" | null {
  const twice = twiceMedian(values);
  if (twice <= 0n) return null;
  if (value < min(values) && value * 20n <= twice * 7n) return "sales_below";
  if (value > max(values) && value * 4n >= twice * 3n) return "sales_above";
  return null;
}

/** `count` and `values` are whole numbers. */
export function judgeReversals(count: bigint, values: readonly bigint[]): boolean {
  return count >= BigInt(REVERSALS_MIN) && count > max(values) && count >= twiceMedian(values);
}

function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/** The compared weeks' dates, newest first: only those since the store's first sale. */
function comparedDates(day: string, firstDate: string | null): string[] {
  if (firstDate === null) return [];
  return Array.from({ length: UNUSUAL_WEEKS }, (_, i) => daysBefore(day, 7 * (i + 1))).filter((d) => d >= firstDate);
}

interface Series {
  readonly value: bigint;
  readonly past: readonly bigint[];
}

function finding(
  kind: UnusualKind,
  currencyCode: string | null,
  series: Series,
  dates: readonly string[],
  format: (v: bigint) => string,
): UnusualFinding {
  const twice = twiceMedian(series.past);
  return {
    kind,
    currencyCode,
    value: format(series.value),
    usual: currencyCode === null ? String(Number(twice) / 2) : fromUnits(twice / 2n),
    low: format(min(series.past)),
    high: format(max(series.past)),
    weeks: series.past.map((v, i) => ({ businessDate: dates[i]!, value: format(v) })),
  };
}

export function assembleStoreDay(store: StoreRow, facts: readonly FactRow[]): StoreDay {
  const dates = comparedDates(store.day, store.first_date);
  const judged = dates.length >= UNUSUAL_MIN_WEEKS;
  const mine = facts.filter((f) => f.store_id === store.store_id);
  const currencies = [...new Set(mine.flatMap((f) => (f.currency_code === null ? [] : [f.currency_code])))].sort();

  const findings: UnusualFinding[] = [];
  const sales: CurrencyDay[] = currencies.map((currencyCode) => {
    const byDate = new Map(
      mine.filter((f) => f.currency_code === currencyCode).map((f) => [f.business_date, toUnits(f.amount!)]),
    );
    const series = { value: byDate.get(store.day) ?? 0n, past: dates.map((d) => byDate.get(d) ?? 0n) };
    const kind = judged ? judgeSales(series.value, series.past) : null;
    if (kind !== null) findings.push(finding(kind, currencyCode, series, dates, fromUnits));
    return {
      currencyCode,
      total: fromUnits(series.value),
      usual: judged ? fromUnits(twiceMedian(series.past) / 2n) : null,
    };
  });

  const reversals = new Map<string, bigint>();
  for (const f of mine) {
    if (f.kind === "reversal") reversals.set(f.business_date, (reversals.get(f.business_date) ?? 0n) + BigInt(f.n));
  }
  const series = { value: reversals.get(store.day) ?? 0n, past: dates.map((d) => reversals.get(d) ?? 0n) };
  if (judged && judgeReversals(series.value, series.past)) {
    findings.push(finding("reversals_above", null, series, dates, String));
  }

  return {
    storeId: store.store_id,
    storeName: store.store_name,
    timezone: store.timezone,
    businessDate: store.day,
    weeksCompared: dates.length,
    judged,
    mayBeIncomplete: store.may_be_incomplete,
    // A currency only the past weeks used is kept: a day with nothing in it is the thing to notice.
    sales,
    findings,
  };
}

/** Every active store of the scope, by name. `client` must be inside the tenant's context. */
export async function readStoreDays(
  client: Pick<PoolClient, "query">,
  input: UnusualSalesInput,
): Promise<StoreDay[]> {
  const params = [input.tenantId, input.storeIds, input.at];
  const stores = await client.query<StoreRow>(STORES_SQL, params);
  if (stores.rows.length === 0) return [];
  const facts = await client.query<FactRow>(FACTS_SQL, params);
  return stores.rows.map((store) => assembleStoreDay(store, facts.rows));
}

export async function isTenantStore(client: Pick<PoolClient, "query">, tenantId: string, storeId: string): Promise<boolean> {
  const r = await client.query(`SELECT 1 FROM stores WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, storeId]);
  return (r.rowCount ?? 0) > 0;
}
