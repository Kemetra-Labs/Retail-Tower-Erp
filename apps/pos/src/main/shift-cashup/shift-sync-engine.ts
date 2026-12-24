/**
 * RT-17 slice 3 part 2 — `createShiftSyncEngine`: the single-flight drain of
 * the shift sync outbox (migration 0043) on the device path.
 *
 * `runTickOnce()` admits one tick synchronously (`started` with a `completed`
 * report, or `already_running`), like the sale-sync engine. One tick:
 *   1. resolves the CURRENT pairing's terminal (RT-221); none → `unpaired`;
 *   2. asks the repository for the head of that terminal's unsettled facts in
 *      causal order (`nextFact`) and stops on `idle`, `waiting` (the head is
 *      in backoff) or `blocked` (the head is dead-lettered; nothing behind it
 *      is sent until it is repaired);
 *   3. RT-1623 (RT-1545 F-5, `closeShift` ORDERING): a `close` head (device
 *      or a manager's envelope close alike) whose shift still has refund
 *      executions Backend-Core has not acknowledged (`pending` / `unknown`
 *      rows of 0068 bound to that shift) is not sent until it has been held
 *      for `CLOSE_HOLD_BOUND_MS` of ONLINE time: the tick stops (`close_held`)
 *      with no state change, so the close is neither an attempt nor a dead
 *      letter and nothing behind it overtakes it. A `refused` execution is
 *      final and does not hold it; rows of other shifts never do. The local
 *      close is not blocked. Every tick re-reads the outbox, so once the
 *      returns resolver records the executions the next interval tick sends
 *      the close. The held time is kept in memory per close and only grows
 *      across consecutive held ticks while Backend-Core is reachable
 *      (`isBackendOnline`), so time offline never uses it up. Past the bound
 *      the close is sent anyway and `onCloseHoldExpired` is reported once per
 *      close in this process (see `CLOSE_HOLD_BOUND_MS`);
 *      RTV-101: before that, a `close` head that names its void cash is not sent
 *      until Backend-Core is known to take those fields (`shift-void-cash-hold.ts`):
 *      the tick stops (`close_awaiting_server`) with no state change and no time
 *      bound, and the refund hold's clock does not run meanwhile;
 *   4. an `envelope` head (a manager's forced close, RT-554, or a repair) is
 *      never sent with the device bearer: it goes through the client's
 *      `sendEnvelope` (the current manager / admin's envelope), and without
 *      that method it stops (`envelope_pending`) and waits;
 *   5. sends the head through the client method of its kind and records the
 *      outcome, then reads the next head:
 *        ok → `markSynced` (a first record or an idempotent replay);
 *        transient / no_connection / device_unauthorized / envelope_unauthorized
 *          (RT-554: sign in again) → `recordRetry`,
 *          next retry after the bounded exponential backoff of the attempt,
 *          and never before the server's `Retry-After`. The head then waits.
 *          A device 401 is a retry, never a dead letter (revoking the device
 *          is the RT-215 detector's call; the client reports it there);
 *        rejected → `markDeadLetter` with the closed-set reason. The head
 *          then blocks. EXCEPT (RT-1442) a shift a manager closed on the
 *          server (409 `shift_force_closed`, or a movement's 409
 *          `shift_closed`): final for that shift, so `recordManagerClosure`
 *          records it and the shift's facts are skipped from then on; the
 *          terminal's other facts are never blocked;
 *        not_sent (no device token, a re-pair, no manager envelope) → no state
 *          change, the tick stops (`held`).
 * A throwing dependency (pairing read, store, clock, client) ends the tick
 * with no further change (`dependency_failure`); so does a transition that
 * did not apply. Hooks are side channels: a throwing hook never stops a tick.
 *
 * Shutdown (RT-198, as the returns domain): once `isStopped()` is true a tick
 * reads and writes nothing more (`stopped`). It is checked before the tick's
 * first read and again when every await resumes, so a send in flight at stop
 * settles WITHOUT any local write — the DB closes right after the
 * synchronous worker stop. The row stays `pending` with its stored bytes and
 * key; the next start re-sends them (an idempotent replay if the server
 * recorded it). `drain(timeoutMs)` resolves once the tick in flight has
 * settled, or after `timeoutMs`, whichever comes first.
 *
 * Not wired yet: no composition root, no IPC, no feature flag (RT-17 slice 3
 * part 3). Hooks receive closed-set values only — never a body, a token or PII.
 */
import {
  backoffMs,
  SALE_SYNC_BACKOFF_POLICY,
  type BackoffPolicy,
} from '../sales-sync/sale-sync-engine.js';
import { settledWithin } from '../sales-sync/settled-within.js';
import type {
  NextShiftFact,
  QueuedShiftFact,
  ShiftCashupRepo,
  ShiftScope,
  ShiftSyncDeadLetterReason,
} from './shift-cashup-repo.js';
import type {
  ShiftSyncClient,
  ShiftSyncNotSentReason,
  ShiftSyncResult,
  ShiftSyncSend,
} from './shift-sync-client.js';
import { carriesVoidCash, type VoidCashAccepted } from './shift-void-cash-hold.js';
import type { ShiftFactKind } from './shift-wire.js';

/**
 * RT-1623 — the longest a close waits for its shift's refund executions while Backend-Core is
 * reachable (owner-delegated decision). The F-5 ordering holds in the normal online case: an
 * execution is acknowledged seconds after its payout (the returns resolver runs every 30 s). An
 * execution can also stay `unknown` for good (a return the server never recorded answers 404
 * forever, RT-1498), and an unbounded hold would then wedge that shift's close and every later
 * shift fact of the terminal. Past the bound the close is sent: with the F-3 runtime off it is
 * accepted as before; with it on, an unsettled close is refused 422 `refund_ref_unsettled`, which
 * dead-letters visibly and is repaired by a manager's `forceCloseShift`.
 *
 * Only ONLINE held time counts, measured from the first held tick on which Backend-Core is
 * reachable: a till offline for hours still holds its close after reconnecting, until its
 * executions are recorded or this much online time has passed. The count is in memory, per
 * close: a restart starts it again (never unbounded within one process).
 */
export const CLOSE_HOLD_BOUND_MS = 15 * 60_000;

/**
 * RT-1623 — the most one step between two consecutive online held ticks adds (ticks are 5 s
 * apart): a sleep or a stalled worker between two ticks is not counted as online holding.
 */
export const CLOSE_HOLD_MAX_STEP_MS = 60_000;

/** RT-1623: a held close went out because its hold reached `CLOSE_HOLD_BOUND_MS`. */
export interface CloseHoldExpiredInfo {
  seq: number;
  shiftId: string;
  /** Unacknowledged refund executions of the shift when the hold expired. */
  unacknowledged: number;
}

/** RT-1623: one held close's online held time (in memory, this process only). */
interface CloseHold {
  /** Online time held so far (sum of the capped steps between consecutive online held ticks). */
  heldMs: number;
  /** The previous held tick's instant (epoch ms) when it was online; null after an offline one. */
  lastOnlineAt: number | null;
  /** The bound was reached: the close is released for good in this process. */
  expired: boolean;
}

export interface ShiftDeadLetterInfo {
  seq: number;
  factKind: ShiftFactKind;
  reason: ShiftSyncDeadLetterReason;
}

export interface ShiftSyncEngineDeps {
  client: ShiftSyncClient;
  repo: Pick<
    ShiftCashupRepo,
    'nextFact' | 'markSynced' | 'recordRetry' | 'markDeadLetter' | 'recordManagerClosure'
  >;
  tenantId: string;
  branchId: string;
  /** RT-221: the CURRENT pairing's `terminal_id`, read every tick; null when unpaired. */
  resolveTerminalId: () => string | null | Promise<string | null>;
  /** Canonical ISO-8601 UTC instants (`toISOString()`). */
  now: () => string;
  /** Retry backoff; defaults to the sale-sync policy (1 s doubling, 5 min cap). */
  backoff?: BackoffPolicy;
  /** A fact was dead-lettered. */
  onDeadLetter?: (info: ShiftDeadLetterInfo) => void;
  /** RT-1442: a manager closed a shift on the server; its facts are not sent any more. */
  onManagerClosed?: (info: { seq: number; factKind: ShiftFactKind }) => void;
  /** A device 401, once per episode (re-armed by any other server answer). */
  onDeviceUnauthorized?: () => void;
  /** A dependency threw, once per episode (re-armed by a tick without a failure). */
  onDependencyFailure?: () => void;
  /**
   * RT-1623 (RT-1545 F-5): how many refund executions recorded with this shift's id are not
   * acknowledged yet; the shift's close waits while it is above 0, for at most
   * `closeHoldBoundMs` after the close was recorded. Absent: closes are never held.
   */
  unacknowledgedRefundExecutions?: (shiftId: string) => number;
  /** RT-1623: the hold bound; defaults to `CLOSE_HOLD_BOUND_MS`. */
  closeHoldBoundMs?: number;
  /**
   * RT-1623: Backend-Core is reachable now (production: the terminal-status connection monitor
   * reads `online`). Only held ticks while it is true count toward the bound. Absent: always.
   */
  isBackendOnline?: () => boolean;
  /** RT-1623: a close went out with its hold expired (once per close in this process). */
  onCloseHoldExpired?: (info: CloseHoldExpiredInfo) => void;
  /**
   * RTV-101: Backend-Core is known to take a close that names its void cash. Absent: such a
   * close is never held (production always wires it).
   */
  voidCashAccepted?: VoidCashAccepted;
  /** RTV-101: called on every tick that holds a close for `voidCashAccepted`. */
  onVoidCashHeld?: () => void;
  /** RT-198: true once the worker is stopping (app shutdown); default never. */
  isStopped?: () => boolean;
}

/** Why a tick stopped. */
export type ShiftDrainStop =
  | Exclude<NextShiftFact, { kind: 'due' }>
  | { kind: 'envelope_pending'; seq: number }
  /** RT-1623: a close waiting for its shift's refund executions to be acknowledged. */
  | { kind: 'close_held'; seq: number }
  /** RTV-101: a close waiting until Backend-Core is known to take its void cash lists. */
  | { kind: 'close_awaiting_server'; seq: number }
  | { kind: 'held'; reason: ShiftSyncNotSentReason }
  | { kind: 'unpaired' }
  | { kind: 'stopped' }
  | { kind: 'dependency_failure' };

export interface ShiftDrainReport {
  /** Facts the server answered or the transport failed on, this tick. */
  sent: number;
  stop: ShiftDrainStop;
}

export type ShiftTickAdmission =
  | { kind: 'started'; completed: Promise<ShiftDrainReport> }
  | { kind: 'already_running' };

export interface ShiftSyncEngine {
  runTickOnce(): ShiftTickAdmission;
  /** Settles when the tick in flight has settled, or after `timeoutMs` (RT-198). */
  drain(timeoutMs: number): Promise<void>;
}

type RetryResult = Extract<
  ShiftSyncResult,
  { kind: 'transient' | 'no_connection' | 'device_unauthorized' | 'envelope_unauthorized' }
>;
type SentResult = Exclude<ShiftSyncResult, { kind: 'not_sent' }>;

const SEND: Readonly<
  Record<ShiftFactKind, (client: ShiftSyncClient, input: ShiftSyncSend) => Promise<ShiftSyncResult>>
> = {
  open: (client, input) => client.openShift(input),
  movement: (client, input) => client.recordCashMovement(input),
  close: (client, input) => client.closeShift(input),
};

const DEPENDENCY_FAILURE: ShiftDrainStop = Object.freeze({ kind: 'dependency_failure' });
const UNPAIRED: ShiftDrainStop = Object.freeze({ kind: 'unpaired' });
const STOPPED: ShiftDrainStop = Object.freeze({ kind: 'stopped' });

/** The delay before the next attempt: the backoff, or `Retry-After` when longer. */
function retryDelayMs(input: {
  policy: BackoffPolicy;
  attempt: number;
  result: RetryResult;
}): number {
  const delay = backoffMs(input.policy, input.attempt);
  const retryAfterMs = input.result.kind === 'transient' ? input.result.retryAfterMs : undefined;
  return Math.max(delay, retryAfterMs ?? 0);
}

function addMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

/** Run a side-channel hook; a throwing hook never stops the drain. */
function notify(call: () => void): void {
  try {
    call();
  } catch {
    // A failing log sink must not stop the drain.
  }
}

/** A hook reported once per episode until `rearm`. */
function episode(hook: (() => void) | undefined): { report(): void; rearm(): void } {
  let reported = false;
  return {
    report() {
      if (reported) return;
      reported = true;
      notify(() => hook?.());
    },
    rearm() {
      reported = false;
    },
  };
}

export function createShiftSyncEngine(deps: ShiftSyncEngineDeps): ShiftSyncEngine {
  const { repo } = deps;
  const policy = deps.backoff ?? SALE_SYNC_BACKOFF_POLICY;
  const deviceUnauthorized = episode(deps.onDeviceUnauthorized);
  const dependencyFailure = episode(deps.onDependencyFailure);
  const isStopped = deps.isStopped ?? (() => false);
  let inFlight: Promise<ShiftDrainReport> | null = null;
  const closeHoldBoundMs = deps.closeHoldBoundMs ?? CLOSE_HOLD_BOUND_MS;
  const isBackendOnline = deps.isBackendOnline ?? (() => true);
  /** RT-1623: per held close (by seq), its online held time; dropped once it is sent or final. */
  const closeHolds = new Map<number, CloseHold>();

  function retry(input: { fact: QueuedShiftFact; result: RetryResult; now: string }): boolean {
    const { fact, result, now } = input;
    const delay = retryDelayMs({ policy, attempt: fact.attemptCount + 1, result });
    return repo.recordRetry({
      seq: fact.seq,
      now,
      nextRetryAt: addMs(now, delay),
      category: result.kind,
    });
  }

  function deadLetter(input: {
    fact: QueuedShiftFact;
    reason: ShiftSyncDeadLetterReason;
    now: string;
  }): boolean {
    const { fact, reason } = input;
    if (!repo.markDeadLetter({ seq: fact.seq, now: input.now, reason })) return false;
    notify(() => deps.onDeadLetter?.({ seq: fact.seq, factKind: fact.factKind, reason }));
    return true;
  }

  /**
   * RT-1442: the shift is closed by a manager on the server, so none of its
   * facts is sent again. The contract (RT-742, Late facts): 409
   * `shift_force_closed` on a close or an open re-delivery; a NEW movement keeps
   * 409 `shift_closed`. Causal order sends a shift's movements before its close,
   * so a movement's `shift_closed` cannot come from this till's own close.
   */
  function closedByManager(fact: QueuedShiftFact, result: SentResult): boolean {
    if (result.kind !== 'rejected') return false;
    if (result.reason === 'shift_force_closed') return true;
    return result.reason === 'shift_closed' && fact.factKind === 'movement';
  }

  function managerClosure(input: { fact: QueuedShiftFact; now: string }): boolean {
    const { fact, now } = input;
    if (
      !repo.recordManagerClosure({
        seq: fact.seq,
        now,
        shiftId: fact.shiftId,
        factKind: fact.factKind,
      })
    ) {
      return false;
    }
    notify(() => deps.onManagerClosed?.({ seq: fact.seq, factKind: fact.factKind }));
    return true;
  }

  /** Persist one outcome; false when the transition did not apply. */
  function record(fact: QueuedShiftFact, result: SentResult): boolean {
    const now = deps.now();
    if (result.kind === 'ok') return repo.markSynced({ seq: fact.seq, now });
    if (closedByManager(fact, result)) return managerClosure({ fact, now });
    if (result.kind === 'rejected') return deadLetter({ fact, reason: result.reason, now });
    return retry({ fact, result, now });
  }

  /** A device 401 is reported once per episode; any other server answer re-arms it. */
  function noteAnswer(result: SentResult): void {
    // An envelope 401 says nothing of the device credential.
    if (result.kind === 'no_connection' || result.kind === 'envelope_unauthorized') return;
    if (result.kind === 'device_unauthorized') deviceUnauthorized.report();
    else deviceUnauthorized.rearm();
  }

  /** How `fact` is sent: by its kind on the device path, `sendEnvelope` on the envelope path. */
  function sender(
    fact: QueuedShiftFact,
  ): ((input: ShiftSyncSend) => Promise<ShiftSyncResult>) | null {
    if (fact.authPath === 'device') return (input) => SEND[fact.factKind](deps.client, input);
    const { sendEnvelope } = deps.client;
    return sendEnvelope === undefined ? null : (input) => sendEnvelope.call(deps.client, input);
  }

  /** Send one due fact; the stop when the tick must end, else null. */
  async function sendOne(input: {
    terminalId: string;
    fact: QueuedShiftFact;
    progress: { sent: number };
  }): Promise<ShiftDrainStop | null> {
    const { terminalId, fact } = input;
    const send = sender(fact);
    if (send === null) return { kind: 'envelope_pending', seq: fact.seq };
    const result = await send({ terminalId, fact });
    // Stopped while the request was in flight: touch nothing local (RT-198).
    if (isStopped()) return STOPPED;
    if (result.kind === 'not_sent') return { kind: 'held', reason: result.reason };
    input.progress.sent += 1;
    noteAnswer(result);
    if (!record(fact, result)) throw new Error('shift sync: transition not applied');
    // RT-1623: only an applied final transition ends the hold window (a failed one keeps it).
    if (result.kind === 'ok' || result.kind === 'rejected') closeHolds.delete(fact.seq);
    return null;
  }

  /**
   * RT-1623: `fact` is a close whose shift still has unacknowledged refund executions and whose
   * online held time has not reached the bound. A held tick while Backend-Core is unreachable
   * neither starts nor advances the window (it breaks the online run). An expired hold is
   * reported once and the close goes out, and stays released in this process.
   */
  function closeHeld(fact: QueuedShiftFact, now: string): boolean {
    if (fact.factKind !== 'close' || deps.unacknowledgedRefundExecutions === undefined) {
      return false;
    }
    const unacknowledged = deps.unacknowledgedRefundExecutions(fact.shiftId);
    if (unacknowledged <= 0) return false;
    const hold = closeHolds.get(fact.seq) ?? { heldMs: 0, lastOnlineAt: null, expired: false };
    closeHolds.set(fact.seq, hold);
    if (hold.expired) return false;
    if (!isBackendOnline()) {
      hold.lastOnlineAt = null;
      return true;
    }
    const at = Date.parse(now);
    if (hold.lastOnlineAt !== null) {
      hold.heldMs += Math.min(Math.max(at - hold.lastOnlineAt, 0), CLOSE_HOLD_MAX_STEP_MS);
    }
    hold.lastOnlineAt = at;
    // An unreadable instant makes `heldMs` NaN, which counts as expired: never an unbounded hold.
    if (hold.heldMs < closeHoldBoundMs) return true;
    hold.expired = true;
    notify(() =>
      deps.onCloseHoldExpired?.({ seq: fact.seq, shiftId: fact.shiftId, unacknowledged }),
    );
    return false;
  }

  /** RTV-101: `fact` is a close naming its void cash and Backend-Core is not known to take it. */
  function awaitsServer(fact: QueuedShiftFact, scope: ShiftScope): boolean {
    if (fact.factKind !== 'close' || deps.voidCashAccepted === undefined) return false;
    if (!carriesVoidCash(fact.requestBody) || deps.voidCashAccepted(scope)) return false;
    notify(() => deps.onVoidCashHeld?.());
    return true;
  }

  /** Drain the current terminal's facts until a stop. */
  async function drainFacts(progress: { sent: number }): Promise<ShiftDrainStop> {
    if (isStopped()) return STOPPED;
    const terminalId = await deps.resolveTerminalId();
    if (isStopped()) return STOPPED;
    if (terminalId === null) return UNPAIRED;
    const scope = { tenantId: deps.tenantId, branchId: deps.branchId, terminalId };
    for (;;) {
      const now = deps.now();
      const next = repo.nextFact({ scope, now });
      if (next.kind !== 'due') return next;
      if (awaitsServer(next.fact, scope)) {
        return { kind: 'close_awaiting_server', seq: next.fact.seq };
      }
      if (closeHeld(next.fact, now)) return { kind: 'close_held', seq: next.fact.seq };
      const stop = await sendOne({ terminalId, fact: next.fact, progress });
      if (stop !== null) return stop;
    }
  }

  async function runTick(): Promise<ShiftDrainReport> {
    const progress = { sent: 0 };
    try {
      const stop = await drainFacts(progress);
      dependencyFailure.rearm();
      return { sent: progress.sent, stop };
    } catch {
      dependencyFailure.report();
      return { sent: progress.sent, stop: DEPENDENCY_FAILURE };
    } finally {
      inFlight = null;
    }
  }

  return {
    runTickOnce(): ShiftTickAdmission {
      if (inFlight !== null) return { kind: 'already_running' };
      inFlight = runTick();
      return { kind: 'started', completed: inFlight };
    },
    drain(timeoutMs) {
      return inFlight === null ? Promise.resolve() : settledWithin(inFlight, timeoutMs);
    },
  };
}
