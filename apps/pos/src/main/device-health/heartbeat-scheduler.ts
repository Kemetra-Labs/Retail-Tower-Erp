/**
 * RT-1312 Phase 1 (P1-D1) — when the till sends its device heartbeat.
 *
 *   - once at start (the bootstrap starts it when the terminal is paired), then
 *     every {@link HEARTBEAT_INTERVAL_MS} after the last beat (the contract cadence);
 *   - soon after the sale-queue counts change: they are polled every
 *     {@link HEARTBEAT_POLL_MS}, and a change from what the last stored beat
 *     reported asks for a beat;
 *   - on {@link HeartbeatScheduler.requestBeat} (the bootstrap calls it on every
 *     update state change, the other contract trigger);
 *   - never a request less than {@link HEARTBEAT_MIN_GAP_MS} after the previous one
 *     was sent or its reply arrived: Backend-Core stores at most one beat per device
 *     per 60 s on its own receipt clock, so a closer one is not stored. A change
 *     during the cool-down is sent the moment it ends.
 *
 * `sale_queue` is sent only after a reply carried `pos_contract_revision` >= 2
 * (kept in memory with its receive time, {@link HeartbeatScheduler.lastAck}). The first beat after a start therefore
 * has none, and the gate opening asks for the next beat at once, so the counts
 * reach the Console one cool-down after start rather than 15 minutes later.
 *
 * RT-1635: `void_queue` and `return_queue` follow the same rules one revision
 * later: sent only after a reply carried revision >= 4, a change in either
 * asks for a beat, and the gate opening asks for the next beat at once.
 *
 * RT-1636: `device_seq` follows them at revision >= 5. A reply that opens that
 * gate also opens the till's persisted sequence gate (`openDeviceSeqGate`, the
 * floor is the high-water mark then, and every later such reply confirms it for
 * this app run); a 400 or a reply below revision 5 closes it, so a later re-open
 * starts a new floor.
 *
 * Failures (decided rules):
 *   - 400: the body was refused and nothing stored. The cached revision is
 *     dropped (a Backend-Core that went back to an older build refuses the
 *     `sale_queue` key), so the following beats omit it until a reply says 2 again.
 *     No faster retry.
 *   - 401: no faster retry: change and update-state requests are ignored until a
 *     reply accepts the credential again; the 15-minute beat still runs.
 *   - 5xx, an unreadable reply, a timeout or a network fault: an unsent count
 *     change stays unsent, so the next poll asks again (still 61 s apart).
 * Nothing here touches a sale, the sync, a shift or a sign-in, and nothing throws. The shift sync
 * reads `lastRevision()` to know whether a close may be sent yet, and asks for a beat while there is
 * none (RTV-101).
 * The log line carries the outcome and the HTTP status only.
 */
import type { HeartbeatClient, HeartbeatOutcome } from './heartbeat-client.js';
import { DEVICE_SEQ_MIN_REVISION, type DeviceSeqWindow } from './device-seq.js';
import {
  SALE_QUEUE_MIN_REVISION,
  VOID_RETURN_QUEUE_MIN_REVISION,
  buildHeartbeatBody,
  deviceSeqKey,
  saleQueueKey,
  unsettledQueuesKey,
  type HeartbeatFacts,
  type SaleQueueCounts,
  type UnsettledQueueCounts,
} from './heartbeat-wire.js';

export const HEARTBEAT_INTERVAL_MS = 15 * 60_000;
export const HEARTBEAT_POLL_MS = 30_000;
/** One second over Backend-Core's 60 s storage throttle. */
export const HEARTBEAT_MIN_GAP_MS = 61_000;

interface HeartbeatLogger {
  info(fields: Record<string, unknown>, msg: string): void;
  warn(fields: Record<string, unknown>, msg: string): void;
}

export interface HeartbeatSchedulerDeps {
  /** `readSendableDeviceToken`: null unless paired and not revoked (then nothing is sent). */
  readonly readToken: () => Promise<string | null>;
  /** Everything but the queue, read at beat time. */
  readonly readFacts: () => Omit<
    HeartbeatFacts,
    'saleQueue' | 'voidQueue' | 'returnQueue' | 'deviceSeq'
  >;
  /** The till's sale-queue counts (a local read); null or a throw = unknown. */
  readonly readSaleQueue: () => SaleQueueCounts | null;
  /** RT-1635: the till's unsettled void and return counts; null, a throw or not wired = unknown. */
  readonly readVoidQueue?: () => UnsettledQueueCounts | null;
  readonly readReturnQueue?: () => UnsettledQueueCounts | null;
  /** RT-1636: the current pairing's sequence window; null, a throw or not wired = unknown. */
  readonly readDeviceSeq?: () => DeviceSeqWindow | null;
  /**
   * RT-1636: the till's persisted sequence gate. `open` on a reply with revision >= 5,
   * `close` on a 400. Not wired = no gate (nothing is persisted).
   */
  readonly deviceSeqGate?: { readonly open: () => void; readonly close: () => void };
  readonly client: Pick<HeartbeatClient, 'report'>;
  readonly logger: HeartbeatLogger;
  readonly now?: () => number;
}

export interface HeartbeatScheduler {
  /** The first beat and the timers. Idempotent. */
  start(): void;
  /** A beat as soon as the cool-down allows (ignored after a 401, until a reply accepts again). */
  requestBeat(): void;
  /** Clears every timer; a reply still in flight changes nothing afterwards. Idempotent. */
  stop(): void;
  /** The last readable `HeartbeatAck` and when it arrived (terminal clock, ms); null when none. */
  lastAck(): LastHeartbeatAck | null;
  /**
   * RTV-101: the revision of the last readable reply of this app run, kept through failures and a
   * 400 (unlike {@link lastAck}); null before the first.
   */
  lastRevision(): number | null;
}

interface LastHeartbeatAck {
  readonly posContractRevision: number;
  /** When the reply was received, measured by the terminal (D-3 freshness). */
  readonly receivedAt: number;
}

type Timer = ReturnType<typeof setTimeout>;

/** What a beat reads about the till's queues (sent only while the sale gate is open). */
interface Queues {
  readonly sale: SaleQueueCounts | null;
  readonly voids: UnsettledQueueCounts | null;
  readonly returns: UnsettledQueueCounts | null;
  /** True when the void and return gate (revision >= 4) was open at read time. */
  readonly withVoidReturn: boolean;
  readonly deviceSeq: DeviceSeqWindow | null;
  /** True when the device-sequence gate (revision >= 5) was open at read time (RT-1636). */
  readonly withDeviceSeq: boolean;
}

/** A local read that never throws: a throw or a missing reader is unknown (null). */
function safely<T>(read: (() => T | null) | undefined): T | null {
  try {
    return read?.() ?? null;
  } catch {
    return null;
  }
}

/** The change key of a read; null when the sale queue is unknown (nothing to compare). */
function keyOf(q: Queues): string | null {
  if (q.sale === null) return null;
  const vr = q.withVoidReturn ? unsettledQueuesKey(q.voids, q.returns) : '';
  const seq = q.withDeviceSeq ? deviceSeqKey(q.deviceSeq) : '';
  return `${saleQueueKey(q.sale)}|${vr}|${seq}`;
}

function unref(timer: Timer): Timer {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

const OUTCOME_LOG = 'device_heartbeat:reported';

/** True when the last readable ack carries at least `min` (a gate is closed without an ack). */
function revisionAtLeast(ack: LastHeartbeatAck | null, min: number): boolean {
  return ack !== null && ack.posContractRevision >= min;
}

/** True when this reply opened a gate the previous one kept closed (the next beat goes at once). */
function anyGateOpened(before: LastHeartbeatAck | null, after: LastHeartbeatAck): boolean {
  return [SALE_QUEUE_MIN_REVISION, VOID_RETURN_QUEUE_MIN_REVISION, DEVICE_SEQ_MIN_REVISION].some(
    (min) => !revisionAtLeast(before, min) && revisionAtLeast(after, min),
  );
}

/** A gate hook is a local write; a throw must never abort the beat. */
function gateHook(call: (() => void) | undefined): void {
  try {
    call?.();
  } catch {
    // The persisted gate stays as it was; the next reply tries again.
  }
}

/** The beat body: the queues (and the RT-1636 window) only for the gates open at read time. */
function heartbeatBodyFor(
  facts: ReturnType<HeartbeatSchedulerDeps['readFacts']>,
  includeSaleQueue: boolean,
  queues: Queues | null,
): ReturnType<typeof buildHeartbeatBody> {
  return buildHeartbeatBody(
    {
      ...facts,
      saleQueue: queues?.sale ?? null,
      voidQueue: queues?.voids ?? null,
      returnQueue: queues?.returns ?? null,
      deviceSeq: queues?.deviceSeq ?? null,
    },
    {
      includeSaleQueue,
      includeVoidReturnQueues: queues?.withVoidReturn === true,
      includeDeviceSeq: queues?.withDeviceSeq === true,
    },
  );
}

export function createHeartbeatScheduler(deps: HeartbeatSchedulerDeps): HeartbeatScheduler {
  const now = deps.now ?? Date.now;
  let started = false;
  let stopped = false;
  let inFlight = false;
  let pending = false;
  let authRefused = false;
  let lastAttemptAt: number | null = null;
  let ack: LastHeartbeatAck | null = null;
  let lastRevision: number | null = null;
  let reportedQueueKey: string | null = null;
  let intervalTimer: Timer | undefined;
  let deferTimer: Timer | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  // Read through functions: an await can change them, which flow narrowing cannot see.
  const isStopped = (): boolean => stopped;
  const hasPending = (): boolean => pending;
  const gateOpen = (): boolean => revisionAtLeast(ack, SALE_QUEUE_MIN_REVISION);
  const voidReturnGateOpen = (): boolean => revisionAtLeast(ack, VOID_RETURN_QUEUE_MIN_REVISION);
  const deviceSeqGateOpen = (): boolean => revisionAtLeast(ack, DEVICE_SEQ_MIN_REVISION);

  function readQueues(): Queues {
    const withVoidReturn = voidReturnGateOpen();
    const withDeviceSeq = deviceSeqGateOpen();
    return {
      sale: safely(deps.readSaleQueue),
      voids: withVoidReturn ? safely(deps.readVoidQueue) : null,
      returns: withVoidReturn ? safely(deps.readReturnQueue) : null,
      withVoidReturn,
      deviceSeq: withDeviceSeq ? safely(deps.readDeviceSeq) : null,
      withDeviceSeq,
    };
  }

  function apply(outcome: HeartbeatOutcome, sent: Queues | null) {
    if (outcome.kind === 'acked') {
      const before = ack;
      ack = { posContractRevision: outcome.posContractRevision, receivedAt: now() };
      lastRevision = outcome.posContractRevision;
      authRefused = false;
      const sentKey = sent === null ? null : keyOf(sent);
      if (sentKey !== null) reportedQueueKey = sentKey;
      // A reply below revision 5 closes a gate a previous run persisted (a downgraded server).
      gateHook(deviceSeqGateOpen() ? deps.deviceSeqGate?.open : deps.deviceSeqGate?.close);
      if (anyGateOpened(before, ack)) pending = true;
    } else if (outcome.kind === 'rejected') {
      gateHook(deps.deviceSeqGate?.close);
      ack = null;
      reportedQueueKey = null;
      authRefused = false;
    } else if (outcome.kind === 'unauthorized') {
      authRefused = true;
    }
  }

  function log(outcome: HeartbeatOutcome): void {
    const fields =
      'status' in outcome
        ? { outcome: outcome.kind, status: outcome.status }
        : { outcome: outcome.kind };
    if (outcome.kind === 'acked') deps.logger.info(fields, OUTCOME_LOG);
    else deps.logger.warn(fields, OUTCOME_LOG);
  }

  async function send(): Promise<void> {
    const token = await deps.readToken();
    if (stopped) return;
    if (token === null || token === '') {
      // An attempt without a credential still counts toward the 61 s floor, or a changed
      // queue would retry (read the token and log) on every 30 s poll while revoked/unpaired.
      lastAttemptAt = now();
      deps.logger.info({ outcome: 'no_credential' }, OUTCOME_LOG);
      return;
    }
    const includeSaleQueue = gateOpen();
    const queues = includeSaleQueue ? readQueues() : null;
    const body = heartbeatBodyFor(deps.readFacts(), includeSaleQueue, queues);
    lastAttemptAt = now();
    let outcome: HeartbeatOutcome;
    try {
      outcome = await deps.client.report(token, body);
    } finally {
      // The cool-down counts from the reply too: Backend-Core throttles on its receipt clock,
      // so a slow reply must not let the next beat land inside its 60 s window.
      lastAttemptAt = now();
    }
    if (isStopped()) return;
    apply(outcome, queues);
    log(outcome);
  }

  async function beat(): Promise<void> {
    if (stopped) return;
    if (inFlight) {
      pending = true;
      return;
    }
    clearTimeout(deferTimer);
    deferTimer = undefined;
    clearTimeout(intervalTimer);
    inFlight = true;
    pending = false;
    try {
      await send();
    } catch {
      deps.logger.warn({ outcome: 'failed' }, OUTCOME_LOG);
    } finally {
      inFlight = false;
    }
    if (isStopped()) return;
    intervalTimer = unref(setTimeout(() => void beat(), HEARTBEAT_INTERVAL_MS));
    if (hasPending()) requestBeat();
  }

  function requestBeat(): void {
    if (stopped || authRefused) return;
    if (inFlight) {
      pending = true;
      return;
    }
    const wait = lastAttemptAt === null ? 0 : lastAttemptAt + HEARTBEAT_MIN_GAP_MS - now();
    if (wait <= 0) {
      void beat();
      return;
    }
    pending = true;
    deferTimer ??= unref(
      setTimeout(() => {
        deferTimer = undefined;
        void beat();
      }, wait),
    );
  }

  function poll(): void {
    if (stopped || inFlight || !gateOpen()) return;
    const key = keyOf(readQueues());
    if (key !== null && key !== reportedQueueKey) requestBeat();
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      pollTimer = unref(setInterval(poll, HEARTBEAT_POLL_MS));
      void beat();
    },
    requestBeat,
    stop() {
      stopped = true;
      clearTimeout(intervalTimer);
      clearTimeout(deferTimer);
      clearInterval(pollTimer);
    },
    lastAck: () => ack,
    lastRevision: () => lastRevision,
  };
}
