/**
 * 021-pos-maintainability-rescue S1 — background-worker lifecycle.
 *
 * Owns the process-lifetime background workers' TEARDOWN: the stop callbacks,
 * their fixed ordering, failure isolation, and idempotency. Previously these
 * lived in `src/main/index.ts` as three module-scope `let` handles plus a
 * `runStopper` helper called from `closeDbHandle()`.
 *
 * **What this module does NOT own.** Worker *construction* stays at the
 * composition root, inside the branches that already gate it (the
 * `sale_finalization` feature flag for the finalize listener; the
 * paired-terminal branch for the read-down driver and the sale-sync interval).
 * Those branches carry the dependencies each worker needs, and moving them
 * would change startup wiring. Registration is therefore what encodes the
 * gate: a worker that is never started is never registered, and `stopAll()`
 * simply has nothing to stop for it.
 *
 * **Ordering is load-bearing.** Workers stop in a fixed order —
 * finalize → read-down → sale-sync — and the whole registry drains BEFORE the
 * DB handle closes, so a mid-flight background tick can never run against a
 * closed handle. `closeDbHandle()` at the composition root preserves that
 * sequencing by calling `stopAll()` first.
 *
 * **Idempotency is load-bearing.** On a normal Windows exit the shutdown path
 * is reached twice: `window-all-closed` closes the handle and then calls
 * `app.quit()`, whose `quit` listener closes it again. Each stop callback is
 * cleared as it runs (including when it throws), so a second `stopAll()` is a
 * no-op rather than a double `clearInterval` / double `stop()`.
 *
 * **Failures are isolated, never propagated.** A throwing stop routine is
 * logged and teardown continues — matching the previous `runStopper`
 * behaviour, where one wedged worker must not strand the rest or block quit.
 */

/**
 * The workers this registry manages, in the order they MUST be stopped.
 *
 * Order rationale (carried forward from the previous inline implementation):
 * the finalize listener is stopped first because it is the writer closest to
 * the sale-durability path, then the read-down driver, then the sale-sync
 * interval — after which the DB handle is safe to close.
 */
const STOP_ORDER = [
  'finalize listener',
  'read-down driver',
  // RT-475 — the tenant branding read-down (startup + hourly). It writes the
  // branding cache, so it stops with the catalogue read-down, before the DB closes.
  'branding read-down',
  // RT-388 — the shift variance policy read (the paired worker's start, each new operator
  // session, before an open). It writes the policy cache, so it stops with the read-down
  // workers, before the DB closes.
  'variance policy read',
  // RTV-166 — the store's receipt details read (paired start, hourly, each operator session). It
  // writes the details cache, so it stops with the read-down workers, before the DB closes.
  'receipt details read',
  // RT-1339 — the store's Offer Pack read-down (start + 5 min). It writes only the Pack file
  // beside the database, so it stops with the other read-down workers, before the DB closes.
  'offer pack read-down',
  // RT-1578 — the store-availability refresh (start + 15 min). It writes the availability cache,
  // so it stops with the other read-down workers, before the DB closes.
  'availability refresh',
  // RT-454 S2 — the inventory safety feed sync (start, three times per Safety TTL). Memory only,
  // no DB write; it stops with the other read-down workers.
  'inventory safety sync',
  // RTV-20 B4 — the price list download (served interval, backoff). It writes the DB in small steps, so it
  // stops with the other read-down workers, before the DB closes.
  'pricing stream',
  // Its acks and clock incidents (30 s, backoff). It deletes the rows it sent.
  'pricing reports interval',
  'sale-sync interval',
  // RT-1231 — the audit upload (D-2 privileged events). It writes the audit
  // sync state, so it stops with the sale-sync interval, before the DB closes.
  'audit-sync interval',
  // RT-1490 — the unknown-item capture drain (30 s, backoff). It writes its queue
  // table, so it stops with the audit upload it mirrors, before the DB closes.
  'unknown-item capture interval',
  // RT-1836 — the lost-demand drain (30 s, backoff), the same shape. It writes its queue
  // table, so it stops right after the unknown-item drain, before the DB closes.
  'lost-demand capture interval',
  // RT-1312 — the device heartbeat (start, 15 min, queue change). Its sale-queue
  // poll reads the sync state, so it stops with the sync workers, before the DB closes.
  'device heartbeat',
  // RT-373 — the device token rotation (start, hourly, a due RT-639 hint). It writes
  // the sealed token to the secrets table, so it stops before the DB closes.
  'device token rotation',
  // RT-603 — the terminal status push (1 s refresh). Its sync read uses the DB,
  // so it stops with the sale-sync drain it reads, before the DB closes.
  'terminal status push',
  // RT-17 slice 3 — the shift sync interval (the shift outbox drain, flag-gated).
  // Stopped right after the sale-sync interval, like it, before the DB closes.
  'shift-sync interval',
  // RT-15 S2 — the return resolver (startup + interval re-send of unresolved
  // returns). Stopped after the sale-sync interval, before the DB handle closes.
  'returns resolver',
  // RT-530 — the sale-void sender (startup + interval send of journaled voids
  // under the requester's envelope). Stopped after the returns resolver, before
  // the DB handle closes.
  'sale-void interval',
  // RTV-102 — the voucher reversal resolver (start, on demand, 5 min). It writes the payment lines, so it
  // stops before the DB handle closes.
  'voucher reversal resolver',
  // RT-113 P2 — the cashier admission heartbeat. Its stop is the shutdown latch:
  // no heartbeat, `end` or session change runs afterwards. It writes nothing
  // to the DB today; stopped last, still before the DB handle closes.
  'cashier admission heartbeat',
  // RT-113 P1.2 (OD7) — the offline grant clock tick (60 s): raises the clock
  // high-water mark and retries any held grant invalidation. It writes the DB,
  // so it stops before the handle closes; after the heartbeat, whose last
  // outcome may still reach the grant seam.
  'offline grant clock tick',
  // RTV-20 B4 — the trusted clock's once-a-minute read. It writes the sealed clock marks, once more as
  // it stops, so it stops after every worker that can anchor the clock and before the DB handle closes.
  'trusted clock read',
  // RT-601 — the terminal status tick (applies the monitor's recovery hold and
  // freshness window, logs transitions). It never touches the DB; stopped last.
  'terminal status tick',
] as const;

export type WorkerName = (typeof STOP_ORDER)[number];

/** Minimal logger seam — satisfied by the pino main logger and by `console`. */
export interface WorkerRegistryLogger {
  error(...args: unknown[]): void;
}

export interface WorkerRegistryDeps {
  logger: WorkerRegistryLogger;
}

export interface WorkerRegistry {
  /**
   * Record a worker's stop callback. Called at the site where the worker is
   * started, so that not-started implies not-registered. Re-registering the
   * same name replaces the previous callback (the old one is never invoked).
   */
  register(name: WorkerName, stop: () => void): void;
  /**
   * Stop every registered worker in {@link STOP_ORDER}, clearing each as it
   * runs. Never throws: a failing stop routine is logged and teardown
   * continues. Safe to call repeatedly — subsequent calls are no-ops.
   */
  stopAll(): void;
  /** True while at least one worker is registered. Primarily for assertions. */
  hasRegistered(): boolean;
}

export function createWorkerRegistry(deps: WorkerRegistryDeps): WorkerRegistry {
  const stoppers = new Map<WorkerName, () => void>();

  return {
    register(name: WorkerName, stop: () => void): void {
      stoppers.set(name, stop);
    },

    stopAll(): void {
      for (const name of STOP_ORDER) {
        const stop = stoppers.get(name);
        if (stop === undefined) continue;
        // Clear BEFORE invoking so a throwing stopper is not retried on a
        // second stopAll() — this is what keeps the double-shutdown path
        // (window-all-closed → quit) idempotent.
        stoppers.delete(name);
        try {
          stop();
        } catch (err) {
          deps.logger.error(`[pos-pulse] failed to stop ${name}:`, err);
        }
      }
    },

    hasRegistered(): boolean {
      return stoppers.size > 0;
    },
  };
}
