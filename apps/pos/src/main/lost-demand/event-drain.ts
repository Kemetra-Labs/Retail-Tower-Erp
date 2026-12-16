/**
 * RT-1836 — one drain of the lost-demand queue (the RT-1490 unknown-item drain's shape).
 *
 * Two passes per drain (RT-1845), each with its own credential, read once:
 *   1. device path: rows recorded by an admitted cashier (`cashier_user_id`), sent with the paired device token
 *      plus that cashier's claim, whoever is signed in now (a PIN cashier has no envelope);
 *   2. envelope path: every other row, sent with the current operator envelope, as before.
 * A pass with no credential (no device token, or no operator signed in) or no pairing sends nothing and its rows
 * stay queued; an unreachable server ends the drain before the second pass. Each due row goes, in order:
 *
 *   accepted (2xx)    → sent
 *   refused (final)   → refused; never resent (a 429 `daily_cap_reached` included). Device path: a 403
 *                       `refused` (the cashier claim was refused) is not settled; the row's cashier is cleared
 *                       and it stays pending on the envelope path, as before RT-1845 (this drain's second pass
 *                       may send it at once)
 *   retry             → stays pending; attempts + 1, next attempt after the audit-sync backoff (5 s
 *                       doubling, capped at 5 min); the pass stops, so a failing server gets at most one
 *                       request per pass (two per tick: the envelope pass still runs after a device retry,
 *                       so a revoked device token never holds envelope rows back)
 *   unauthorized      → the pass stops and no row is touched: the credential is at fault, not the row
 *   unreachable       → the drain stops at once and the row is untouched
 *
 * A stop latched while a send is in flight writes nothing more (the DB handle may be closing).
 */
import type { AuditSyncBackoffPolicy } from '../audit/schedule-audit-sync.js';
import { drainOperatorOutbox, type OperatorDrainOutcome } from '../http/operator-outbox.js';
import type { LostDemandClient } from './event-client.js';
import type { LostDemandPath, LostDemandScope, LostDemandStore } from './event-store.js';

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
  /** RT-1845: the sendable device token, or null (unpaired or revoked). */
  readonly readDeviceToken: () => Promise<string | null>;
  readonly now: () => Date;
  readonly isStopped: () => boolean;
  readonly backoff: AuditSyncBackoffPolicy;
  readonly batchLimit?: number;
  /** Diagnostics for a row refused for good (key and status only). */
  readonly onRefused?: (clientEventId: string, status: number) => void;
}

/** The more urgent of two pass outcomes, for the scheduler's backoff. */
const OUTCOME_RANK: Readonly<Record<LostDemandDrainOutcome['kind'], number>> = {
  idle: 0,
  progress: 1,
  retry: 2,
  undelivered: 3,
};

function onePass(
  deps: LostDemandDrainDeps,
  path: LostDemandPath,
  getToken: () => string | null,
): Promise<LostDemandDrainOutcome> {
  return drainOperatorOutbox({
    ...deps,
    store: {
      listDue: (scope, nowIso, limit) => deps.store.listDue(scope, nowIso, limit, path),
      markSent: (key, status, at) => {
        deps.store.markSent(key, status, at);
      },
      markRefused: (key, status, at) => {
        if (path === 'device' && status === 403) deps.store.fallBackToEnvelope(key, status);
        else deps.store.markRefused(key, status, at);
      },
      markRetry: (key, status, next) => {
        deps.store.markRetry(key, status, next);
      },
    },
    getEnvelope: getToken,
    onRefused: (key, status) => {
      if (!(path === 'device' && status === 403)) deps.onRefused?.(key, status);
    },
    keyOf: (row) => row.client_event_id,
    send: (event, token) => deps.client.send({ event, token, path }),
    batchLimit: deps.batchLimit ?? LOST_DEMAND_DRAIN_BATCH_LIMIT,
  });
}

/** Reads the device token without throwing (a failed read is no token: the device pass waits). */
async function deviceTokenOf(deps: LostDemandDrainDeps): Promise<string | null> {
  try {
    return await deps.readDeviceToken();
  } catch {
    return null;
  }
}

export async function drainLostDemand(deps: LostDemandDrainDeps): Promise<LostDemandDrainOutcome> {
  if (deps.scope() === null) return { kind: 'idle' };
  const deviceToken = await deviceTokenOf(deps);
  const device = await onePass(deps, 'device', () => deviceToken);
  if (device.kind === 'undelivered' || deps.isStopped()) return device;
  const envelope = await onePass(deps, 'envelope', deps.getEnvelope);
  return OUTCOME_RANK[envelope.kind] >= OUTCOME_RANK[device.kind] ? envelope : device;
}
