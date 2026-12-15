/**
 * RT-1836 — one drain of the lost-demand queue (the RT-1490 unknown-item drain's shape).
 *
 * Reads the operator envelope once per drain: with no envelope (no operator signed in) or no pairing,
 * nothing is sent and every row stays queued. Then each due row of the current pairing goes, in order:
 *
 *   accepted (2xx)    → sent
 *   refused (final)   → refused; never resent (a 429 `daily_cap_reached` included)
 *   retry             → stays pending; attempts + 1, next attempt after the audit-sync backoff (5 s
 *                       doubling, capped at 5 min); the drain stops, so a failing server gets one request
 *                       per tick
 *   unauthorized      → the drain stops and no row is touched: the envelope is at fault, not the row
 *   unreachable       → the drain stops at once and the row is untouched
 *
 * A stop latched while a send is in flight writes nothing more (the DB handle may be closing).
 */
import { backoffDelay, type AuditSyncBackoffPolicy } from '../audit/schedule-audit-sync.js';
import type { LostDemandClient } from './event-client.js';
import type { LostDemandScope, LostDemandStore } from './event-store.js';

/** Rows sent per drain; the rest wait for the next tick. */
const LOST_DEMAND_DRAIN_BATCH_LIMIT = 20;

export type LostDemandDrainOutcome = {
  readonly kind: 'idle' | 'progress' | 'retry' | 'undelivered';
};

export interface LostDemandDrainDeps {
  readonly store: LostDemandStore;
  readonly client: LostDemandClient;
  /** The current pairing's scope, or null when unpaired. */
  readonly scope: () => LostDemandScope | null;
  /** The current operator envelope, or null with no operator session. */
  readonly getEnvelope: () => string | null;
  readonly now: () => Date;
  readonly isStopped: () => boolean;
  readonly backoff: AuditSyncBackoffPolicy;
  readonly batchLimit?: number;
  /** Diagnostics for a row refused for good (key and status only). */
  readonly onRefused?: (clientEventId: string, status: number) => void;
}

export async function drainLostDemand(deps: LostDemandDrainDeps): Promise<LostDemandDrainOutcome> {
  const scope = deps.scope();
  const envelope = deps.getEnvelope();
  if (scope === null || envelope === null || envelope.length === 0) return { kind: 'idle' };

  const rows = deps.store.listDue(
    scope,
    deps.now().toISOString(),
    deps.batchLimit ?? LOST_DEMAND_DRAIN_BATCH_LIMIT,
  );
  if (rows.length === 0) return { kind: 'idle' };

  for (const row of rows) {
    if (deps.isStopped()) break;
    const outcome = await deps.client.send({ event: row, envelope });
    if (deps.isStopped()) break;
    const at = deps.now();
    switch (outcome.kind) {
      case 'unreachable':
        return { kind: 'undelivered' };
      case 'unauthorized':
        return { kind: 'retry' };
      case 'accepted':
        deps.store.markSent(row.client_event_id, outcome.status, at.toISOString());
        break;
      case 'refused':
        deps.store.markRefused(row.client_event_id, outcome.status, at.toISOString());
        deps.onRefused?.(row.client_event_id, outcome.status);
        break;
      case 'retry': {
        const delay = backoffDelay(deps.backoff, row.attempts + 1);
        deps.store.markRetry(
          row.client_event_id,
          outcome.status,
          new Date(at.getTime() + delay).toISOString(),
        );
        return { kind: 'retry' };
      }
    }
  }
  return { kind: 'progress' };
}
