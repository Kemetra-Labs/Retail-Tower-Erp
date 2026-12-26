/**
 * RT-1485 PR-16a-2a — the Pricing-table reads and writes of the legacy import (spec 044 §4.1,
 * §4.2, §4.3 step 5; spec 041 data-model §2.4–§2.6). Every function runs on the caller's client,
 * inside the import's one transaction under `app.system_privilege = 'pricing_legacy_import'` and
 * the tenant pin, after the caller took the publish lock.
 *
 * Shape of a `legacy_import` publication (0123 `change_sets_assert_legacy_import`; 0162, RT-1485
 * PR-16a-2b): one `legacy_import` set per import run that changes something, created and published
 * only by this path, as the tenant's next revision (revision 1 on the first import). It has no
 * items, lines or validation; the rows it writes (new events and carried-forward heads) carry
 * `source = legacy_import`.
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import { fanOut, supersedeCompleted, type SupersededSet } from "../change-sets/price-change-set-publish";
import { LOCAL_TEXT } from "../inquiry/price-inquiry.repository";
import { tenantAuthority } from "../pricing-authority";
import { earliestChangeAt, type BookEvent, type DeltaPlan } from "./legacy-import-delta";
import type { ImportInputs } from "./legacy-import-plan";

type Queryable = Pick<PoolClient, "query">;

const BOOK_CODE = "RETAIL";
const BOOK_NAME = "Retail";
/** The default Zone's code and name, as `consoleCreatePriceBook` writes them. */
const DEFAULT_ZONE_CODE = "DEFAULT";
const DEFAULT_ZONE_NAME = "Default";
const IMPORT_TITLE = "Legacy price import";

export interface Writer {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly correlationId: string;
}

export interface RetailBook {
  readonly id: string;
  readonly currencyCode: string;
  readonly taxPriceBasis: string;
  readonly defaultZoneId: string | null;
}

/** The tenant's authority (spec 044 §6.1), or null when the row is missing (fail closed): `../pricing-authority`. */
export { tenantAuthority };

/** The tenant's head Pricing Revision, null before the first. */
export async function headRevision(client: Queryable, tenantId: string): Promise<number | null> {
  const r = await client.query<{ head: string | null }>(`SELECT max(revision_no)::text AS head FROM pricing_revisions WHERE tenant_id = $1::uuid`, [tenantId]);
  const head = r.rows[0]?.head ?? null;
  return head === null ? null : Number(head);
}

/** The tenant's last import run (watermark and the recorded zones), or null before the first. */
export async function lastImportRun(client: Queryable, tenantId: string): Promise<{ watermark: number; referenceZone: string | null } | null> {
  const r = await client.query<{ change_log_sequence: string; reference_zone: string | null }>(
    `SELECT change_log_sequence::text, NULLIF(counts->>'referenceZone', '') AS reference_zone FROM pricing_import_runs
      WHERE tenant_id = $1::uuid ORDER BY import_instant DESC, created_at DESC LIMIT 1`,
    [tenantId],
  );
  const row = r.rows[0];
  return row === undefined ? null : { watermark: Number(row.change_log_sequence), referenceZone: row.reference_zone };
}

/** The latest import instant of the tenant's runs, or null before the first. */
export async function lastImportInstant(client: Queryable, tenantId: string): Promise<Date | null> {
  const r = await client.query<{ at: Date | null }>(`SELECT max(import_instant) AS at FROM pricing_import_runs WHERE tenant_id = $1::uuid`, [tenantId]);
  return r.rows[0]?.at ?? null;
}

/** The tenant's non-retired retail Book and its default Zone, or null. */
export async function retailBook(client: Queryable, tenantId: string): Promise<RetailBook | null> {
  const r = await client.query<RetailBook>(
    `SELECT b.id::text AS id, b.currency_code AS "currencyCode", b.tax_price_basis AS "taxPriceBasis",
            (SELECT z.id::text FROM price_zones z WHERE z.tenant_id = b.tenant_id AND z.price_book_id = b.id AND z.is_default) AS "defaultZoneId"
       FROM price_books b
      WHERE b.tenant_id = $1::uuid AND b.pricing_context = 'retail' AND b.retired_at IS NULL`,
    [tenantId],
  );
  return r.rows[0] ?? null;
}

/** How many of the tenant's revisions are not legacy imports (authored, emergency or rollback publishes). */
export async function nonImportRevisions(client: Queryable, tenantId: string): Promise<number> {
  const r = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM pricing_revisions WHERE tenant_id = $1::uuid AND kind <> 'legacy_import'`,
    [tenantId],
  );
  return Number(r.rows[0]?.n ?? "0");
}

/**
 * RTV-21: whether the tenant was ever cut over to Pricing. Only a cutover or a rollback writes the
 * authority row's `run_id`, and nothing clears it; the import's domain role cannot read the run rows.
 */
export async function hasSucceededCutover(client: Queryable, tenantId: string): Promise<boolean> {
  const r = await client.query(`SELECT 1 FROM tenant_pricing_authority WHERE tenant_id = $1::uuid AND run_id IS NOT NULL`, [tenantId]);
  return r.rows.length > 0;
}

/** A `timestamp without time zone` read as text, as a wall clock (UTC fields). */
const wallClock = (text: string): Date => new Date(`${text.replace(" ", "T")}Z`);

/**
 * Every ACTIVE event of the Book, whatever its source, scope or basis (§4.3 step 3), with its bounds.
 * Local bounds are read as text so the server's time zone never shifts them.
 */
export async function activeBookEvents(client: Queryable, tenantId: string, bookId: string): Promise<BookEvent[]> {
  const r = await client.query<{
    id: string;
    scope: BookEvent["scope"];
    zone_id: string | null;
    store_id: string | null;
    product_id: string;
    price: string;
    currency_code: string;
    time_basis: BookEvent["timeBasis"];
    f: Date | null;
    t: Date | null;
    fl: string | null;
    tl: string | null;
  }>(
    `SELECT id::text, scope, price_zone_id::text AS zone_id, store_id::text, product_id::text, price::text, currency_code, time_basis,
            effective_from AS f, effective_to AS t, ${LOCAL_TEXT("effective_from_local")} AS fl, ${LOCAL_TEXT("effective_to_local")} AS tl
       FROM price_events
      WHERE tenant_id = $1::uuid AND price_book_id = $2::uuid AND state = 'active'
      ORDER BY id`,
    [tenantId, bookId],
  );
  return r.rows.map((e) => {
    const local = e.time_basis === "store_local";
    return {
      id: e.id,
      scope: e.scope,
      zoneId: e.zone_id,
      storeId: e.store_id,
      productId: e.product_id,
      price: e.price,
      currencyCode: e.currency_code,
      timeBasis: e.time_basis,
      from: local ? wallClock(e.fl!) : e.f!,
      to: local ? (e.tl === null ? null : wallClock(e.tl)) : e.t,
    };
  });
}

/** §4.1: the retail Book (the MC-10 currency and tax basis) and its immutable default Zone. */
export async function createRetailBook(client: Queryable, w: Writer, inputs: ImportInputs): Promise<RetailBook> {
  const bookId = newId();
  const zoneId = newId();
  await client.query(
    `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default,
                              created_by_user_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, 'retail', true, $7, $8)`,
    [bookId, w.tenantId, BOOK_CODE, BOOK_NAME, inputs.currencyCode, inputs.taxPriceBasis, w.actorUserId, w.correlationId],
  );
  await client.query(
    `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, true, $6, $7)`,
    [zoneId, w.tenantId, bookId, DEFAULT_ZONE_CODE, DEFAULT_ZONE_NAME, w.actorUserId, w.correlationId],
  );
  return { id: bookId, currencyCode: inputs.currencyCode, taxPriceBasis: inputs.taxPriceBasis, defaultZoneId: zoneId };
}

/** What {@link publishLegacyImport} wrote. */
export interface Publication {
  readonly changeSetId: string;
  readonly revisionNo: number;
  readonly fanOutStores: number;
  /** Published sets whose every row this revision ended (spec 042 step 8). */
  readonly supersededSets: readonly SupersededSet[];
}

/** The local or absolute bound as the SQL literal of its column type. */
const sqlBound = (d: Date, basis: "absolute" | "store_local"): string => (basis === "store_local" ? d.toISOString().replace("Z", "") : d.toISOString());

/**
 * One `legacy_import` set and revision (`head + 1`; 0162 lets any revision be an import), in the
 * RT-1484 publish order: the set as a draft, the revision, the set published at it; then the rows
 * it ends (`superseded`, `cancelled`), their carried-forward heads, the new events, the fan-out and
 * the published sets this revision completed superseding (both shared with the RT-1484 publish).
 */
export async function publishLegacyImport(
  client: Queryable,
  w: Writer,
  book: RetailBook,
  head: number | null,
  delta: DeltaPlan,
  active: readonly BookEvent[],
): Promise<Publication> {
  const changeSetId = newId();
  const revisionNo = (head ?? 0) + 1;
  await client.query(
    `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id)
     VALUES ($1, $2, 'pricing', 'legacy_import', $3, 'draft', $4, $5)`,
    [changeSetId, w.tenantId, IMPORT_TITLE, w.actorUserId, w.correlationId],
  );
  await client.query(
    `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id)
     VALUES ($1, $2, $3, $4, 'legacy_import', $5, $6, $7)`,
    [newId(), w.tenantId, revisionNo, changeSetId, w.actorUserId, earliestChangeAt(delta, active), w.correlationId],
  );
  await client.query(
    `UPDATE change_sets SET state = 'published', revision_no = $3, published_by_user_id = $4, published_at = now()
      WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [w.tenantId, changeSetId, revisionNo, w.actorUserId],
  );
  for (const [state, ids] of [["superseded", delta.supersede], ["cancelled", delta.cancel]] as const) {
    if (ids.length === 0) continue;
    const r = await client.query(
      `UPDATE price_events SET state = $3, ended_in_revision = $4 WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[]) AND state = 'active'`,
      [w.tenantId, ids, state, revisionNo],
    );
    // The caller read these rows under the publish lock; anything else is a defect (rolled back).
    if (r.rowCount !== ids.length) throw new Error(`legacy import: ${ids.length - (r.rowCount ?? 0)} event(s) to end are no longer active`);
  }
  const basisOf = new Map(active.map((e) => [e.id, e.timeBasis]));
  const heads = delta.heads.map((h) => ({ id: newId(), replaced: h.replaced, until: sqlBound(h.until, basisOf.get(h.replaced) ?? "store_local") }));
  if (heads.length > 0) {
    // The head keeps every column of the old row but its end: `[from, Tk)` in the old row's basis.
    await client.query(
      `INSERT INTO price_events (id, tenant_id, price_book_id, scope, price_zone_id, store_id, product_id, sell_unit, price_kind, price,
                                 currency_code, time_basis, effective_from, effective_to, effective_from_local, effective_to_local,
                                 published_in_revision, supersedes_event_id, change_set_id, source, carried_forward, created_by_user_id, correlation_id)
       SELECT x.id, e.tenant_id, e.price_book_id, e.scope, e.price_zone_id, e.store_id, e.product_id, e.sell_unit, e.price_kind, e.price,
              e.currency_code, e.time_basis,
              e.effective_from, CASE WHEN e.time_basis = 'absolute' THEN x.until::timestamptz END,
              e.effective_from_local, CASE WHEN e.time_basis = 'store_local' THEN x.until::timestamp END,
              $2, e.id, $3::uuid, 'legacy_import', true, $4::uuid, $5::uuid
         FROM jsonb_to_recordset($6::jsonb) AS x(id uuid, replaced uuid, until text)
         JOIN price_events e ON e.tenant_id = $1::uuid AND e.id = x.replaced`,
      [w.tenantId, revisionNo, changeSetId, w.actorUserId, w.correlationId, JSON.stringify(heads)],
    );
  }
  const rows = delta.events.map((e) => ({
    id: newId(),
    scope: e.scope,
    store_id: e.storeId,
    product_id: e.productId,
    price: e.price,
    basis: e.timeBasis,
    f: e.timeBasis === "absolute" ? sqlBound(e.from, "absolute") : null,
    fl: e.timeBasis === "store_local" ? sqlBound(e.from, "store_local") : null,
    supersedes: e.supersedes,
  }));
  if (rows.length > 0) {
    await client.query(
      `INSERT INTO price_events (id, tenant_id, price_book_id, scope, store_id, product_id, sell_unit, price_kind, price, currency_code,
                                 time_basis, effective_from, effective_from_local, published_in_revision, supersedes_event_id, change_set_id,
                                 source, created_by_user_id, correlation_id)
       SELECT x.id, $1::uuid, $2::uuid, x.scope, x.store_id, x.product_id, 'each', 'regular', x.price, $3,
              x.basis, x.f, x.fl, $4, x.supersedes, $5::uuid, 'legacy_import', $6::uuid, $7::uuid
         FROM jsonb_to_recordset($8::jsonb)
           AS x(id uuid, scope text, store_id uuid, product_id uuid, price numeric, basis text, f timestamptz, fl timestamp, supersedes uuid)`,
      [w.tenantId, book.id, book.currencyCode, revisionNo, changeSetId, w.actorUserId, w.correlationId, JSON.stringify(rows)],
    );
  }
  const fanOutStores = await fanOut(
    client,
    { tenantId: w.tenantId, targetStoreIds: [], defaultZoneId: book.defaultZoneId ?? "", actorUserId: w.actorUserId, correlationId: w.correlationId },
    revisionNo,
  );
  const supersededSets = await supersedeCompleted(client, { tenantId: w.tenantId, changeSetId }, revisionNo);
  return { changeSetId, revisionNo, fanOutStores, supersededSets };
}

/** §4.3 step 5: the run's watermark row. */
export async function recordImportRun(
  client: Queryable,
  w: Writer,
  run: { readonly id: string; readonly at: Date; readonly changeLogSequence: number; readonly revisionNo: number | null; readonly counts: Record<string, number | string> },
): Promise<void> {
  await client.query(
    `INSERT INTO pricing_import_runs (id, tenant_id, import_instant, change_log_sequence, revision_no, counts, created_by_user_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [run.id, w.tenantId, run.at, run.changeLogSequence, run.revisionNo, JSON.stringify(run.counts), w.actorUserId, w.correlationId],
  );
}
