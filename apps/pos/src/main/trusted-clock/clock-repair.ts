/**
 * RTV-20 B4 (spec 043 §4) — the support step for a trusted clock that a wrong server time pushed far
 * ahead. Until real time catches up, such a till refuses every right server time, so its prices only grow
 * old; and because the marks are sealed, a restart does not help.
 *
 * A manager of this terminal asks for it, for the two times the dialog showed them. The till first asks the
 * server again: only an answer to a price check that arrives after the click, is refused as well, and agrees with the one refused before it is trusted instead. So a
 * single odd answer or a repeated one changes nothing, and neither does an offline till. A server that is
 * steadily behind also gives two answers that agree, so the till's own clock has a veto: when it is nearer
 * to the time already trusted than to the server's, the server is the doubtful one. It is never a source of
 * time. The new time, the audit record and the forgotten last check are one transaction.
 *
 * Not undone here: lines and sales priced while the time was wrong. Offers drop their own last reading
 * (`offer-pack-service.ts`), so they apply again after their next read.
 */
import { randomUUID } from 'node:crypto';

import type { TerminalTrustedClockRepairedPayload } from '../../shared/audit/payload-schemas.js';
import type {
  CatalogueRepairPriceClockResponse,
  PricingStatus,
} from '../../shared/catalogue/pricing-status.js';
import type { AuditEmitter } from '../audit/audit-emitter.js';
import { machineCodeOf, type DatabaseHandle } from '../db/client.js';
import type { OperatorSessionRecord } from '../operator/session-manager.js';
import type { PriceChecks } from '../pricing/price-checks.js';
import type { ServerReading, TrustedClock } from './trusted-clock.js';

/** The old check time came from the wrong clock: once real time passes it, an old list would look fresh. */
const FORGET_LAST_CHECK = 'UPDATE pricing_sync_state SET last_check_ms = NULL WHERE id = 1';

export interface ClockRepairDeps {
  readonly db: DatabaseHandle;
  readonly clock: Pick<TrustedClock, 'read' | 'refused' | 'acceptRefused' | 'elapsedSince'>;
  readonly checks: Pick<PriceChecks, 'fresh' | 'afresh'>;
  readonly getSession: () => OperatorSessionRecord | null;
  readonly getTerminalId: () => string | null;
  /** Whether this tenant's prices come from the price list; the clock matters to nothing else here. */
  readonly pricesFromList: (tenantId: string) => boolean;
  readonly audit: Pick<AuditEmitter, 'emit'>;
  readonly logger: {
    info(payload: Record<string, unknown>, message: string): void;
    warn(payload: Record<string, unknown>, message: string): void;
  };
}

type SeenTimes = NonNullable<PricingStatus['clock_repair']>;

type Reason = Extract<CatalogueRepairPriceClockResponse, { kind: 'refused' }>['reason'];

const refused = (reason: Reason): CatalogueRepairPriceClockResponse => ({
  kind: 'refused',
  reason,
});

/** Rounding of the server's time, and the drift of the till's monotonic clock between two checks. */
const AGREEMENT_SLACK_MS = 1_000;

/** How long the dialog may stay open before its server time is too old to speak for this repair. */
const SEEN_MAX_AGE_MS = 10 * 60 * 1_000;

const roundTripMs = (reading: ServerReading): number =>
  reading.monoAtReceiptMs - reading.monoAtStartMs;

/** Whether server time moved on between the two answers as the till's own clock did, give or take their trips. */
function agree(before: ServerReading, after: ServerReading): boolean {
  const servedMs = after.serverMs - before.serverMs;
  const elapsedMs = after.monoAtReceiptMs - before.monoAtReceiptMs;
  const allowedMs = roundTripMs(before) + roundTripMs(after) + AGREEMENT_SLACK_MS;
  return servedMs > 0 && Math.abs(servedMs - elapsedMs) <= allowedMs;
}

/** Whether the till's own clock is nearer to the time already trusted than to the server's. */
function wallBacksFloor(floorMs: number, { wallAtReceiptMs, serverMs }: ServerReading): boolean {
  return Math.abs(wallAtReceiptMs - floorMs) < Math.abs(wallAtReceiptMs - serverMs);
}

/** Whether the dialog showed the discrepancy that is about to be repaired. */
function isSeen(seen: SeenTimes, floorMs: number, serverNowMs: number): boolean {
  if (new Date(floorMs).toISOString() !== seen.till_at) return false;
  const sinceMs = serverNowMs - Date.parse(seen.server_at);
  return sinceMs >= -AGREEMENT_SLACK_MS && sinceMs <= SEEN_MAX_AGE_MS;
}

interface Asker {
  readonly session: OperatorSessionRecord;
  readonly terminalId: string;
}

export function createClockRepair(
  deps: ClockRepairDeps,
): (seen: SeenTimes) => Promise<CatalogueRepairPriceClockResponse> {
  /** A signed-in manager acts directly (RT-114 C6). */
  function asker(): Asker | null {
    const session = deps.getSession();
    const terminalId = deps.getTerminalId();
    if (session === null || terminalId === null || session.lock_state === 'locked') return null;
    return session.role === 'manager' || session.role === 'admin' ? { session, terminalId } : null;
  }

  function audit(
    { session, terminalId }: Asker,
    payload: TerminalTrustedClockRepairedPayload,
  ): void {
    deps.audit.emit({
      event_id: randomUUID(),
      tenant_id: session.tenant_id,
      branch_id: session.branch_id,
      originating_terminal_id: terminalId,
      acting_operator_id: session.operator_id,
      session_id: session.id,
      shift_id: null,
      action_category: 'terminal.trusted_clock.repaired',
      created_at: new Date(payload.server_ms).toISOString(),
      approving_supervisor_id: null,
      payload: { ...payload },
    });
  }

  return async (seen) => {
    const asked = asker();
    if (asked === null) return refused('not_allowed');
    const before = deps.clock.refused();
    if (before === null || !deps.pricesFromList(asked.session.tenant_id))
      return refused('not_needed');

    await deps.checks.fresh();
    const by = asker();
    if (by === null || by.session.id !== asked.session.id) return refused('not_allowed');
    const reading = deps.clock.refused();
    const { state, lowerMs: floorMs } = deps.clock.read();
    // No refused answer left: either the server agrees again, or the till slept and has not heard from it yet.
    if (reading === null) return refused(state === 'anchored' ? 'not_needed' : 'not_confirmed');
    if (reading.fromPriceCheck !== true || !agree(before, reading)) return refused('not_confirmed');
    // The clock's own store refused a write just now, so there is nothing to compare with or to save to.
    if (floorMs === null) return refused('failed');
    if (wallBacksFloor(floorMs, reading)) return refused('server_doubtful');
    if (!isSeen(seen, floorMs, reading.serverMs + deps.clock.elapsedSince(reading)))
      return refused('not_confirmed');

    const payload = { floor_ms: floorMs, server_ms: reading.serverMs };
    const repaired = deps.clock.acceptRefused(reading, (save) => {
      try {
        deps.db.transaction(() => {
          save();
          (deps.db.prepare(FORGET_LAST_CHECK) as { run(): unknown }).run();
          audit(by, payload);
        })();
      } catch (err) {
        deps.logger.warn({ code: machineCodeOf(err) }, 'trusted_clock:repair_failed');
        throw err;
      }
    });
    if (!repaired) return refused('failed');
    deps.logger.info({ ...payload }, 'trusted_clock:repaired');
    deps.checks.afresh();
    return { kind: 'ok' };
  };
}
