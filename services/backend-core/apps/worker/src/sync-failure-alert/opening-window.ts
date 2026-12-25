/**
 * RTV-93 — the one business-wide alert window: the opening was refused or is late. It is reconciled as one unit, under
 * one lock and from a fresh read, so the two are never open together and a stale observation opens nothing.
 *
 *   * A refusal is sent once. A part offered again and refused again (a new place in the feed), or a new batch, is a new
 *     refusal and opens a new window, also when no sweep ran in between. Another part refused while one already sent is
 *     still refused does not.
 *   * "Late" is sent once per start date: a refusal that hid it for a while does not make it new.
 *
 * It writes only the alert's own window table, on the CALLER's client (its transaction and tenant GUC).
 */
import type { PoolClient } from "pg";

import { openingFailure, type RefusedAttempt } from "../erp-sync";
import { activeStoreZones } from "../stores";
import { tenantName } from "../tenants";

type OpeningFailure = NonNullable<Awaited<ReturnType<typeof openingFailure>>>;

/** An open business-wide window after a reconcile. */
interface OpeningWindow {
  readonly storeId: null;
  readonly storeName: string;
  readonly condition: OpeningFailure["condition"];
  readonly failureCount: number;
  readonly startDate: string;
  readonly windowId: string;
  readonly windowSeq: number;
  readonly justOpened: boolean;
}

interface OpeningReconcile {
  readonly window: OpeningWindow | null;
  readonly cleared: number;
}

interface OpenRow {
  readonly id: string;
  readonly window_seq: number;
  readonly condition_key: string;
  readonly attempt: (Partial<RefusedAttempt> & { startDate?: string }) | null;
}

/** Whether the open window still stands for what is wrong now. */
function sameAttempt(open: OpenRow, current: OpeningFailure): boolean {
  if (open.condition_key !== current.condition) return false;
  if (current.condition === "opening_late") return open.attempt?.startDate === current.startDate;
  if (open.attempt?.batch !== current.attempt.batch) return false;
  const sent = open.attempt.parts ?? {};
  const parts = Object.entries(current.attempt.parts);
  // Still refused at the same place: what was sent still stands. None offered again and refused again.
  return parts.some(([part, place]) => sent[part] === place) && parts.every(([part, place]) => (sent[part] ?? place) === place);
}

/** What the window remembers: every part it has stood for, so a later refusal of one of them is recognised. */
function remembered(open: OpenRow | null, current: OpeningFailure): object {
  if (current.condition === "opening_late") return current.attempt;
  return { batch: current.attempt.batch, parts: { ...open?.attempt?.parts, ...current.attempt.parts } };
}

export async function reconcileOpeningWindow(
  client: PoolClient,
  tenantId: string,
  now: Date,
  newId: () => string,
): Promise<OpeningReconcile> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('sync-failure-alert:' || $1::text, 0))`, [
    `${tenantId}|business`,
  ]);
  const current = await openingFailure(client, tenantId, () => activeStoreZones(client, tenantId, null), now);
  const found = await client.query<OpenRow>(
    `SELECT id, window_seq, condition_key, attempt FROM sync_failure_alert_windows
      WHERE tenant_id = $1 AND store_id IS NULL AND cleared_at IS NULL`,
    [tenantId],
  );
  let open: OpenRow | null = found.rows[0] ?? null;
  let cleared = 0;
  if (open !== null && (current === null || !sameAttempt(open, current))) {
    const r = await client.query(
      `UPDATE sync_failure_alert_windows SET cleared_at = $3 WHERE tenant_id = $1 AND id = $2 AND cleared_at IS NULL`,
      [tenantId, open.id, now],
    );
    cleared = r.rowCount ?? 0;
    open = null;
  }
  if (current === null) return { window: null, cleared };
  const attempt = JSON.stringify(remembered(open, current));
  const shared = {
    storeId: null,
    storeName: await tenantName(client, tenantId),
    condition: current.condition,
    failureCount: current.failureCount,
    startDate: current.startDate,
  } as const;
  if (open !== null) {
    await client.query(
      `UPDATE sync_failure_alert_windows SET last_seen_at = $3, failure_count = $4, attempt = $5::jsonb
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, open.id, now, current.failureCount, attempt],
    );
    return { window: { ...shared, windowId: open.id, windowSeq: open.window_seq, justOpened: false }, cleared };
  }
  if (current.condition === "opening_late" && (await lateAlreadySent(client, tenantId, current.startDate))) {
    return { window: null, cleared };
  }
  const windowId = newId();
  const inserted = await client.query<{ window_seq: number }>(
    `INSERT INTO sync_failure_alert_windows
       (id, tenant_id, store_id, condition_key, window_seq, failure_count, opened_at, last_seen_at, attempt)
     SELECT $1, $2, NULL, $3, COALESCE(max(window_seq), 0) + 1, $4, $5, $5, $6::jsonb
       FROM sync_failure_alert_windows
      WHERE tenant_id = $2 AND store_id IS NULL AND condition_key = $3
     RETURNING window_seq`,
    [windowId, tenantId, current.condition, current.failureCount, now, attempt],
  );
  return { window: { ...shared, windowId, windowSeq: inserted.rows[0]!.window_seq, justOpened: true }, cleared };
}

/** An earlier "late" window of this start date that reached somebody. */
async function lateAlreadySent(client: PoolClient, tenantId: string, startDate: string): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM sync_failure_alert_windows w
       JOIN sync_failure_alert_deliveries d ON d.tenant_id = w.tenant_id AND d.window_id = w.id
      WHERE w.tenant_id = $1 AND w.store_id IS NULL AND w.condition_key = 'opening_late'
        AND w.attempt->>'startDate' = $2 AND d.status = 'delivered'
      LIMIT 1`,
    [tenantId, startDate],
  );
  return (r.rowCount ?? 0) > 0;
}
