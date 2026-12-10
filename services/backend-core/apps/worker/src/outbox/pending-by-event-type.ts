/**
 * RT-1551 — the `outbox_pending_total` gauge's read, owned by `outbox` (module-map.json:
 * `outbox_events`). Moved verbatim from observability/metrics/worker.metrics.ts (T595 PR-B-2).
 *
 * It runs on the CALLER's client: the gauge registrar in worker.metrics.ts wraps it in the
 * platform-admin context (that RT-1389 allowlisted site stays there), so the outbox RLS policy lets
 * the SELECT aggregate across tenants. The worker
 * root binds it to the `OUTBOX_PENDING_ROWS` token; observability never imports outbox (outbox already
 * imports observability, RT-1454).
 */
import type { OutboxPendingRow } from "../observability/metrics/worker.metrics";

/**
 * Bounded list of `delivery_state` values that contribute to the pending gauge. `delivered` is
 * terminal (success); `dead_lettered` is terminal and separately tracked by
 * `outbox_dead_letter_total`. Including either would double-count.
 *
 * Mirrors the runtime check pinned by `drainer.processor.ts` and the CHECK constraint in
 * `packages/db/drizzle/0006_outbox_events.sql` (delivery_state must be one of: 'pending','claimed',
 * 'delivered','failed','dead_lettered').
 */
const PENDING_DELIVERY_STATES = ["pending", "claimed", "failed"] as const;

/** The minimal client the read needs (the lazily required `runWithTenantContext` gives one). */
export interface PendingRowsClient {
  query(sql: string, values?: unknown[]): Promise<{ rows: Array<{ event_type: string; count: string }> }>;
}

/**
 * RT-1765 (PERF-WK-05): each branch's predicate is written as the exact literal predicate of an
 * existing partial index, so the planner can prove the index applies:
 *   - `delivery_state IN ('pending', 'failed')` = `outbox_events_drainer_claim_idx` (0006);
 *   - `delivery_state = 'claimed'`             = `outbox_events_stale_claim_idx` (0028).
 * The former `delivery_state = ANY($1::text[])` over all three states matched neither index, so
 * every scrape sequentially scanned the whole table, delivered history included. The literals are
 * pinned to PENDING_DELIVERY_STATES by `pending-gauge-query.integration.spec.ts`.
 */
export const PENDING_BY_EVENT_TYPE_SQL = `SELECT event_type, SUM(n)::text AS count
  FROM (
    SELECT event_type, COUNT(*) AS n
      FROM outbox_events
     WHERE delivery_state IN ('pending', 'failed')
     GROUP BY event_type
    UNION ALL
    SELECT event_type, COUNT(*) AS n
      FROM outbox_events
     WHERE delivery_state = 'claimed'
     GROUP BY event_type
  ) per_state
 GROUP BY event_type`;

/** The states PENDING_BY_EVENT_TYPE_SQL counts; exported for the equivalence spec. */
export const PENDING_STATES: readonly string[] = PENDING_DELIVERY_STATES;

/** Pending outbox events per `event_type` (pending, claimed, failed). */
export async function pendingOutboxByEventType(client: PendingRowsClient): Promise<OutboxPendingRow[]> {
  const result = await client.query(PENDING_BY_EVENT_TYPE_SQL);
  return result.rows.map((r) => ({
    event_type: r.event_type,
    count: Number(r.count),
  }));
}
