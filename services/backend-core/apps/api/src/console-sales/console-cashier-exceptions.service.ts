/**
 * ConsoleCashierExceptionsService — RT-1837: the per-cashier exception summary
 * (`console-cashier-exceptions.openapi.yaml` 1.0.0-draft, `consoleGetCashierExceptionSummary`). Read only.
 * Owner-delegated decisions (RT-1837): sample floor 30 received sales, peer reference = the store median, no ranking
 * or scoring of people, no AI. Attribution and sources: RT-1837 comment 20479.
 *
 * DATA ACCESS — ONE parameterized statement (`EXCEPTIONS_SQL`) under `runWithTenantContext` (tenant RLS,
 * `isPlatformAdmin: false`), so every count, rate and median comes from one database snapshot. Counts, rates and
 * medians are computed in SQL (`numeric`, never JavaScript numbers); the projection only renames fields. `asOf` is
 * `clock_timestamp()` read by that statement, so it is never earlier than its snapshot.
 *
 * Invariants:
 *   - Tenant: RLS plus an explicit `tenant_id` predicate on every table; the tenant is the session's, never the
 *     request's (§II, §XII).
 *   - Store: the operator-surface store scope (`operator-store-scope.ts`, the `console-sales` rule) is the `st` CTE,
 *     as in the sales summary; every fact joins it. A `store_id` outside the scope, or not a store of the tenant, is
 *     `StoreNotInScopeError` (→ the non-disclosing 404). An empty scope matches nothing.
 *   - Attribution (an operator is a user id, never a name):
 *       receivedSales    `sales.created_by`, by `sales.business_date`, sales with a void excluded;
 *       discountedSales / manualDiscountLines  the same sales, lines with `sale_lines.discount_kind IS NOT NULL`
 *                        (a manual line discount, whatever its reason code, `promotion` included; offer-engine
 *                        promotions are not lines' `discount_kind`). NULL also reads "not recorded" for every line
 *                        captured before 0134, so a zero may be unknown: the `manual_discounts_provenance` gap;
 *       voids            `COALESCE(sale_voids.requested_by_user_id, sale_voids.created_by)`, by the void's own
 *                        `business_date`;
 *       returnsProcessed `sale_returns.created_by`, by the return's own `business_date`;
 *       managerApprovals `audit_events` action `manager_approval.granted` (actor = the acting operator), recovery
 *                        approvals (`metadata.action_kind` `recovery.*`) excluded, by store-local date. A till that
 *                        predates the central audit ingest (RT-1230) sends none, so a zero may be unknown: the
 *                        `manager_approvals_provenance` gap;
 *       forcedCloses     the OPENING cashier (`shifts.opening_cashier_user_id`) of a shift force-closed in the range,
 *                        from `shift_closes.close_kind = 'forced'` and `shift_forced_closes` (one per shift); the
 *                        denominator is every shift that operator opened and that closed in the range;
 *       closesWithVariance / absVarianceByCurrency  counted closes (`shift_closes`) by `closing_user_id` and currency.
 *     Facts without a stored business date (approvals, closes) are bucketed by the local date of their instant in the
 *     store's current IANA timezone; a ±1 day UTC window keeps the predicate on a bounded slice.
 *   - Rates: numerator / denominator only when the operator has at least 30 received sales and the denominator is
 *     positive (`state: ok`), else `rate: null`, `state: insufficient_sample`. The store median of a rate is taken
 *     over the operators whose rate is not null (the floor excludes the rest), in `numeric`.
 *   - Order: store id, then operator id (never a metric: no ranking). Keyset paging over that order.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { MembershipRepository, callerStoreScope, inStoreScope, scopeStoreIds, type StoreScope } from "../context";
import { PG_POOL } from "../database";
import {
  CASHIER_EXCEPTIONS_SAMPLE_FLOOR,
  decodeCashierExceptionCursor,
  encodeCashierExceptionCursor,
  type CashierExceptionCursorBinding,
  type OperatorKey,
} from "./console-cashier-exceptions.query";
import { StoreNotInScopeError, type ScopedReadInput } from "./console-sales.service";

export interface CashierExceptionInput extends ScopedReadInput {
  /** Lower case; null for every store in the caller's scope. */
  readonly storeId: string | null;
  readonly from: string;
  readonly to: string;
  readonly cursor: string | null;
  readonly pageSize: number;
}

/** The rates, in contract order. */
export const EXCEPTION_RATE_NAMES = [
  "voids",
  "returnsProcessed",
  "discountedSales",
  "managerApprovals",
  "forcedCloses",
  "closesWithVariance",
] as const;
type ExceptionRateName = (typeof EXCEPTION_RATE_NAMES)[number];

interface ExceptionRate {
  readonly numerator: number;
  readonly denominator: number;
  /** Four fractional digits; null unless `state` is `ok`. */
  readonly rate: string | null;
  readonly state: "ok" | "insufficient_sample";
}

interface VarianceByCurrency {
  readonly currencyCode: string;
  readonly closes: number;
  readonly closesWithVariance: number;
  /** Sum of |variance|, four fractional digits. */
  readonly absVariance: string;
}

export interface OperatorExceptions {
  readonly storeRef: string;
  readonly operatorUserRef: string;
  readonly receivedSales: number;
  readonly voids: number;
  readonly returnsProcessed: number;
  readonly discountedSales: number;
  readonly manualDiscountLines: number;
  readonly managerApprovals: number;
  readonly forcedCloses: number;
  readonly shiftsClosed: number;
  readonly countedCloses: number;
  readonly closesWithVariance: number;
  readonly absVarianceByCurrency: VarianceByCurrency[];
  readonly sampleState: "ok" | "insufficient_sample";
  readonly rates: Record<ExceptionRateName, ExceptionRate>;
}

interface StoreMedian {
  /** Four fractional digits; null when no operator of the store has a rate. */
  readonly median: string | null;
  readonly eligibleOperators: number;
}

export interface StorePeerReference {
  readonly storeRef: string;
  readonly storeTimezone: string;
  readonly operatorCount: number;
  readonly eligibleOperators: number;
  readonly medians: Record<ExceptionRateName, StoreMedian>;
}

export type ExceptionGap = "unsynced_till_facts" | "manual_discounts_provenance" | "manager_approvals_provenance";

export interface CashierExceptionSummary {
  readonly scope: "store" | "all_in_scope";
  readonly storeRef: string | null;
  readonly from: string;
  readonly to: string;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly sampleFloor: number;
  readonly gaps: ExceptionGap[];
  readonly stores: StorePeerReference[];
  readonly operators: OperatorExceptions[];
  readonly nextCursor: string | null;
}

/**
 * $1 tenant, $2 scoped store ids (null = every store of the tenant), $3 from, $4 to, $5 sample floor, $6 / $7 the
 * last (store, operator) of the previous page (null = first page), $8 the row limit (page size + 1). One row:
 * `store_count` (the scoped stores), `operators` (the page, in order) and `stores` (the peer reference of each store
 * on the page, over ALL its operators).
 */
const EXCEPTIONS_SQL = `
  WITH st AS MATERIALIZED (
    SELECT id, timezone FROM stores
     WHERE tenant_id = $1::uuid AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
  ),
  win AS (
    SELECT ($3::date - 1)::timestamp AT TIME ZONE 'UTC' AS lo,
           ($4::date + 2)::timestamp AT TIME ZONE 'UTC' AS hi
  ),
  sale_facts AS (
    SELECT s.store_id, s.created_by AS operator_id, count(*)::int AS received_sales,
           count(*) FILTER (WHERE d.lines > 0)::int AS discounted_sales,
           COALESCE(sum(d.lines), 0)::int AS manual_discount_lines
      FROM sales s
      JOIN st ON st.id = s.store_id
      CROSS JOIN LATERAL (
        SELECT count(*) AS lines FROM sale_lines l
         WHERE l.tenant_id = $1::uuid AND l.sale_id = s.id AND l.discount_kind IS NOT NULL
      ) d
     WHERE s.tenant_id = $1::uuid AND s.business_date BETWEEN $3::date AND $4::date
       AND NOT EXISTS (SELECT 1 FROM sale_voids sv WHERE sv.tenant_id = $1::uuid AND sv.sale_id = s.id)
     GROUP BY s.store_id, s.created_by
  ),
  void_facts AS (
    SELECT v.store_id, COALESCE(v.requested_by_user_id, v.created_by) AS operator_id, count(*)::int AS voids
      FROM sale_voids v
      JOIN st ON st.id = v.store_id
     WHERE v.tenant_id = $1::uuid AND v.business_date BETWEEN $3::date AND $4::date
     GROUP BY v.store_id, COALESCE(v.requested_by_user_id, v.created_by)
  ),
  return_facts AS (
    SELECT r.store_id, r.created_by AS operator_id, count(*)::int AS returns_processed
      FROM sale_returns r
      JOIN st ON st.id = r.store_id
     WHERE r.tenant_id = $1::uuid AND r.business_date BETWEEN $3::date AND $4::date
     GROUP BY r.store_id, r.created_by
  ),
  approval_facts AS (
    SELECT g.store_id, g.operator_id, count(*)::int AS manager_approvals
      FROM (SELECT a.store_id, a.actor_user_id AS operator_id,
                   (a.occurred_at AT TIME ZONE st.timezone)::date AS local_date
              FROM audit_events a
              JOIN st ON st.id = a.store_id
              CROSS JOIN win
             WHERE a.tenant_id = $1::uuid AND a.action = 'manager_approval.granted'
               AND a.actor_user_id IS NOT NULL
               AND a.occurred_at >= win.lo AND a.occurred_at < win.hi
               AND COALESCE(a.metadata->>'action_kind', '') NOT LIKE 'recovery.%') g
     WHERE g.local_date BETWEEN $3::date AND $4::date
     GROUP BY g.store_id, g.operator_id
  ),
  counted AS (
    SELECT g.* FROM (
      SELECT c.shift_id, c.store_id, c.closing_user_id, c.currency_code, c.variance, c.close_kind,
             (c.closed_at AT TIME ZONE st.timezone)::date AS local_date
        FROM shift_closes c
        JOIN st ON st.id = c.store_id
        CROSS JOIN win
       WHERE c.tenant_id = $1::uuid AND c.closed_at >= win.lo AND c.closed_at < win.hi) g
     WHERE g.local_date BETWEEN $3::date AND $4::date
  ),
  closed_shifts AS (
    SELECT x.shift_id, x.store_id, bool_or(x.forced) AS forced
      FROM (SELECT shift_id, store_id, close_kind = 'forced' AS forced FROM counted
            UNION ALL
            SELECT g.shift_id, g.store_id, true FROM (
              SELECT f.shift_id, f.store_id, (f.closed_at AT TIME ZONE st.timezone)::date AS local_date
                FROM shift_forced_closes f
                JOIN st ON st.id = f.store_id
                CROSS JOIN win
               WHERE f.tenant_id = $1::uuid AND f.closed_at >= win.lo AND f.closed_at < win.hi) g
             WHERE g.local_date BETWEEN $3::date AND $4::date) x
     GROUP BY x.shift_id, x.store_id
  ),
  opener_facts AS (
    SELECT cs.store_id, sh.opening_cashier_user_id AS operator_id, count(*)::int AS shifts_closed,
           count(*) FILTER (WHERE cs.forced)::int AS forced_closes
      FROM closed_shifts cs
      JOIN shifts sh ON sh.tenant_id = $1::uuid AND sh.shift_id = cs.shift_id
     GROUP BY cs.store_id, sh.opening_cashier_user_id
  ),
  variance_cur AS (
    SELECT store_id, closing_user_id AS operator_id, currency_code, count(*)::int AS closes,
           count(*) FILTER (WHERE variance <> 0)::int AS with_variance, sum(abs(variance)) AS abs_variance
      FROM counted
     GROUP BY store_id, closing_user_id, currency_code
  ),
  variance_facts AS (
    SELECT store_id, operator_id, sum(closes)::int AS counted_closes, sum(with_variance)::int AS closes_with_variance,
           jsonb_agg(jsonb_build_object('currencyCode', currency_code, 'closes', closes,
                                        'closesWithVariance', with_variance, 'absVariance', abs_variance::text)
                     ORDER BY currency_code) AS by_currency
      FROM variance_cur
     GROUP BY store_id, operator_id
  ),
  ops AS (
    SELECT store_id, operator_id FROM sale_facts
    UNION SELECT store_id, operator_id FROM void_facts
    UNION SELECT store_id, operator_id FROM return_facts
    UNION SELECT store_id, operator_id FROM approval_facts
    UNION SELECT store_id, operator_id FROM opener_facts
    UNION SELECT store_id, operator_id FROM variance_facts
  ),
  base AS (
    SELECT o.store_id, o.operator_id,
           COALESCE(sf.received_sales, 0) AS received_sales,
           COALESCE(vf.voids, 0) AS voids,
           COALESCE(rf.returns_processed, 0) AS returns_processed,
           COALESCE(sf.discounted_sales, 0) AS discounted_sales,
           COALESCE(sf.manual_discount_lines, 0) AS manual_discount_lines,
           COALESCE(af.manager_approvals, 0) AS manager_approvals,
           COALESCE(opf.forced_closes, 0) AS forced_closes,
           COALESCE(opf.shifts_closed, 0) AS shifts_closed,
           COALESCE(vr.counted_closes, 0) AS counted_closes,
           COALESCE(vr.closes_with_variance, 0) AS closes_with_variance,
           COALESCE(vr.by_currency, '[]'::jsonb) AS by_currency,
           COALESCE(sf.received_sales, 0) >= $5::int AS eligible
      FROM ops o
      LEFT JOIN sale_facts sf ON sf.store_id = o.store_id AND sf.operator_id = o.operator_id
      LEFT JOIN void_facts vf ON vf.store_id = o.store_id AND vf.operator_id = o.operator_id
      LEFT JOIN return_facts rf ON rf.store_id = o.store_id AND rf.operator_id = o.operator_id
      LEFT JOIN approval_facts af ON af.store_id = o.store_id AND af.operator_id = o.operator_id
      LEFT JOIN opener_facts opf ON opf.store_id = o.store_id AND opf.operator_id = o.operator_id
      LEFT JOIN variance_facts vr ON vr.store_id = o.store_id AND vr.operator_id = o.operator_id
  ),
  rates AS (
    SELECT b.store_id, b.operator_id, m.ord, m.metric, m.n, m.d,
           CASE WHEN b.eligible AND m.d > 0 THEN m.n::numeric / m.d END AS rate
      FROM base b
      CROSS JOIN LATERAL (VALUES
        (1, 'voids', b.voids, b.received_sales),
        (2, 'returnsProcessed', b.returns_processed, b.received_sales),
        (3, 'discountedSales', b.discounted_sales, b.received_sales),
        (4, 'managerApprovals', b.manager_approvals, b.received_sales),
        (5, 'forcedCloses', b.forced_closes, b.shifts_closed),
        (6, 'closesWithVariance', b.closes_with_variance, b.counted_closes)
      ) AS m(ord, metric, n, d)
  ),
  ranked AS (
    SELECT store_id, metric, rate,
           row_number() OVER (PARTITION BY store_id, metric ORDER BY rate) AS rn,
           count(*) OVER (PARTITION BY store_id, metric) AS cnt
      FROM rates WHERE rate IS NOT NULL
  ),
  medians AS (
    SELECT store_id, metric, avg(rate) AS median, max(cnt)::int AS eligible
      FROM ranked
     WHERE rn IN ((cnt + 1) / 2, (cnt + 2) / 2)
     GROUP BY store_id, metric
  ),
  rates_json AS (
    SELECT store_id, operator_id,
           jsonb_agg(jsonb_build_object('metric', metric, 'numerator', n, 'denominator', d,
                                        'rate', round(rate, 4)::text) ORDER BY ord) AS rates
      FROM rates
     GROUP BY store_id, operator_id
  ),
  store_counts AS (
    SELECT store_id, count(*)::int AS operator_count, count(*) FILTER (WHERE eligible)::int AS eligible_operators
      FROM base
     GROUP BY store_id
  ),
  medians_json AS (
    SELECT store_id,
           jsonb_agg(jsonb_build_object('metric', metric, 'median', round(median, 4)::text, 'eligible', eligible))
             AS medians
      FROM medians
     GROUP BY store_id
  ),
  page AS (
    SELECT * FROM base
     WHERE $6::uuid IS NULL OR (store_id, operator_id) > ($6::uuid, $7::uuid)
     ORDER BY store_id, operator_id
     LIMIT $8::int
  )
  SELECT
    (SELECT count(*)::int FROM st) AS store_count,
    clock_timestamp() AS as_of,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'storeRef', p.store_id::text, 'operatorUserRef', p.operator_id::text,
               'receivedSales', p.received_sales, 'voids', p.voids, 'returnsProcessed', p.returns_processed,
               'discountedSales', p.discounted_sales, 'manualDiscountLines', p.manual_discount_lines,
               'managerApprovals', p.manager_approvals, 'forcedCloses', p.forced_closes,
               'shiftsClosed', p.shifts_closed, 'countedCloses', p.counted_closes,
               'closesWithVariance', p.closes_with_variance, 'absVarianceByCurrency', p.by_currency,
               'eligible', p.eligible,
               'rates', rj.rates)
             ORDER BY p.store_id, p.operator_id)
        FROM page p
        LEFT JOIN rates_json rj ON rj.store_id = p.store_id AND rj.operator_id = p.operator_id), '[]'::jsonb) AS operators,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'storeRef', s.store_id::text, 'storeTimezone', st.timezone,
               'operatorCount', sc.operator_count,
               'eligibleOperators', sc.eligible_operators,
               'medians', COALESCE(mj.medians, '[]'::jsonb))
             ORDER BY s.store_id)
        FROM (SELECT DISTINCT store_id FROM page) s
        JOIN st ON st.id = s.store_id
        JOIN store_counts sc ON sc.store_id = s.store_id
        LEFT JOIN medians_json mj ON mj.store_id = s.store_id), '[]'::jsonb) AS stores`;

interface RawRate {
  readonly metric: ExceptionRateName;
  readonly numerator: number;
  readonly denominator: number;
  readonly rate: string | null;
}

interface RawOperator extends Omit<OperatorExceptions, "rates" | "sampleState"> {
  readonly eligible: boolean;
  readonly rates: RawRate[];
}

interface RawStore {
  readonly storeRef: string;
  readonly storeTimezone: string;
  readonly operatorCount: number;
  readonly eligibleOperators: number;
  readonly medians: Array<{ readonly metric: ExceptionRateName; readonly median: string; readonly eligible: number }>;
}

interface RawResult {
  readonly store_count: number;
  /** The server clock read by the statement itself, after its snapshot was taken. */
  readonly as_of: Date;
  readonly operators: RawOperator[];
  readonly stores: RawStore[];
}

/** One operator row on the wire. Rates follow the contract order; `state` is derived from `rate`. */
export function toOperatorExceptions(raw: RawOperator): OperatorExceptions {
  const byName = new Map(raw.rates.map((r) => [r.metric, r]));
  const rates = {} as Record<ExceptionRateName, ExceptionRate>;
  for (const name of EXCEPTION_RATE_NAMES) {
    const r = byName.get(name);
    if (r === undefined) throw new Error(`cashier exceptions: rate ${name} missing from the read`);
    rates[name] = {
      numerator: r.numerator,
      denominator: r.denominator,
      rate: r.rate,
      state: r.rate === null ? "insufficient_sample" : "ok",
    };
  }
  const { eligible, rates: _raw, ...counts } = raw;
  return { ...counts, sampleState: eligible ? "ok" : "insufficient_sample", rates };
}

/** One store's peer reference: every rate present, a null median when no operator of the store has that rate. */
export function toStorePeerReference(raw: RawStore): StorePeerReference {
  const byName = new Map(raw.medians.map((m) => [m.metric, m]));
  const medians = {} as Record<ExceptionRateName, StoreMedian>;
  for (const name of EXCEPTION_RATE_NAMES) {
    const m = byName.get(name);
    medians[name] = m === undefined ? { median: null, eligibleOperators: 0 } : { median: m.median, eligibleOperators: m.eligible };
  }
  return {
    storeRef: raw.storeRef,
    storeTimezone: raw.storeTimezone,
    operatorCount: raw.operatorCount,
    eligibleOperators: raw.eligibleOperators,
    medians,
  };
}

/**
 * The gaps of every read, always stated. No column tells a sale captured before discount provenance (0134) or a till
 * without central audit ingest (RT-1230) apart from one with nothing to record: `sale_lines.discount_kind` NULL means
 * both "no manual discount" and "not recorded", and sales carry no capture-contract or till version. So a zero in
 * those counts is never proven a real zero, and the gaps are not conditional. `audit_events` is append-only (0034:
 * retention only sets `retention_marked_at`, never deletes, and this read does not filter marked rows), so retention
 * loses no approval and is not a gap.
 */
export const CASHIER_EXCEPTION_GAPS: readonly ExceptionGap[] = [
  "unsynced_till_facts",
  "manual_discounts_provenance",
  "manager_approvals_provenance",
];

/**
 * The store ids the statement reads: the requested store when it is in the caller's scope (else the non-disclosing
 * refusal), or the whole scope (null = tenant-wide; an empty list reads nothing).
 */
function requestedStoreIds(input: CashierExceptionInput, scope: StoreScope): readonly string[] | null {
  if (input.storeId === null) return scopeStoreIds(scope);
  if (inStoreScope(scope, input.storeId)) return [input.storeId];
  throw new StoreNotInScopeError();
}

@Injectable()
export class ConsoleCashierExceptionsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  /** The summary page. The cursor is decoded (400 on a foreign token) before any read; the scope is re-read. */
  async summary(input: CashierExceptionInput): Promise<CashierExceptionSummary> {
    const binding: CashierExceptionCursorBinding = {
      tenantId: input.tenantId,
      storeId: input.storeId,
      from: input.from,
      to: input.to,
      pageSize: input.pageSize,
    };
    const after: OperatorKey | null = input.cursor === null ? null : decodeCashierExceptionCursor(binding, input.cursor);
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const storeIds = requestedStoreIds(input, await callerStoreScope(client, this.memberships, input));
      const r = await client.query<RawResult>(EXCEPTIONS_SQL, [
        input.tenantId,
        storeIds,
        input.from,
        input.to,
        CASHIER_EXCEPTIONS_SAMPLE_FLOOR,
        after?.storeId ?? null,
        after?.operatorUserId ?? null,
        input.pageSize + 1,
      ]);
      const row = r.rows[0]!;
      // A store_id that is not a store of this tenant reads no store.
      if (input.storeId !== null && row.store_count === 0) throw new StoreNotInScopeError();
      const asOf = row.as_of;

      const more = row.operators.length > input.pageSize;
      const operators = row.operators.slice(0, input.pageSize).map(toOperatorExceptions);
      const onPage = new Set(operators.map((o) => o.storeRef));
      const last = operators[operators.length - 1];
      return {
        scope: input.storeId === null ? "all_in_scope" : "store",
        storeRef: input.storeId,
        from: input.from,
        to: input.to,
        asOf: asOf.toISOString(),
        completeness: "received_only",
        sampleFloor: CASHIER_EXCEPTIONS_SAMPLE_FLOOR,
        gaps: [...CASHIER_EXCEPTION_GAPS],
        // The extra row read to detect a next page can add one store; keep only the stores of the returned rows.
        stores: row.stores.filter((s) => onPage.has(s.storeRef)).map(toStorePeerReference),
        operators,
        nextCursor:
          more && last !== undefined
            ? encodeCashierExceptionCursor(binding, { storeId: last.storeRef, operatorUserId: last.operatorUserRef })
            : null,
      };
    });
  }
}
