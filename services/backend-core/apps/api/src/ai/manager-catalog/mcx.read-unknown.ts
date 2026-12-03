/**
 * RT-1689 — the unknown-items source of `mcx-pack/1` (C-03, C-04, C-05, C-08):
 * `tenantAdminListUnknownItems`, read in process with the caller's store scope (the route and the
 * Gateway have already refused any store outside it, D-4; RLS re-checks it in SQL).
 *
 *   one page   the read ignores its cursor and returns at most 200 rows (CG-2): 200 rows is
 *              `queue_truncated`, no count is stated and a conclusive reading is declined.
 *   asOf       the read time, stamped right after the single-statement read (§3.1; the response has
 *              no as-of field).
 *   N-2        per-store counts and the number of stores an identifier is pending at, only over a page
 *              that holds every row (fewer than 200).
 *   CG-1       no scan count exists: "keeps coming up" is "pending at several stores" or "captured
 *              again after a dismissal", with the notice `scan_count_unavailable`.
 *
 * `identifier_value` is untrusted text: bidi controls stripped, never in a ref (an item is named by
 * its id), fenced by the client. No product name enters (CG-8); the resolved product id is not read.
 */
import { resolveStoreScope, type StoreScope } from "../../context";
import { UnknownItemsService, type UnknownItemRow } from "../../catalog/catalog-quality-reads.module";
import { stripBidi } from "../manager-sales/msx.text";
import { linkFor } from "./mcx.access";
import { countBy, markPartial, putDerivedCount, putFact, putLink, type Built, type ReadCtx } from "./mcx.built";
import { MCX_LIST_ROWS, MCX_UNKNOWN_PAGE_SIZE } from "./mcx.constants";
import { refOf, TENANT, type McxNs } from "./mcx.refs";

export type UnknownReads = Pick<UnknownItemsService, "listForTenant">;

const SCOPE = "scope";

interface Page {
  readonly rows: readonly UnknownItemRow[];
  readonly complete: boolean;
}

/** The request's stores (already proven inside the caller's scope), else the caller's own scope. */
function scopeOf(rc: ReadCtx): StoreScope {
  return rc.request.storeIds.length > 0 ? { kind: "stores", storeIds: rc.request.storeIds } : resolveStoreScope(rc.context);
}

async function readPage(reads: UnknownReads, rc: ReadCtx, ns: McxNs, status: "pending" | "dismissed", sort: "age_asc" | "age_desc"): Promise<Page> {
  const result = await reads.listForTenant({ tenantId: rc.tenantId, storeScope: scopeOf(rc), status, limit: MCX_UNKNOWN_PAGE_SIZE, sort });
  const readAt = rc.now();
  const complete = result.items.length < MCX_UNKNOWN_PAGE_SIZE;
  rc.built.sources.push({ ns, asOf: readAt, readAt, complete, pagesRead: 1, rowsReturned: result.items.length });
  putFact(rc.built, refOf(ns, SCOPE, "rowsReturned"), { value: result.items.length, unit: "count" });
  if (!complete) {
    rc.built.notices.push("queue_truncated");
    markPartial(rc.built);
  }
  return { rows: result.items, complete };
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());
const keyOf = (row: UnknownItemRow): string => `${row.identifierType}\u0000${row.identifierValue}`;

/** One listed item: its store, identifier type, identifier value (untrusted) and first capture. */
function putItem(built: Built, ns: McxNs, row: UnknownItemRow): void {
  const at = (path: string): string => refOf(ns, row.storeId, `item:${row.id}:${path}`);
  putFact(built, at("store_id"), { value: row.storeId, unit: "ref" });
  putFact(built, at("identifier_type"), { value: row.identifierType, unit: "state", enum: "identifier_type" });
  putFact(built, at("identifier_value"), { value: stripBidi(row.identifierValue), unit: "text" });
  putFact(built, at("encountered_at"), { value: iso(row.encounteredAt), unit: "time" });
}

function finish(rc: ReadCtx, gaps: Built["gaps"]): void {
  rc.built.gaps.push(...gaps, "CG-8");
  putLink(rc.built, linkFor(rc.request.callerRole, "unknown_items"));
}

/** Per store, the pending rows (N-2) of a complete page. */
function putStoreCounts(built: Built, rows: readonly UnknownItemRow[], metric: string): void {
  for (const [store, count] of countBy(rows, (row) => row.storeId)) {
    putFact(built, refOf("ui", store, "store_id"), { value: store, unit: "ref" });
    putDerivedCount(built, refOf("ui", store, metric), count);
  }
}

/** C-03: the pending rows oldest first; per-store counts on a complete page; the oldest items listed. */
export async function readUnknownOverview(reads: UnknownReads, rc: ReadCtx): Promise<void> {
  const page = await readPage(reads, rc, "ui", "pending", "age_asc");
  if (page.complete) putStoreCounts(rc.built, page.rows, "pending.rows");
  for (const row of page.rows.slice(0, MCX_LIST_ROWS)) putItem(rc.built, "ui", row);
  finish(rc, ["CG-2"]);
}

/** C-05: the pending rows first captured in the period (UTC days, applied to the returned rows only, CG-3). */
export async function readUnknownNew(reads: UnknownReads, rc: ReadCtx): Promise<void> {
  const { from, to } = rc.request;
  const page = await readPage(reads, rc, "ui", "pending", "age_desc");
  const start = Date.parse(`${from!}T00:00:00Z`);
  const end = Date.parse(`${to!}T00:00:00Z`) + 86_400_000;
  const inPeriod = page.rows.filter((row) => row.encounteredAt.getTime() >= start && row.encounteredAt.getTime() < end);
  if (page.complete) putStoreCounts(rc.built, inPeriod, "pending.newInPeriod");
  for (const row of inPeriod.slice(0, MCX_LIST_ROWS)) putItem(rc.built, "ui", row);
  finish(rc, ["CG-2", "CG-3"]);
}

/**
 * C-04: identifiers pending at two or more stores (store count N-2, complete page only), and pending
 * rows captured again at a store after the same identifier was dismissed there (FR-005; a pair of
 * returned rows, no count).
 */
export async function readUnknownRecurring(reads: UnknownReads, rc: ReadCtx): Promise<void> {
  const pending = await readPage(reads, rc, "ui", "pending", "age_desc");
  const dismissed = await readPage(reads, rc, "uid", "dismissed", "age_desc");
  rc.built.notices.push("scan_count_unavailable");
  const built = rc.built;

  if (pending.complete) {
    const groups = new Map<string, UnknownItemRow[]>();
    for (const row of pending.rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
    const multi = [...groups.values()].filter((rows) => new Set(rows.map((r) => r.storeId)).size >= 2).slice(0, MCX_LIST_ROWS);
    for (const rows of multi) {
      const first = rows[0]!;
      const at = (path: string): string => refOf("ui", TENANT, `identifier:${first.id}:${path}`);
      putFact(built, at("identifier_type"), { value: first.identifierType, unit: "state", enum: "identifier_type" });
      putFact(built, at("identifier_value"), { value: stripBidi(first.identifierValue), unit: "text" });
      putDerivedCount(built, at("storeCount"), new Set(rows.map((r) => r.storeId)).size);
    }
  }

  let listed = 0;
  for (const row of pending.rows) {
    if (listed >= MCX_LIST_ROWS) break;
    const before = dismissed.rows.find(
      (d) => d.storeId === row.storeId && keyOf(d) === keyOf(row) && d.resolvedAt !== null && d.resolvedAt.getTime() <= row.encounteredAt.getTime(),
    );
    if (before === undefined) continue;
    listed += 1;
    putItem(built, "ui", row);
    putFact(built, refOf("uid", row.storeId, `item:${before.id}:resolved_at`), { value: iso(before.resolvedAt), unit: "time" });
    putFact(built, refOf("ui", row.storeId, `item:${row.id}:dismissed_item`), { value: before.id, unit: "ref" });
  }
  finish(rc, ["CG-1", "CG-2"]);
}

/** C-08: the queue's read time and whether the page holds every row (no figure). */
export async function readUnknownFreshness(reads: UnknownReads, rc: ReadCtx): Promise<void> {
  await readPage(reads, rc, "ui", "pending", "age_desc");
  rc.built.gaps.push("CG-2");
}
