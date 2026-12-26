/**
 * Shared read-only SQL loaders for Pricing domain resolution data (0121):
 * used by both `apps/api` (`price-inquiry.repository.ts`) and `@data-pulse-2/db`
 * (`pricing-sale-revalidation.ts`) so row mappers and visibility rules exist once.
 * Every query takes an explicit `tenant_id` predicate under the caller's tenant RLS transaction.
 */
import type { PoolClient } from "pg";

import type { ResolutionPriceBook, ResolutionPriceEvent, ResolutionZoneMembership } from "./types";

type Queryable = Pick<PoolClient, "query">;

/** The 0121 visibility rule for alias `t` at revision `$rev` (or `[since, rev]`). */
export const pricingVisibleAtSql = (t: string, rev: string, since: string = rev): string =>
  `${t}.published_in_revision <= ${rev}::bigint AND (${t}.ended_in_revision IS NULL OR ${t}.ended_in_revision > ${since}::bigint)`;

/** A local wall-clock column as text with milliseconds, e.g. `2026-11-01T00:00:00.000`. */
export const pricingLocalTextSql = (column: string): string =>
  `to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS')`;

export const pricingWallClock = (text: string | null): Date | null => (text === null ? null : new Date(`${text}Z`));
const toRevisionNo = (text: string | null): number | null => (text === null ? null : Number(text));

export interface PricingEventRow {
  id: string;
  tenant_id: string;
  price_book_id: string;
  scope: string;
  price_zone_id: string | null;
  store_id: string | null;
  product_id: string;
  sell_unit: string;
  price_kind: string;
  price: string;
  time_basis: string;
  effective_from: Date | null;
  effective_to: Date | null;
  effective_from_local: string | null;
  effective_to_local: string | null;
  published_in_revision: string;
  ended_in_revision: string | null;
  change_set_id: string;
}

export const SELECT_PRICING_EVENT_SQL = `SELECT e.id::text AS id, e.tenant_id::text AS tenant_id, e.price_book_id::text AS price_book_id, e.scope,
            e.price_zone_id::text AS price_zone_id, e.store_id::text AS store_id, e.product_id::text AS product_id,
            e.sell_unit, e.price_kind, e.price::text AS price, e.time_basis, e.effective_from, e.effective_to,
            ${pricingLocalTextSql("e.effective_from_local")} AS effective_from_local,
            ${pricingLocalTextSql("e.effective_to_local")} AS effective_to_local,
            e.published_in_revision::text AS published_in_revision, e.ended_in_revision::text AS ended_in_revision,
            e.change_set_id::text AS change_set_id`;

export const mapPricingEventRow = (row: PricingEventRow): ResolutionPriceEvent => ({
  id: row.id,
  tenantId: row.tenant_id,
  priceBookId: row.price_book_id,
  scope: row.scope,
  priceZoneId: row.price_zone_id,
  storeId: row.store_id,
  productId: row.product_id,
  sellUnit: row.sell_unit,
  priceKind: row.price_kind,
  price: row.price,
  timeBasis: row.time_basis,
  effectiveFrom: row.effective_from,
  effectiveTo: row.effective_to,
  effectiveFromLocal: pricingWallClock(row.effective_from_local),
  effectiveToLocal: pricingWallClock(row.effective_to_local),
  publishedInRevision: Number(row.published_in_revision),
  endedInRevision: toRevisionNo(row.ended_in_revision),
});

interface BookRow {
  id: string;
  tenant_id: string;
  currency_code: string;
  tax_price_basis: string;
  default_zone_id: string;
}

interface MembershipRow {
  id: string;
  tenant_id: string;
  price_book_id: string;
  price_zone_id: string;
  store_id: string;
  effective_from: Date;
  effective_to: Date | null;
  published_in_revision: string;
  ended_in_revision: string | null;
}

/** The tenant's retail Book with its default Zone, or null. */
export async function loadPricingBook(client: Queryable, tenantId: string): Promise<ResolutionPriceBook | null> {
  const r = await client.query<BookRow>(
    `SELECT b.id::text AS id, b.tenant_id::text AS tenant_id, b.currency_code, b.tax_price_basis,
            z.id::text AS default_zone_id
       FROM price_books b
       JOIN price_zones z ON z.tenant_id = b.tenant_id AND z.price_book_id = b.id AND z.is_default
      WHERE b.tenant_id = $1::uuid AND b.pricing_context = 'retail' AND b.retired_at IS NULL`,
    [tenantId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    currencyCode: row.currency_code,
    taxPriceBasis: row.tax_price_basis,
    defaultZoneId: row.default_zone_id,
  };
}

/** The Book's Zone memberships visible at `revision` (or across `[sinceRevision, revision]`). */
export async function loadPricingMemberships(
  client: Queryable,
  key: { tenantId: string; bookId: string; storeId: string | null; revision: number; sinceRevision?: number },
): Promise<ResolutionZoneMembership[]> {
  const r = await client.query<MembershipRow>(
    `SELECT m.id::text AS id, m.tenant_id::text AS tenant_id, m.price_book_id::text AS price_book_id,
            m.price_zone_id::text AS price_zone_id, m.store_id::text AS store_id, m.effective_from, m.effective_to,
            m.published_in_revision::text AS published_in_revision, m.ended_in_revision::text AS ended_in_revision
       FROM price_zone_memberships m
      WHERE m.tenant_id = $1::uuid AND m.price_book_id = $2::uuid AND ($3::uuid IS NULL OR m.store_id = $3::uuid)
        AND ${pricingVisibleAtSql("m", "$4", "$5")}
      ORDER BY m.effective_from, m.id`,
    [key.tenantId, key.bookId, key.storeId, key.revision, key.sinceRevision ?? key.revision],
  );
  return r.rows.map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    priceBookId: row.price_book_id,
    priceZoneId: row.price_zone_id,
    storeId: row.store_id,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    publishedInRevision: Number(row.published_in_revision),
    endedInRevision: toRevisionNo(row.ended_in_revision),
  }));
}

/**
 * The `regular` events of `productIds` visible at `revision` (or across `[sinceRevision, revision]`);
 * when `sellUnit` is omitted, all sell units are returned.
 */
export async function loadPricingEvents(
  client: Queryable,
  key: {
    tenantId: string;
    bookId: string;
    storeId: string | null;
    productIds: readonly string[];
    sellUnit?: string;
    revision: number;
    sinceRevision?: number;
  },
): Promise<{ events: ResolutionPriceEvent[]; changeSetOf: Map<string, string> }> {
  const r = await client.query<PricingEventRow>(
    `${SELECT_PRICING_EVENT_SQL}
       FROM price_events e
      WHERE e.tenant_id = $1::uuid AND e.price_book_id = $2::uuid AND e.product_id = ANY($3::uuid[])
        AND ($4::text IS NULL OR e.sell_unit = $4::text) AND e.price_kind = 'regular'
        AND (e.scope <> 'store' OR $5::uuid IS NULL OR e.store_id = $5::uuid)
        AND ${pricingVisibleAtSql("e", "$6", "$7")}
      ORDER BY e.id`,
    [key.tenantId, key.bookId, key.productIds, key.sellUnit ?? null, key.storeId, key.revision, key.sinceRevision ?? key.revision],
  );
  const changeSetOf = new Map<string, string>();
  for (const row of r.rows) changeSetOf.set(row.id, row.change_set_id);
  return { events: r.rows.map(mapPricingEventRow), changeSetOf };
}
