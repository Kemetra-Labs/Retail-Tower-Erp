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
import type { AuditSyncBackoffPolicy } from '../audit/schedule-audit-sync.js';
import { drainOperatorOutbox, type OperatorDrainOutcome } from '../http/operator-outbox.js';
import type { LostDemandClient } from './event-client.js';
import type { LostDemandScope, LostDemandStore } from './event-store.js';

/** Rows sent per drain; the rest wait for the next tick. */
const LOST_DEMAND_DRAIN_BATCH_LIMIT = 20;

export type LostDemandDrainOutcome = OperatorDrainOutcome;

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

export function drainLostDemand(deps: LostDemandDrainDeps): Promise<LostDemandDrainOutcome> {
  return drainOperatorOutbox({
    ...deps,
    keyOf: (row) => row.client_event_id,
    send: (event, envelope) => deps.client.send({ event, envelope }),
    batchLimit: deps.batchLimit ?? LOST_DEMAND_DRAIN_BATCH_LIMIT,
  });
}
