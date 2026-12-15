/**
 * The shared shape of a `pos_operator` capture outbox: a client that POSTs one queued row with the
 * operator envelope, and a drain that walks the due rows of the current pairing. Used by the RT-1490
 * unknown-item captures and the RT-1836 lost-demand events, so the two queues behave the same way.
 *
 * Drain rules, per due row in order:
 *
 *   accepted (2xx)    → sent
 *   refused (final)   → refused; never resent
 *   retry             → stays pending; attempts + 1, next attempt after the audit-sync backoff (5 s
 *                       doubling, capped at 5 min); the drain stops, so a failing server gets one request
 *                       per tick
 *   unauthorized      → the drain stops and no row is touched: the envelope is at fault, not the row
 *   unreachable       → the drain stops at once and the row is untouched: offline costs one attempt, and
 *                       the scheduler backs off
 *
 * With no envelope (no operator signed in) or no pairing, nothing is sent and every row stays queued; an
 * envelope that changes, or a pairing that goes, during a batch ends it before the next send.
 * A stop latched while a send is in flight writes nothing more (the DB handle may be closing). The outcome
 * kinds are the audit-sync scheduler's (`scheduleAuditSync` backs off on `undelivered` and `retry`).
 */
import { backoffDelay, type AuditSyncBackoffPolicy } from '../audit/schedule-audit-sync.js';
import { statusOutcome, type FetchLike } from './transport.js';

export type OperatorSendKind = 'accepted' | 'refused' | 'retry' | 'unauthorized';

export type OperatorSendOutcome =
  | { readonly kind: OperatorSendKind; readonly status: number }
  | { readonly kind: 'unreachable' };

export interface OperatorClientDeps {
  readonly baseUrl: string;
  /** The shared `backendFetch` (request id, build identity, status observer). */
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
}

/** 2xx accepted, 401/403 unauthorized, 404/408/425 retry. 429 is each caller's rule. */
const OPERATOR_STATUS_TABLE: Readonly<Partial<Record<number, OperatorSendKind>>> = {
  200: 'accepted',
  201: 'accepted',
  401: 'unauthorized',
  403: 'unauthorized',
  404: 'retry',
  408: 'retry',
  425: 'retry',
};

/** The status table above, then 5xx retry, then `refused` for anything else (429 answered by the caller). */
export function operatorSendKind(status: number, on429: OperatorSendKind): OperatorSendKind {
  if (status === 429) return on429;
  if (status >= 500) return 'retry';
  return statusOutcome(status, OPERATOR_STATUS_TABLE, 'refused');
}

export type OperatorDrainOutcome = {
  readonly kind: 'idle' | 'progress' | 'retry' | 'undelivered';
};

interface OperatorOutboxStore<Row, Scope> {
  listDue(scope: Scope, nowIso: string, limit: number): readonly Row[];
  markSent(key: string, status: number, atIso: string): void;
  markRefused(key: string, status: number, atIso: string): void;
  markRetry(key: string, status: number, nextAttemptIso: string): void;
}

export interface OperatorDrainDeps<Row extends { readonly attempts: number }, Scope> {
  readonly store: OperatorOutboxStore<Row, Scope>;
  /** The row's idempotency key, as the store knows it. */
  readonly keyOf: (row: Row) => string;
  readonly send: (row: Row, envelope: string) => Promise<OperatorSendOutcome>;
  /** The current pairing's scope, or null when unpaired. */
  readonly scope: () => Scope | null;
  /** The current operator envelope, or null with no operator session. */
  readonly getEnvelope: () => string | null;
  readonly now: () => Date;
  readonly isStopped: () => boolean;
  readonly backoff: AuditSyncBackoffPolicy;
  readonly batchLimit: number;
  /** Diagnostics for a row refused for good (key and status only). */
  readonly onRefused?: (key: string, status: number) => void;
}

/** Writes one answer; returns the drain's end when the answer stops it, or null to go on. */
function settleRow<Row extends { readonly attempts: number }, Scope>(
  deps: OperatorDrainDeps<Row, Scope>,
  row: Row,
  outcome: OperatorSendOutcome,
): OperatorDrainOutcome | null {
  if (outcome.kind === 'unreachable') return { kind: 'undelivered' };
  if (outcome.kind === 'unauthorized') return { kind: 'retry' };
  const key = deps.keyOf(row);
  const at = deps.now();
  if (outcome.kind === 'accepted') {
    deps.store.markSent(key, outcome.status, at.toISOString());
    return null;
  }
  if (outcome.kind === 'refused') {
    deps.store.markRefused(key, outcome.status, at.toISOString());
    deps.onRefused?.(key, outcome.status);
    return null;
  }
  const delay = backoffDelay(deps.backoff, row.attempts + 1);
  deps.store.markRetry(key, outcome.status, new Date(at.getTime() + delay).toISOString());
  return { kind: 'retry' };
}

export async function drainOperatorOutbox<Row extends { readonly attempts: number }, Scope>(
  deps: OperatorDrainDeps<Row, Scope>,
): Promise<OperatorDrainOutcome> {
  const scope = deps.scope();
  const envelope = deps.getEnvelope();
  if (scope === null || envelope === null || envelope.length === 0) return { kind: 'idle' };

  const rows = deps.store.listDue(scope, deps.now().toISOString(), deps.batchLimit);
  if (rows.length === 0) return { kind: 'idle' };

  for (const row of rows) {
    if (deps.isStopped()) break;
    // Never start a send with an envelope that is no longer the current one (a sign-out or switch
    // mid-batch) or after the pairing went away: the rest wait for the next drain.
    if (deps.getEnvelope() !== envelope || deps.scope() === null) break;
    const outcome = await deps.send(row, envelope);
    if (deps.isStopped()) break;
    const end = settleRow(deps, row, outcome);
    if (end !== null) return end;
  }
  return { kind: 'progress' };
}
