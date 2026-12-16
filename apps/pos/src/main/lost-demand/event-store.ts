/**
 * RT-1836 — the `lost_demand_events` store (migration 0076) on the production `DatabaseHandle`.
 *
 * One row per cashier action (no client cap: Backend-Core keeps the daily cap). A row is `pending` until
 * Backend-Core answers 2xx (`sent`) or a final refusal (`refused`); a retryable answer bumps `attempts` and
 * moves `next_attempt_at`. The table's CHECKs hold exactly one subject column, the one `item_kind` names.
 *
 * Scope (as the audit, sale and unknown-item outboxes, RT-221): only the current pairing's rows are listed.
 * An earlier pairing's rows are held, never sent under the new identity.
 *
 * RT-1845 (migration 0077): a row recorded in an admitted cashier session keeps that cashier's `users.id`
 * (`cashier_user_id`). Such rows go on the device path (the device token plus the cashier claim), whoever is
 * signed in at send time; every other row (NULL) keeps the operator-envelope path. `listDue` lists one path.
 *
 * Statements are prepared lazily: the table exists only after migration 0076 (the column after 0077).
 */
import type { DatabaseHandle } from '../db/client.js';
import type { LostDemandReason, LostDemandSubject } from '../../shared/lost-demand/types.js';

export interface LostDemandScope {
  readonly tenantId: string;
  readonly branchId: string;
  readonly terminalId: string;
}

export interface EnqueueLostDemandInput {
  /** UUIDv7 minted by the caller; also the `Idempotency-Key`. */
  readonly clientEventId: string;
  readonly scope: LostDemandScope;
  readonly subject: LostDemandSubject;
  readonly reason: LostDemandReason;
  readonly quantity: number;
  /** The store business day (YYYY-MM-DD) of the action. */
  readonly businessDay: string;
  /** ISO instant of the action; the row is due at once. */
  readonly at: string;
  /** RT-1845: the admitted cashier who recorded it (lower-case UUID), or null (envelope path). */
  readonly cashierUserId: string | null;
}

/** Which credential a row is sent with (RT-1845). */
export type LostDemandPath = 'device' | 'envelope';

/** A due row, as the client sends it. */
export interface PendingLostDemand {
  readonly client_event_id: string;
  readonly reason: LostDemandReason;
  readonly subject: LostDemandSubject;
  readonly quantity: number;
  readonly business_day: string;
  readonly captured_at: string;
  readonly attempts: number;
  /** RT-1845: set on device-path rows only. */
  readonly cashier_user_id: string | null;
}

export interface LostDemandStore {
  enqueue(input: EnqueueLostDemandInput): void;
  /**
   * The scope's pending rows of one path due at `nowIso`: earliest next attempt first, then oldest (a retried
   * row goes behind rows already due).
   */
  listDue(
    scope: LostDemandScope,
    nowIso: string,
    limit: number,
    path: LostDemandPath,
  ): PendingLostDemand[];
  markSent(clientEventId: string, status: number, at: string): void;
  markRefused(clientEventId: string, status: number, at: string): void;
  /** One more attempt; next try at `nextAttemptAt`. */
  markRetry(clientEventId: string, status: number | null, nextAttemptAt: string): void;
  /**
   * RT-1845: Backend-Core refused the row's cashier claim (device-path 403 `refused`). Clears the cashier so the
   * row stays pending on the envelope path (as before RT-1845) instead of being lost.
   */
  fallBackToEnvelope(clientEventId: string, status: number): void;
}

type RunStmt = { run(...params: unknown[]): { changes: number } };
type AllStmt = { all(...params: unknown[]): unknown[] };

interface Row {
  client_event_id: string;
  reason: LostDemandReason;
  item_kind: LostDemandSubject['item_kind'];
  product_id: string | null;
  barcode: string | null;
  description: string | null;
  quantity: number;
  business_day: string;
  captured_at: string;
  attempts: number;
  cashier_user_id: string | null;
}

const INSERT_SQL = `
  INSERT INTO lost_demand_events
    (client_event_id, tenant_id, branch_id, terminal_id, reason, item_kind, product_id, barcode,
     description, quantity, business_day, captured_at, state, attempts, next_attempt_at, enqueued_at,
     cashier_user_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`;

const listDueSql = (path: LostDemandPath): string => `
  SELECT client_event_id, reason, item_kind, product_id, barcode, description, quantity,
         business_day, captured_at, attempts, cashier_user_id
  FROM lost_demand_events
  WHERE tenant_id = ? AND branch_id = ? AND terminal_id = ?
    AND state = 'pending' AND next_attempt_at <= ?
    AND cashier_user_id IS ${path === 'device' ? 'NOT NULL' : 'NULL'}
  ORDER BY next_attempt_at, enqueued_at, client_event_id
  LIMIT ?`;

const SETTLE_SQL = `
  UPDATE lost_demand_events
  SET state = ?, last_status = ?, settled_at = ?
  WHERE client_event_id = ? AND state = 'pending'`;

const RETRY_SQL = `
  UPDATE lost_demand_events
  SET attempts = attempts + 1, last_status = ?, next_attempt_at = ?
  WHERE client_event_id = ? AND state = 'pending'`;

const FALLBACK_SQL = `
  UPDATE lost_demand_events
  SET cashier_user_id = NULL, last_status = ?
  WHERE client_event_id = ? AND state = 'pending'`;

function subjectColumns(subject: LostDemandSubject): [string | null, string | null, string | null] {
  switch (subject.item_kind) {
    case 'product':
      return [subject.product_id, null, null];
    case 'barcode':
      return [null, subject.barcode, null];
    case 'text':
      return [null, null, subject.description];
  }
}

/** The table CHECK guarantees the named kind's column is set and the other two are NULL. */
function subjectOf(row: Row): LostDemandSubject {
  switch (row.item_kind) {
    case 'product':
      return { item_kind: 'product', product_id: row.product_id as string };
    case 'barcode':
      return { item_kind: 'barcode', barcode: row.barcode as string };
    case 'text':
      return { item_kind: 'text', description: row.description as string };
  }
}

export function bindLostDemandStore(handle: DatabaseHandle): LostDemandStore {
  let insertStmt: RunStmt | null = null;
  const listStmts: Partial<Record<LostDemandPath, AllStmt>> = {};
  let settleStmt: RunStmt | null = null;
  let retryStmt: RunStmt | null = null;
  let fallbackStmt: RunStmt | null = null;

  const settle = (state: 'sent' | 'refused', id: string, status: number, at: string) => {
    settleStmt ??= handle.prepare(SETTLE_SQL) as RunStmt;
    settleStmt.run(state, status, at, id);
  };

  return {
    enqueue(input) {
      insertStmt ??= handle.prepare(INSERT_SQL) as RunStmt;
      const { scope } = input;
      const [productId, barcode, description] = subjectColumns(input.subject);
      insertStmt.run(
        input.clientEventId,
        scope.tenantId,
        scope.branchId,
        scope.terminalId,
        input.reason,
        input.subject.item_kind,
        productId,
        barcode,
        description,
        input.quantity,
        input.businessDay,
        input.at,
        input.at,
        input.at,
        input.cashierUserId,
      );
    },

    listDue(scope, nowIso, limit, path) {
      const listStmt = (listStmts[path] ??= handle.prepare(listDueSql(path)) as AllStmt);
      const rows = listStmt.all(
        scope.tenantId,
        scope.branchId,
        scope.terminalId,
        nowIso,
        limit,
      ) as Row[];
      return rows.map((r) => ({
        client_event_id: r.client_event_id,
        reason: r.reason,
        subject: subjectOf(r),
        quantity: r.quantity,
        business_day: r.business_day,
        captured_at: r.captured_at,
        attempts: r.attempts,
        cashier_user_id: r.cashier_user_id,
      }));
    },

    markSent(id, status, at) {
      settle('sent', id, status, at);
    },

    markRefused(id, status, at) {
      settle('refused', id, status, at);
    },

    markRetry(id, status, nextAttemptAt) {
      retryStmt ??= handle.prepare(RETRY_SQL) as RunStmt;
      retryStmt.run(status, nextAttemptAt, id);
    },

    fallBackToEnvelope(id, status) {
      fallbackStmt ??= handle.prepare(FALLBACK_SQL) as RunStmt;
      fallbackStmt.run(status, id);
    },
  };
}
