/**
 * RTV-93 — the opening balances half of the failure state the sync-failure alert observes, owned by `erp-sync`
 * (module-map.json: `books_start_dates`, `books_cutover_*`, `erpnext_posting_status`). It belongs to the whole
 * business, not to a store: the opening was refused, or it is late.
 *
 * SELECT only. It runs on the CALLER's client, so the caller's transaction and tenant GUC stay in force. It does not
 * read `stores`: the caller passes a read of the time zones of the business's active stores.
 */
import { postingFailedSql, readBooksWait } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

/** Full days after the start day before the wait counts as late (RTV-93, fixed). */
const OPENING_LATE_AFTER_FULL_DAYS = 3;

/** With no active store, a day has passed only once it has passed everywhere on Earth. */
const LAST_ZONE = "Etc/GMT+12";

/** The refused parts of one batch, each with its place in the feed: offering a part again gives it a new place. */
export interface RefusedAttempt {
  readonly batch: string;
  readonly parts: Readonly<Record<string, string>>;
}

/** At most one of the two: a refusal is the reason an opening is late, so it wins. */
type OpeningFailure =
  | { readonly condition: "opening_refused"; readonly failureCount: number; readonly startDate: string; readonly attempt: RefusedAttempt }
  | { readonly condition: "opening_late"; readonly failureCount: 1; readonly startDate: string; readonly attempt: { readonly startDate: string } };

/**
 * The business's opening failure at `now`, or null. Nothing without a start date. A part of a replaced opening, and a
 * row closed as history, is not a failure (`closed_reason`, RTV-92).
 */
export async function openingFailure(
  client: PoolClient,
  tenantId: string,
  activeZones: () => Promise<readonly string[]>,
  now: Date,
): Promise<OpeningFailure | null> {
  const wait = await readBooksWait(client, tenantId);
  if (wait === null) return null;
  const { startDate } = wait;
  const refused = await client.query<{ batch: string; part: string; place: string }>(
    `SELECT b.id::text AS batch, s.id::text AS part, s.sequence::text AS place
       FROM books_cutover_batches b
       JOIN books_cutover_parts p ON p.batch_id = b.id
       JOIN erpnext_posting_status s ON s.id = p.posting_status_id
      WHERE b.tenant_id = $1 AND ${postingFailedSql("s")}
        AND NOT EXISTS (SELECT 1 FROM books_cutover_batches n WHERE n.replaces_batch_id = b.id)`,
    [tenantId],
  );
  const first = refused.rows[0];
  if (first !== undefined) {
    const attempt = { batch: first.batch, parts: Object.fromEntries(refused.rows.map((r) => [r.part, r.place])) };
    return { condition: "opening_refused", failureCount: refused.rows.length, startDate, attempt };
  }
  if (!wait.waiting) return null;
  const zones = await activeZones();
  const late = await client.query<{ late: boolean }>(
    `SELECT bool_and(($1::timestamptz AT TIME ZONE z)::date - $2::date > $3) AS late FROM unnest($4::text[]) AS z`,
    [now, startDate, OPENING_LATE_AFTER_FULL_DAYS, zones.length > 0 ? zones : [LAST_ZONE]],
  );
  return late.rows[0]?.late === true ? { condition: "opening_late", failureCount: 1, startDate, attempt: { startDate } } : null;
}
