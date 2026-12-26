/**
 * RT-17 slice 3 part 3 — composition of the shift cash-up domain, kept out of
 * `index.ts` so it is unit-tested.
 *
 *   • `composeShiftCashupService` — the main-process service (open, movement,
 *     close, status) over the part 1 repository, the cash-up sources and the
 *     status reader. RT-17 slice 4: `index.ts` composes it only with the flag
 *     on, for the `shiftCashup:*` IPC (`registerShiftCashupIpc`); the service
 *     still gates every call on the flag itself.
 *   • `pairedShiftScope` — the status scope from the pairing status.
 *   • `registerShiftSync` — the flag gate of the shift sync engine. With
 *     `POS_PULSE_FEATURE_SHIFT_CASHUP` off (default) it registers nothing: the
 *     engine is never built, never scheduled, never sends. With it on, the
 *     engine is a paired-only worker exactly like sale sync (it starts when
 *     the terminal is paired, at boot or in-process — RT-202), and its stop is
 *     registered in the worker registry (`shift-sync interval`), which runs it
 *     synchronously before the DB handle closes.
 *   • `startShiftSync` — the engine with the sale-sync sources: the paired
 *     terminal's tenant / branch, the current terminal read live each tick
 *     (RT-221), the sendable device token (null unless paired and not
 *     revoked), the current pairing's terminal for the client's send-time pin,
 *     and the RT-215 detector on every answer. One tick every 5 s (the
 *     sale-sync cadence; the first after one interval); the single-flight
 *     engine coalesces overlapping ticks. The returned stop mirrors the
 *     returns resolver's (RT-198): it clears the interval and latches the
 *     engine stopped, synchronously, so a send in flight settles without any
 *     local write (no `markSynced` / `recordRetry` / `markDeadLetter` on the
 *     closing DB; the row stays pending and is re-sent, same bytes and key,
 *     on the next start). It also returns the engine's drain: settled once
 *     the tick in flight has settled, bounded by the client's request
 *     timeout. The worker registry does not await it (its stops are
 *     synchronous); the latch is what makes closing the DB right after safe.
 *     Engine hooks become closed-set log lines (P7). RT-1623 (RT-1545 F-5):
 *     the engine reads the refund-execution outbox (0068) on the same DB and
 *     holds a shift's close until that shift's executions are acknowledged,
 *     for at most `CLOSE_HOLD_BOUND_MS` of time held while Backend-Core is
 *     reachable (`isBackendOnline`); an expired hold is logged once per close
 *     in this process (`shift_sync:close_hold_expired`: seq, shift id, count;
 *     no PII).
 */
import type { PairedTerminal, PairedWorkers } from '../app/paired-workers.js';
import { fallbackPolicy } from '../cash-variance-policy/policy-core.js';
import type { WorkerRegistry } from '../app/bootstrap-workers.js';
import type { PairingStatus } from '../../shared/pairing-types.js';
import type { DatabaseHandle } from '../db/client.js';
import { createReturnExecutionsRepository } from '../returns/returns-execution-repository.js';
import { uuidv7 } from '../returns/uuidv7.js';
import { DEFAULT_CURRENCY_CODE } from '../sales-sync/create-sale-sync-client.js';
import { DRAIN_MARGIN_MS } from '../sales-sync/settled-within.js';
import { createShiftCashupRepo, type ShiftScope } from './shift-cashup-repo.js';
import {
  createShiftCashupService,
  type ShiftCashupService,
  type ShiftCashupServiceDeps,
} from './shift-cashup-service.js';
import { createShiftCashupSources } from './shift-cashup-sources.js';
import { createShiftCashupStatusReader } from './shift-cashup-status.js';
import {
  createShiftSyncClient,
  SHIFT_SYNC_REQUEST_TIMEOUT_MS,
  type CreateShiftSyncClientDeps,
} from './shift-sync-client.js';
import { createShiftSyncEngine, type ShiftSyncEngine } from './shift-sync-engine.js';
import type { VoidCashAccepted } from './shift-void-cash-hold.js';

export type { ShiftCashupSession } from './shift-cashup-service.js';

/** The shift sync tick: the sale-sync cadence (`SALE_SYNC_INTERVAL_MS` in `index.ts`). */
export const SHIFT_SYNC_INTERVAL_MS = 5_000;

/**
 * The longest a stop waits for a send in flight: the shift sync client's
 * request timeout plus the drain margin, so the drain never gives up before
 * the client has aborted that send.
 */
export const SHIFT_SYNC_DRAIN_TIMEOUT_MS = SHIFT_SYNC_REQUEST_TIMEOUT_MS + DRAIN_MARGIN_MS;

/** Stops the shift sync worker (see the module header); settles with its drain. */
export type ShiftSyncStop = () => Promise<void>;

export const SHIFT_SYNC_DEAD_LETTER_LOG = 'shift_sync:dead_letter';
/** RT-1442: a manager closed a shift on the server (closed-set log line, no ids). */
const SHIFT_SYNC_MANAGER_CLOSED_LOG = 'shift_sync:manager_closed';
/** RT-1623: a close went out after its refund-execution hold reached the bound. */
const SHIFT_SYNC_CLOSE_HOLD_EXPIRED_LOG = 'shift_sync:close_hold_expired';
export const SHIFT_SYNC_DEVICE_UNAUTHORIZED_LOG = 'shift_sync:device_unauthorized';
export const SHIFT_SYNC_DEPENDENCY_FAILURE_LOG = 'shift_sync:dependency_failure';

export interface ComposeShiftCashupServiceDeps extends Pick<
  ShiftCashupServiceDeps,
  | 'isEnabled'
  | 'getSession'
  | 'getManager'
  | 'onEnvelopeFactRecorded'
  | 'isSessionLocked'
  | 'pairedScope'
  | 'pairingEpoch'
  | 'managerPins'
  | 'now'
> {
  db: DatabaseHandle;
  /**
   * RT-388: the policy an open freezes. Absent, every open freezes the fail-closed
   * fallback (`limit 0`, DR-6): a composition that forgot it asks for approval rather
   * than letting a variance through. A close does not use it (it reads the frozen policy).
   */
  resolvePolicy?: ShiftCashupServiceDeps['resolvePolicy'];
  /** The terminal's capture currency; defaults to the sale-sync capture's. */
  currencyCode?: string;
  /** RTV-101: for the status; absent, no close is shown as waiting for the server. */
  voidCashAccepted?: VoidCashAccepted;
  /** Defaults to a UUIDv7. */
  newId?: () => string;
  /**
   * RT-772: called after the cashier's shift close is committed. It is a safe-point trigger
   * for an update install and can never fail a close. A manager's forced close is not
   * notified here: it drains the outbox and answers its caller after the service returns,
   * so its handler notifies once that delivery has finished (`onCloseDelivered`).
   */
  onShiftClosed?: () => void;
}

/**
 * RT-772 — the same service, with `onShiftClosed` called once the cashier's close has been
 * committed. A failed close does not notify; a throwing callback does not fail a close that is
 * already durable (the callback owns its own logging). A forced close is deliberately not
 * wrapped: it is notified by its handler after delivery.
 */
export function notifyOnShiftClose(
  service: ShiftCashupService,
  onShiftClosed: () => void,
): ShiftCashupService {
  const notify = (): void => {
    try {
      onShiftClosed();
    } catch {
      // The close is already committed; the callback logs its own failures.
    }
  };
  return {
    openShift: (input) => service.openShift(input),
    recordCashMovement: (input) => service.recordCashMovement(input),
    closeShift: (input) => {
      const closed = service.closeShift(input);
      notify();
      return closed;
    },
    forceCloseShift: (input) => service.forceCloseShift(input),
    verifyApprover: (input) => service.verifyApprover(input),
    listApprovers: () => service.listApprovers(),
    requireCloser: () => {
      service.requireCloser();
    },
    readStatus: () => service.readStatus(),
    recordAbandonedCount: (input) => {
      service.recordAbandonedCount(input);
    },
  };
}

export function composeShiftCashupService(deps: ComposeShiftCashupServiceDeps): ShiftCashupService {
  const service = createShiftCashupService({
    isEnabled: deps.isEnabled,
    getSession: deps.getSession,
    ...(deps.getManager === undefined ? {} : { getManager: deps.getManager }),
    ...(deps.onEnvelopeFactRecorded === undefined
      ? {}
      : { onEnvelopeFactRecorded: deps.onEnvelopeFactRecorded }),
    isSessionLocked: deps.isSessionLocked,
    pairedScope: deps.pairedScope,
    pairingEpoch: deps.pairingEpoch,
    managerPins: deps.managerPins,
    repo: createShiftCashupRepo(deps.db),
    sources: createShiftCashupSources(deps.db),
    status: createShiftCashupStatusReader(deps.db, deps.voidCashAccepted),
    currencyCode: deps.currencyCode ?? DEFAULT_CURRENCY_CODE,
    resolvePolicy:
      deps.resolvePolicy ?? (({ shiftCurrencyCode }) => fallbackPolicy(shiftCurrencyCode)),
    now: deps.now,
    newId: deps.newId ?? (() => uuidv7()),
  });
  return deps.onShiftClosed === undefined
    ? service
    : notifyOnShiftClose(service, deps.onShiftClosed);
}

/** The paired terminal's scope, or null while unpaired or needing a re-pair. */
export function pairedShiftScope(status: PairingStatus): ShiftScope | null {
  if (status.kind !== 'paired') return null;
  return { tenantId: status.tenant_id, branchId: status.branch_id, terminalId: status.terminal_id };
}

export interface ShiftSyncLogger {
  warn(payload: Record<string, unknown>, message: string): void;
}

/**
 * RT-554 (b) — runs a drain now (the forced-close handler's "send it" step) and
 * resolves true only when the queue ended `idle`: Backend-Core has everything.
 * A tick already in flight is awaited (bounded) and one more is run. A held,
 * waiting or blocked queue, a tick that outlasts `timeoutMs`, or a tick that
 * is still running is false ("queued"), never "sent".
 */
export async function drainNow(
  engine: Pick<ShiftSyncEngine, 'runTickOnce' | 'drain'>,
  timeoutMs: number,
): Promise<boolean> {
  let admission = engine.runTickOnce();
  if (admission.kind === 'already_running') {
    await engine.drain(timeoutMs);
    admission = engine.runTickOnce();
  }
  if (admission.kind !== 'started') return false;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
    }, timeoutMs);
  });
  try {
    const report = await Promise.race([admission.completed, timedOut]);
    return report?.stop.kind === 'idle';
  } finally {
    clearTimeout(timer);
  }
}

export interface StartShiftSyncDeps {
  db: DatabaseHandle;
  /** The paired terminal the paired-workers latch started the engine for. */
  terminal: PairedTerminal;
  client: Pick<
    CreateShiftSyncClientDeps,
    'baseUrl' | 'fetch' | 'detector' | 'getDeviceToken' | 'currentTerminalId' | 'getEnvelope'
  >;
  /** The CURRENT pairing's terminal, read every tick (RT-221); null when unpaired. */
  resolveTerminalId: () => Promise<string | null>;
  logger: ShiftSyncLogger;
  /**
   * RT-1623: Backend-Core is reachable now (the terminal-status connection monitor reads
   * `online`); only then does a held close's bound run. Absent: always (the bound always runs).
   */
  isBackendOnline?: () => boolean;
  /** RTV-101: Backend-Core is known to take a close that names its void cash. */
  voidCashAccepted: VoidCashAccepted;
  /** RTV-101: called on every tick that holds a close until then. */
  onVoidCashHeld?: () => void;
  /**
   * RT-554 (b): receives a "drain now" for the forced-close handler (see
   * `drainNow`), once the engine exists.
   */
  onDrainNow?: (drainNow: () => Promise<boolean>) => void;
}

/** Start the shift sync engine on its interval; returns its stop. */
export function startShiftSync(deps: StartShiftSyncDeps): ShiftSyncStop {
  const { logger } = deps;
  let stopped = false;
  const executions = createReturnExecutionsRepository(deps.db);
  const engine = createShiftSyncEngine({
    client: createShiftSyncClient(deps.client),
    repo: createShiftCashupRepo(deps.db),
    tenantId: deps.terminal.tenant_id,
    branchId: deps.terminal.branch_id,
    resolveTerminalId: deps.resolveTerminalId,
    now: () => new Date().toISOString(),
    unacknowledgedRefundExecutions: (shiftId) => executions.countUnacknowledgedForShift(shiftId),
    ...(deps.isBackendOnline === undefined ? {} : { isBackendOnline: deps.isBackendOnline }),
    voidCashAccepted: deps.voidCashAccepted,
    ...(deps.onVoidCashHeld === undefined ? {} : { onVoidCashHeld: deps.onVoidCashHeld }),
    onDeadLetter: ({ seq, factKind, reason }) => {
      logger.warn({ seq, fact_kind: factKind, reason }, SHIFT_SYNC_DEAD_LETTER_LOG);
    },
    onCloseHoldExpired: ({ seq, shiftId, unacknowledged }) => {
      logger.warn(
        { seq, shift_id: shiftId, unacknowledged_executions: unacknowledged },
        SHIFT_SYNC_CLOSE_HOLD_EXPIRED_LOG,
      );
    },
    onManagerClosed: ({ seq, factKind }) => {
      logger.warn({ seq, fact_kind: factKind }, SHIFT_SYNC_MANAGER_CLOSED_LOG);
    },
    onDeviceUnauthorized: () => {
      logger.warn({}, SHIFT_SYNC_DEVICE_UNAUTHORIZED_LOG);
    },
    onDependencyFailure: () => {
      logger.warn({}, SHIFT_SYNC_DEPENDENCY_FAILURE_LOG);
    },
    isStopped: () => stopped,
  });
  deps.onDrainNow?.(() => drainNow(engine, SHIFT_SYNC_DRAIN_TIMEOUT_MS));
  // The tick's `completed` never rejects: the engine ends a failing tick
  // with `dependency_failure` (reported above).
  const interval = setInterval(() => {
    engine.runTickOnce();
  }, SHIFT_SYNC_INTERVAL_MS);
  return () => {
    clearInterval(interval);
    stopped = true;
    return engine.drain(SHIFT_SYNC_DRAIN_TIMEOUT_MS);
  };
}

export interface RegisterShiftSyncDeps {
  /** `POS_PULSE_FEATURE_SHIFT_CASHUP` at boot. */
  enabled: boolean;
  pairedWorkers: Pick<PairedWorkers, 'register'>;
  workers: Pick<WorkerRegistry, 'register'>;
  /** `startShiftSync` bound to the composition root's sources. */
  start: (terminal: PairedTerminal) => ShiftSyncStop;
}

/** The flag gate (see the module header). */
export function registerShiftSync(deps: RegisterShiftSyncDeps): void {
  if (!deps.enabled) return;
  deps.pairedWorkers.register('shift-sync engine', (terminal) => {
    const stop = deps.start(terminal);
    // Synchronous like every worker stop: the latch makes the DB close safe
    // right after; the drain promise is not awaited here.
    deps.workers.register('shift-sync interval', () => {
      void stop();
    });
  });
}
