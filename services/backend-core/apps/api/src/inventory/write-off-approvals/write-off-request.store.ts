/**
 * Approval request persistence: Jira RTV-28, RTV-46. Write-offs, returns to a supplier and transfers closed short share one
 * list; `kind` says which. Raw SQL on the tenant-context client (FORCE RLS: every
 * statement sees only the caller's tenant). The service owns the transaction, the locks and the rules.
 *
 * "Same stock" is the same product, location, status and batch. A line with no product is compared with nothing.
 */
import type { InventoryStatus } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { formatQuantity, parseQuantity } from '../../common/quantity/decimal-quantity';
import type { ApprovalCause, RequestKind, UnknownValueCause } from './write-off-limit.rules';

/** A waiting request can be approved for this long; after it, it reads as `expired`. */
const REQUEST_LIFETIME_DAYS = 30;

export const LIVE_SQL = `r.created_at > now() - interval '${REQUEST_LIFETIME_DAYS} days'`;
/** The state a reader sees: `expired` is worked out, never stored. */
const STATE_SQL = `CASE WHEN r.state = 'pending' AND NOT (${LIVE_SQL}) THEN 'expired' ELSE r.state END`;

export const REQUEST_STATES = ['pending', 'expired', 'recorded', 'approved', 'rejected', 'cancelled'] as const;
export type RequestState = (typeof REQUEST_STATES)[number];
export type LineKind = 'event' | 'counted_shortage' | 'supplier_return' | 'short_close';

/**
 * Why a request cannot be approved: stock of a line was counted, is being counted, or was moved after the request; or, for
 * the whole request, goods of the transfer arrived meanwhile, or the supplier return is no longer possible.
 */
export type BlockCause = 'counted' | 'count_in_progress' | 'moved' | 'transfer_changed' | 'return_no_longer_possible';
export type OverlapKind = 'write_off' | 'move' | 'count' | 'supplier_return';

export interface RequestRow {
  readonly id: string;
  readonly kind: RequestKind;
  readonly storeId: string;
  readonly state: RequestState;
  readonly note: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly createdAtKey: string;
  readonly expiresAt: Date;
  readonly approvalCause: ApprovalCause | null;
  readonly limitMode: 'limit' | 'none';
  readonly limitAmount: string | null;
  readonly replacesRequestId: string | null;
  /** Whoever dispatched the transfer of a short close; null for the other kinds. */
  readonly barredApproverId: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly decisionReason: string | null;
}

export interface LineRow {
  readonly requestId: string;
  readonly lineNo: number;
  readonly kind: LineKind;
  readonly tenantProductRef: string | null;
  readonly stockLocationId: string;
  readonly inventoryStatus: InventoryStatus;
  readonly trackingIdentityId: string | null;
  /** The batch's code, or null. */
  readonly trackingCode: string | null;
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly reason: string;
  readonly occurredAt: Date;
  readonly unitPrice: string | null;
  readonly currencyCode: string | null;
  readonly lineValue: string | null;
  readonly unknownValueCause: UnknownValueCause | null;
}

export interface BlockRow {
  readonly requestId: string;
  /** Null when the whole request is blocked. */
  readonly lineNo: number | null;
  readonly cause: BlockCause;
}

/** Another write-off, supplier return, move or count of the same goods that may already include this line's loss. */
export interface OverlapRow {
  readonly requestId: string;
  readonly lineNo: number;
  readonly id: string;
  readonly kind: OverlapKind;
  /** False: another request that still waits. */
  readonly committed: boolean;
  /** How much it took away; null for a count. */
  readonly quantity: string | null;
  readonly at: Date;
}

const REQUEST_COLUMNS = `r.id::text AS id, r.kind, r.store_id::text AS "storeId", ${STATE_SQL} AS state, r.note,
  r.created_by::text AS "createdBy", r.created_at AS "createdAt",
  to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAtKey",
  r.created_at + interval '${REQUEST_LIFETIME_DAYS} days' AS "expiresAt", r.approval_cause AS "approvalCause",
  r.limit_mode AS "limitMode", r.limit_amount::text AS "limitAmount",
  r.replaces_request_id::text AS "replacesRequestId", r.barred_approver_id::text AS "barredApproverId", r.decided_by::text AS "decidedBy", r.decided_at AS "decidedAt",
  r.decision_reason AS "decisionReason"`;

/**
 * Line `c` of a Count Session took no shortage off the book: it was skipped or refused. One refusal is different: a line
 * is refused for `count_up_without_valuation_history` only when the shelf held as much as the book, or more (RTV-32), so
 * the count did see the product and there was no shortage to take off.
 */
const LINE_UNCORRECTED_SQL = `(c.refusal_code IS NOT NULL AND c.refusal_code <> 'count_up_without_valuation_history')`;

/** When Count Session `s` last counted product `product`: line `c` of it, without the counts a recount threw away. */
const lastCountedSql = (product: string): string => `(
               SELECT max(o.counted_at) FROM count_observations o
                WHERE o.session_id = s.id AND o.tenant_product_ref = ${product} AND o.seq > c.reset_after_seq)`;

/**
 * A Count Session already saw the loss of line `l` of request `r`: it was cut or approved after the request, or the loss is
 * not later than its last count (the shelf is counted some time after the cut, RTV-37). True as well when the count found
 * no difference. A line left uncorrected (`LINE_UNCORRECTED_SQL`) still has its loss to be taken off.
 */
const COUNTED_IN_SESSION_SQL = `EXISTS (
    SELECT 1 FROM count_sessions s
      LEFT JOIN count_session_lines c ON c.session_id = s.id AND c.tenant_product_ref = l.tenant_product_ref
     WHERE s.tenant_id = r.tenant_id AND s.store_id = r.store_id AND l.tenant_product_ref = ANY(s.scope_product_ids)
       AND s.state <> 'cancelled' AND NOT ${LINE_UNCORRECTED_SQL}
       AND ((s.cut_snapshot IS NOT NULL AND pg_visible_in_snapshot(r.writer_xid, s.cut_snapshot))
         OR s.approved_at >= r.created_at
         OR (s.approved_at IS NOT NULL AND l.occurred_at <= ${lastCountedSql('l.tenant_product_ref')})))`;

/**
 * Why line `l` of request `r` is blocked, or null. "After the request" follows commits, not clocks: what the request's
 * snapshot does not show came after it, and a cut whose snapshot shows the request's transaction came after the request.
 *
 * A short close moves no stock at the store, so nothing there blocks it. The supplier's credit depends on a return, so a
 * finished count or a move only has to be confirmed (`requestOverlaps`); a count in progress blocks it until it ends.
 */
const BLOCK_SQL = `CASE
  WHEN l.tenant_product_ref IS NULL OR r.kind = 'transfer_short_close' THEN NULL
  WHEN EXISTS (
    SELECT 1 FROM count_sessions s
     WHERE s.tenant_id = r.tenant_id AND s.store_id = r.store_id AND l.tenant_product_ref = ANY(s.scope_product_ids)
       AND s.state IN ('cut_taken', 'submitted')) THEN 'count_in_progress'
  WHEN r.kind = 'supplier_return' THEN NULL
  WHEN ${COUNTED_IN_SESSION_SQL} THEN 'counted'
  WHEN EXISTS (
    SELECT 1 FROM stock_counts c
     WHERE c.tenant_id = r.tenant_id AND c.store_id = r.store_id AND c.tenant_product_ref = l.tenant_product_ref
       AND NOT pg_visible_in_snapshot(c.writer_xid, r.request_snapshot)) THEN 'counted'
  WHEN EXISTS (
    SELECT 1 FROM stock_movements m
     WHERE m.tenant_id = r.tenant_id AND m.store_id = r.store_id AND m.tenant_product_ref = l.tenant_product_ref
       AND m.stock_location_id = l.stock_location_id AND m.inventory_status = l.inventory_status
       AND m.tracking_identity_id IS NOT DISTINCT FROM l.tracking_identity_id
       AND m.event_type = 'adjustment' AND m.quantity < 0
       AND NOT pg_visible_in_snapshot(m.writer_xid, r.request_snapshot)
       AND NOT EXISTS (SELECT 1 FROM write_off_records w WHERE w.movement_id = m.id)) THEN 'moved'
  END`;

/** The transfer of short close `r` no longer has exactly the requested quantities on the way: goods arrived, or it was closed. */
const TRANSFER_CHANGED_SQL = `(r.kind = 'transfer_short_close' AND NOT EXISTS (
    SELECT 1 FROM transfer_short_close_requests s JOIN shipment_transfers t ON t.id = s.transfer_id
     WHERE s.request_id = r.id AND t.state IN ('in_transit', 'partially_received')
       AND NOT EXISTS (
         SELECT 1 FROM shipment_transfer_lines x
           LEFT JOIN write_off_request_lines q ON q.request_id = r.id AND q.line_no = x.line_seq
          WHERE x.transfer_id = t.id
            AND x.dispatched_quantity - x.received_quantity - x.short_closed_quantity <> COALESCE(q.quantity, 0))))`;

/** What the caller may see and do, for the list and its counts. */
export interface RequestReader {
  readonly tenantId: string;
  readonly userId: string;
  /** Null: every store of the tenant. */
  readonly storeIds: readonly string[] | null;
  /** The caller is an owner or tenant admin by their own membership. */
  readonly isSenior: boolean;
  /** The caller's own membership role lets them approve at all. */
  readonly isDecider: boolean;
  /** Everybody who is an owner or tenant admin now. */
  readonly seniorIds: readonly string[];
  /** The stores where the caller may decide, when not every store: a deleted one takes access to all stores. */
  readonly decidesAt: readonly string[] | null;
}

/** $1 tenant, $2 caller, $3 stores, $4 caller is senior. An expired request is for its recorder and for seniors. */
const VISIBLE_SQL = `r.tenant_id = $1::uuid AND ($3::uuid[] IS NULL OR r.store_id = ANY($3::uuid[]))
  AND (${STATE_SQL} <> 'expired' OR r.created_by = $2::uuid OR $4::boolean)`;

function readerParams(reader: RequestReader): unknown[] {
  return [reader.tenantId, reader.userId, reader.storeIds, reader.isSenior];
}

export interface ListQuery {
  readonly state: RequestState;
  /** Only waiting requests the caller may approve, by role: a blocked one is still listed. */
  readonly canApprove: boolean;
  readonly after: { readonly createdAtKey: string; readonly id: string } | null;
  readonly limit: number;
}

/** Waiting and expired requests oldest first; decided ones newest first. */
export async function listRequests(client: PoolClient, reader: RequestReader, query: ListQuery): Promise<RequestRow[]> {
  const oldestFirst = query.state === 'pending' || query.state === 'expired';
  const [compare, direction] = oldestFirst ? ['>', 'ASC'] : ['<', 'DESC'];
  const r = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS}
       FROM write_off_requests r
      WHERE ${VISIBLE_SQL} AND ${STATE_SQL} = $5
        AND (NOT $6::boolean OR ($7::boolean AND r.state = 'pending' AND ${LIVE_SQL} AND r.created_by <> $2::uuid
             AND r.barred_approver_id IS DISTINCT FROM $2::uuid AND ($12::uuid[] IS NULL OR r.store_id = ANY($12::uuid[]))
             AND ($4::boolean OR r.created_by = ANY($8::uuid[])
                  OR (r.kind <> 'transfer_short_close'
                      AND NOT EXISTS (SELECT 1 FROM write_off_request_lines l WHERE l.request_id = r.id
                                       AND l.inventory_status IN ('damaged', 'expired', 'quality_hold', 'recall_hold'))))))
        AND ($9::timestamptz IS NULL OR (r.created_at, r.id) ${compare} ($9::timestamptz, $10::uuid))
      ORDER BY r.created_at ${direction}, r.id ${direction}
      LIMIT $11`,
    [
      ...readerParams(reader),
      query.state,
      query.canApprove,
      reader.isDecider,
      reader.seniorIds,
      query.after?.createdAtKey ?? null,
      query.after?.id ?? null,
      query.limit,
      reader.decidesAt,
    ],
  );
  return r.rows;
}

export interface WaitingSummary {
  readonly waitingCount: number;
  readonly blockedCount: number;
  readonly oldestWaitingAt: Date | null;
  readonly ownExpiredCount: number;
  /** The waiting supplier returns that `blockedCount` leaves out: purchasing knows whether they are still possible. */
  readonly unblockedReturnIds: readonly string[];
}

export async function waitingSummary(client: PoolClient, reader: RequestReader): Promise<WaitingSummary> {
  const r = await client.query<WaitingSummary>(
    `SELECT count(*) FILTER (WHERE x.live)::int AS "waitingCount",
            count(*) FILTER (WHERE x.live AND x.blocked)::int AS "blockedCount",
            min(x.created_at) FILTER (WHERE x.live) AS "oldestWaitingAt",
            count(*) FILTER (WHERE NOT x.live AND x.created_by = $2::uuid)::int AS "ownExpiredCount",
            COALESCE(array_agg(x.id::text) FILTER (WHERE x.live AND NOT x.blocked AND x.kind = 'supplier_return'), '{}')
              AS "unblockedReturnIds"
       FROM (SELECT r.id, r.kind, r.created_at, r.created_by, ${LIVE_SQL} AS live,
                    ${TRANSFER_CHANGED_SQL} OR EXISTS (SELECT 1 FROM write_off_request_lines l
                             WHERE l.request_id = r.id AND (${BLOCK_SQL}) IS NOT NULL) AS blocked
               FROM write_off_requests r
              WHERE ${VISIBLE_SQL} AND r.state = 'pending') x`,
    readerParams(reader),
  );
  return r.rows[0]!;
}

/** One request the caller may see, at the store of the path. */
export async function findRequest(
  client: PoolClient,
  reader: RequestReader,
  storeId: string,
  requestId: string,
): Promise<RequestRow | undefined> {
  const r = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM write_off_requests r
      WHERE ${VISIBLE_SQL} AND r.store_id = $5::uuid AND r.id = $6::uuid`,
    [...readerParams(reader), storeId, requestId],
  );
  return r.rows[0];
}

/** The kind of a request of the store; it never changes, so a decision reads it before it takes any lock. */
export async function requestKind(
  client: PoolClient,
  at: { readonly tenantId: string; readonly storeId: string },
  requestId: string,
): Promise<RequestKind | undefined> {
  const r = await client.query<{ kind: RequestKind }>(
    `SELECT kind FROM write_off_requests WHERE tenant_id = $1 AND store_id = $2 AND id = $3`,
    [at.tenantId, at.storeId, requestId],
  );
  return r.rows[0]?.kind;
}

/** Those of `requestIds` that still wait and have not expired. */
export async function liveRequestIds(client: PoolClient, requestIds: readonly string[]): Promise<string[]> {
  if (requestIds.length === 0) return [];
  const r = await client.query<{ id: string }>(
    `SELECT r.id::text AS id FROM write_off_requests r WHERE r.id = ANY($1::uuid[]) AND r.state = 'pending' AND ${LIVE_SQL}`,
    [requestIds],
  );
  return r.rows.map((row) => row.id);
}

/** The request row, locked: decisions on one request run one at a time. */
export async function lockRequest(
  client: PoolClient,
  at: { readonly tenantId: string; readonly storeId: string },
  requestId: string,
): Promise<RequestRow | undefined> {
  const locked = await client.query(
    `SELECT 1 FROM write_off_requests WHERE tenant_id = $1 AND store_id = $2 AND id = $3 FOR UPDATE`,
    [at.tenantId, at.storeId, requestId],
  );
  if (locked.rows.length === 0) return undefined;
  const r = await client.query<RequestRow>(`SELECT ${REQUEST_COLUMNS} FROM write_off_requests r WHERE r.id = $1`, [requestId]);
  return r.rows[0];
}

export async function requestLines(client: PoolClient, requestIds: readonly string[]): Promise<LineRow[]> {
  if (requestIds.length === 0) return [];
  const r = await client.query<LineRow>(
    `SELECT l.request_id::text AS "requestId", l.line_no::int AS "lineNo", l.kind,
            l.tenant_product_ref::text AS "tenantProductRef", l.stock_location_id::text AS "stockLocationId",
            l.inventory_status AS "inventoryStatus", l.tracking_identity_id::text AS "trackingIdentityId",
            i.code AS "trackingCode", l.quantity::text AS quantity, l.stocking_unit AS "stockingUnit", l.reason,
            l.occurred_at AS "occurredAt", l.unit_price::text AS "unitPrice", l.currency_code AS "currencyCode",
            l.line_value::text AS "lineValue", l.unknown_value_cause AS "unknownValueCause"
       FROM write_off_request_lines l
       LEFT JOIN tracking_identities i ON i.id = l.tracking_identity_id
      WHERE l.request_id = ANY($1::uuid[])
      ORDER BY l.request_id, l.line_no`,
    [requestIds],
  );
  return r.rows;
}

/**
 * RTV-43: whether an approved Count Session counted the product after a loss that is recorded by hand now, so the count
 * already took it off. `occurredAt` null: now. The caller holds the stock lock, which an approval takes too.
 */
export async function lossAlreadyCounted(
  client: PoolClient,
  loss: { readonly storeId: string; readonly productId: string; readonly occurredAt: string | null },
): Promise<boolean> {
  const r = await client.query<{ counted: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM count_sessions s
         JOIN count_session_lines c ON c.session_id = s.id AND c.tenant_product_ref = $2::uuid
        WHERE s.store_id = $1 AND s.approved_at IS NOT NULL AND s.state <> 'cancelled' AND NOT ${LINE_UNCORRECTED_SQL}
          AND COALESCE($3::timestamptz, now()) <= ${lastCountedSql('$2::uuid')}) AS counted`,
    [loss.storeId, loss.productId, loss.occurredAt],
  );
  return r.rows[0]?.counted === true;
}

/** The lines of a request that is being recorded whose loss an approved Count Session already saw. */
export async function linesAlreadyCounted(client: PoolClient, requestId: string): Promise<number[]> {
  const r = await client.query<{ line_no: number }>(
    `SELECT l.line_no::int AS line_no FROM write_off_requests r JOIN write_off_request_lines l ON l.request_id = r.id
      WHERE r.id = $1 AND ${COUNTED_IN_SESSION_SQL} ORDER BY 1`,
    [requestId],
  );
  return r.rows.map((row) => row.line_no);
}

/** The blocked lines of waiting requests, and the short closes whose transfer changed. */
export async function requestBlocks(client: PoolClient, requestIds: readonly string[]): Promise<BlockRow[]> {
  if (requestIds.length === 0) return [];
  const r = await client.query<BlockRow>(
    `SELECT * FROM (
       SELECT r.id::text AS "requestId", l.line_no::int AS "lineNo", ${BLOCK_SQL} AS cause
         FROM write_off_requests r JOIN write_off_request_lines l ON l.request_id = r.id
        WHERE r.id = ANY($1::uuid[]) AND r.state = 'pending'
       UNION ALL
       SELECT r.id::text, NULL, 'transfer_changed' FROM write_off_requests r
        WHERE r.id = ANY($1::uuid[]) AND r.state = 'pending' AND ${TRANSFER_CHANGED_SQL}) x
      WHERE x.cause IS NOT NULL
      ORDER BY 1, 2`,
    [requestIds],
  );
  return r.rows;
}

/** No overlap lies further back than this before its request. */
const OVERLAP_WINDOW_DAYS = 365;

/**
 * The overlaps of waiting requests; a short close has none, because it moves no stock at the store. The window opens at the
 * earlier of the loss and 24 hours before the request, by the times the server recorded, and has no end: a write-off
 * committed after the request overlaps too. A count matches by product only, because it names no location, status or batch.
 *
 * A move or a count after a write-off request is not an overlap but a block (`requestBlocks`). A supplier return is never
 * blocked by one, so every move and count since the goods left, or since the request when they had not, is an overlap of it.
 * Two supplier returns do not overlap: the receipt limits them.
 */
export async function requestOverlaps(client: PoolClient, requestIds: readonly string[]): Promise<OverlapRow[]> {
  if (requestIds.length === 0) return [];
  const r = await client.query<OverlapRow>(
    `WITH line AS (
       SELECT r.id AS request_id, r.kind, l.line_no, r.tenant_id, r.store_id, r.request_snapshot, l.tenant_product_ref,
              l.stock_location_id, l.inventory_status, l.tracking_identity_id,
              GREATEST(l.occurred_at, r.created_at - interval '${OVERLAP_WINDOW_DAYS} days') AS left_at,
              GREATEST(LEAST(l.occurred_at, r.created_at - interval '24 hours'),
                       r.created_at - interval '${OVERLAP_WINDOW_DAYS} days') AS opens_at
         FROM write_off_requests r JOIN write_off_request_lines l ON l.request_id = r.id
        WHERE r.id = ANY($1::uuid[]) AND r.state = 'pending' AND r.kind <> 'transfer_short_close'
          AND l.tenant_product_ref IS NOT NULL),
     movement AS (
       SELECT line.request_id, line.kind, line.line_no, line.left_at, m.id, m.event_ref_id, m.event_type, m.quantity, m.received_at,
              pg_visible_in_snapshot(m.writer_xid, line.request_snapshot) AS before_request,
              w.movement_id IS NOT NULL AS is_write_off, w.source, w.request_id AS other_request_id
         FROM line
         JOIN stock_movements m
           ON m.tenant_id = line.tenant_id AND m.store_id = line.store_id
          AND m.tenant_product_ref = line.tenant_product_ref AND m.stock_location_id = line.stock_location_id
          AND m.inventory_status = line.inventory_status
          AND m.tracking_identity_id IS NOT DISTINCT FROM line.tracking_identity_id
          AND m.quantity < 0 AND m.received_at >= line.opens_at
         LEFT JOIN write_off_records w ON w.movement_id = m.id
        WHERE w.movement_id IS NOT NULL OR m.event_type = 'adjustment'
           OR (m.event_type = 'purchase_return' AND line.kind = 'write_off'))
     SELECT request_id::text AS "requestId", line_no::int AS "lineNo",
            COALESCE(other_request_id, id)::text AS id, 'write_off' AS kind, true AS committed,
            (-quantity)::text AS quantity, received_at AS at
       FROM movement WHERE is_write_off AND source <> 'count'
     UNION ALL
     SELECT request_id::text, line_no::int, event_ref_id::text, 'supplier_return', true, (-sum(quantity))::text, max(received_at)
       FROM movement WHERE event_type = 'purchase_return' GROUP BY request_id, line_no, event_ref_id
     UNION ALL
     SELECT request_id::text, line_no::int, event_ref_id::text, 'move', true, (-quantity)::text, received_at
       FROM movement
      WHERE event_type = 'adjustment' AND NOT is_write_off
        AND CASE kind WHEN 'write_off' THEN before_request ELSE received_at >= left_at OR NOT before_request END
     UNION ALL
     SELECT line.request_id::text, line.line_no::int, c.id::text, 'count', true, NULL, c.created_at
       FROM line JOIN stock_counts c
         ON c.tenant_id = line.tenant_id AND c.store_id = line.store_id AND c.tenant_product_ref = line.tenant_product_ref
        AND CASE line.kind WHEN 'write_off'
              THEN c.created_at >= line.opens_at AND pg_visible_in_snapshot(c.writer_xid, line.request_snapshot)
              ELSE (c.created_at >= line.left_at OR NOT pg_visible_in_snapshot(c.writer_xid, line.request_snapshot))
                   AND NOT EXISTS (SELECT 1 FROM count_session_lines s WHERE s.stock_count_id = c.id) END
     UNION ALL
     SELECT line.request_id::text, line.line_no::int, s.id::text, 'count', true, NULL, seen.last_at
       FROM line
       JOIN count_sessions s
         ON s.tenant_id = line.tenant_id AND s.store_id = line.store_id AND line.tenant_product_ref = ANY(s.scope_product_ids)
        AND s.approved_at IS NOT NULL AND s.state <> 'cancelled'
       JOIN count_session_lines c ON c.session_id = s.id AND c.tenant_product_ref = line.tenant_product_ref AND NOT ${LINE_UNCORRECTED_SQL}
      CROSS JOIN LATERAL (
        SELECT max(o.counted_at) AS last_at FROM count_observations o
         WHERE o.session_id = s.id AND o.tenant_product_ref = line.tenant_product_ref AND o.seq > c.reset_after_seq) seen
      WHERE line.kind = 'supplier_return' AND seen.last_at >= line.left_at
     UNION ALL
     SELECT line.request_id::text, line.line_no::int, r.id::text, r.kind, false, l.quantity::text, r.created_at
       FROM line
       JOIN write_off_request_lines l
         ON l.tenant_id = line.tenant_id AND l.store_id = line.store_id
        AND l.tenant_product_ref = line.tenant_product_ref AND l.stock_location_id = line.stock_location_id
        AND l.inventory_status = line.inventory_status
        AND l.tracking_identity_id IS NOT DISTINCT FROM line.tracking_identity_id
       JOIN write_off_requests r ON r.id = l.request_id AND r.id <> line.request_id
      WHERE r.state = 'pending' AND ${LIVE_SQL} AND r.kind <> 'transfer_short_close'
        AND (r.kind = 'write_off' OR line.kind = 'write_off')
      ORDER BY 1, 2, 7, 3`,
    [requestIds],
  );
  return r.rows;
}

/** The overlaps the approver confirmed, for requests that are approved. */
export async function confirmedOverlapIds(client: PoolClient, requestIds: readonly string[]): Promise<Map<string, string[]>> {
  const ids = new Map<string, string[]>();
  if (requestIds.length === 0) return ids;
  const r = await client.query<{ requestId: string; id: string }>(
    `SELECT request_id::text AS "requestId", overlap_id::text AS id FROM write_off_request_overlaps
      WHERE request_id = ANY($1::uuid[]) ORDER BY 1, 2`,
    [requestIds],
  );
  for (const row of r.rows) ids.set(row.requestId, [...(ids.get(row.requestId) ?? []), row.id]);
  return ids;
}

export interface NewRequest {
  readonly id: string;
  readonly kind: RequestKind;
  readonly tenantId: string;
  readonly storeId: string;
  readonly state: 'recorded' | 'pending';
  readonly note: string | null;
  readonly createdBy: string;
  readonly approvalCause: ApprovalCause | null;
  readonly limitMode: 'limit' | 'none';
  readonly limitAmount: string | null;
  readonly replacesRequestId: string | null;
  readonly barredApproverId: string | null;
}

export type NewLine = Omit<LineRow, 'requestId' | 'trackingCode' | 'occurredAt'> & { readonly occurredAt: string };

export async function insertRequest(client: PoolClient, request: NewRequest, lines: readonly NewLine[]): Promise<void> {
  await client.query(
    `INSERT INTO write_off_requests
       (id, tenant_id, store_id, state, note, created_by, approval_cause, limit_mode, limit_amount, replaces_request_id,
        kind, barred_approver_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric, $10, $11, $12)`,
    [
      request.id,
      request.tenantId,
      request.storeId,
      request.state,
      request.note,
      request.createdBy,
      request.approvalCause,
      request.limitMode,
      request.limitAmount,
      request.replacesRequestId,
      request.kind,
      request.barredApproverId,
    ],
  );
  await client.query(
    `INSERT INTO write_off_request_lines
       (request_id, tenant_id, store_id, line_no, kind, tenant_product_ref, stock_location_id, inventory_status,
        tracking_identity_id, quantity, stocking_unit, reason, occurred_at, unit_price, currency_code, line_value,
        unknown_value_cause)
     SELECT $1, $2, $3, x."lineNo", x.kind, x."tenantProductRef", x."stockLocationId", x."inventoryStatus",
            x."trackingIdentityId", x.quantity, x."stockingUnit", x.reason, x."occurredAt", x."unitPrice",
            x."currencyCode", x."lineValue", x."unknownValueCause"
       FROM jsonb_to_recordset($4::jsonb) AS x(
         "lineNo" smallint, kind text, "tenantProductRef" uuid, "stockLocationId" uuid, "inventoryStatus" text,
         "trackingIdentityId" uuid, quantity numeric, "stockingUnit" text, reason text, "occurredAt" timestamptz,
         "unitPrice" numeric, "currencyCode" text, "lineValue" numeric, "unknownValueCause" text)`,
    [request.id, request.tenantId, request.storeId, JSON.stringify(lines)],
  );
}

export async function decideRequest(
  client: PoolClient,
  requestId: string,
  decision: {
    readonly state: 'approved' | 'rejected' | 'cancelled';
    readonly decidedBy: string;
    readonly reason: string | null;
  },
): Promise<void> {
  await client.query(
    `UPDATE write_off_requests SET state = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1`,
    [requestId, decision.state, decision.decidedBy, decision.reason],
  );
}

/** Whether the request can still be approved at this moment. `now()` stands still in a transaction that waited for a lock. */
export async function isStillLive(client: PoolClient, requestId: string): Promise<boolean> {
  const r = await client.query<{ live: boolean }>(
    `SELECT created_at > clock_timestamp() - interval '${REQUEST_LIFETIME_DAYS} days' AS live FROM write_off_requests WHERE id = $1`,
    [requestId],
  );
  return r.rows[0]?.live === true;
}

export async function storeConfirmedOverlaps(
  client: PoolClient,
  at: { readonly tenantId: string; readonly storeId: string; readonly requestId: string },
  overlaps: ReadonlyArray<Pick<OverlapRow, 'id' | 'kind' | 'committed'>>,
): Promise<void> {
  if (overlaps.length === 0) return;
  await client.query(
    `INSERT INTO write_off_request_overlaps (request_id, tenant_id, store_id, overlap_id, kind, committed)
     SELECT $1, $2, $3, x.id, x.kind, x.committed
       FROM jsonb_to_recordset($4::jsonb) AS x(id uuid, kind text, committed boolean)`,
    [at.requestId, at.tenantId, at.storeId, JSON.stringify(overlaps)],
  );
}

/**
 * Whether the latest approved count of the product left it uncorrected, so its shortage has no other way out than a
 * request (`LINE_UNCORRECTED_SQL`).
 */
export async function lastCountLeftUncorrected(client: PoolClient, storeId: string, productId: string): Promise<boolean> {
  const r = await client.query<{ uncorrected: boolean }>(
    `SELECT ${LINE_UNCORRECTED_SQL} AS uncorrected
       FROM count_sessions s
       JOIN count_session_lines c ON c.session_id = s.id AND c.tenant_product_ref = $2
      WHERE s.store_id = $1 AND s.approved_at IS NOT NULL AND s.state <> 'cancelled'
      ORDER BY s.approved_at DESC, s.id DESC LIMIT 1`,
    [storeId, productId],
  );
  return r.rows[0]?.uncorrected === true;
}

/** The quantity as the movement writes it: signed, 4 decimals. */
export function takenOut(quantity: string): string {
  return formatQuantity(-parseQuantity(quantity));
}

/**
 * RTV-77: the named batch's recorded stock in the request's store, at the line's location and status, summed as the batch
 * picker does (`write-off-batches`). It may be zero or below. Only lines that name a batch and take stock from the store.
 */
export async function recordedBatchQuantities(
  client: PoolClient,
  requestIds: readonly string[],
): Promise<ReadonlyArray<{ readonly requestId: string; readonly lineNo: number; readonly quantity: string }>> {
  if (requestIds.length === 0) return [];
  const found = await client.query<{ requestId: string; lineNo: number; quantity: string }>(
    `SELECT r.id::text AS "requestId", l.line_no AS "lineNo",
            COALESCE(SUM(m.quantity), 0)::numeric(19,4)::text AS quantity
       FROM write_off_requests r
       JOIN write_off_request_lines l ON l.request_id = r.id
       LEFT JOIN stock_movements m
         ON m.tenant_id = r.tenant_id AND m.store_id = r.store_id AND m.tenant_product_ref = l.tenant_product_ref
        AND m.tracking_identity_id = l.tracking_identity_id AND m.stock_location_id = l.stock_location_id
        AND COALESCE(m.inventory_status, 'sellable') = l.inventory_status
      WHERE r.id = ANY($1::uuid[]) AND l.tracking_identity_id IS NOT NULL AND l.kind <> 'short_close'
      GROUP BY r.id, l.line_no`,
    [requestIds],
  );
  return found.rows;
}
