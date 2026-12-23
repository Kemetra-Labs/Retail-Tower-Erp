import { setImmediate } from 'node:timers/promises';
import { AUDIT_SYNC_BACKOFF_POLICY, scheduleAuditSync } from '../audit/schedule-audit-sync.js';
import { createPricingStreamClient } from '../pricing/pricing-stream-client.js';
import { ProjectionStore, type PairingScope } from '../pricing/projection-store.js';
import { PricingReportSender } from '../pricing/report-sender.js';
import { PricingStreamDriver } from '../pricing/stream-driver.js';
import { processMonotonicMs, trustedClock } from '../trusted-clock/runtime.js';
import type { BrandingDeps } from './branding.js';
import { resolveApiBaseUrl } from './env.js';

/**
 * Whether this build may ask Backend-Core for its price list. Keep it `false` until the till can do ALL
 * of what `X-Pos-Pricing-Capable: 1` promises (spec 044 §7.3): read catalogue rows without a price, and
 * switch authority in stages. Each request also records the device as ready for the cutover, so one
 * sent too early would let a tenant switch while this till cannot follow.
 *
 * Before it becomes `true` there must also be a support step for a trusted clock that a wrong server
 * time pushed far ahead: until real time catches up, such a till would refuse every check.
 * And `exponentFor` must know every currency Backend-Core sells in: it reads JOD, OMR, IQD, LYD and TND
 * as two decimals, so a list with a three-decimal price in one of them is refused.
 */
const PRICING_STREAM_READY = false;

/** The acks and clock incidents: evidence, so a short wait costs nothing. */
const REPORT_INTERVAL_MS = 30_000;

type PricingStreamDeps = Pick<
  BrandingDeps,
  | 'db'
  | 'pairedWorkersLatch'
  | 'workerRegistry'
  | 'mainLogger'
  | 'backendFetch'
  | 'readSendableDeviceToken'
>;

/** RTV-20 B4 (spec 043 §5) — the paired-only workers that keep the till's price list current and report on it. */
export function registerPricingStream(
  deps: PricingStreamDeps,
  ready: boolean = PRICING_STREAM_READY,
): void {
  if (!ready) return;
  const client = createPricingStreamClient({
    baseUrl: resolveApiBaseUrl(),
    fetch: deps.backendFetch,
  });
  const currentScope = (): PairingScope | null => ProjectionStore.currentScope(deps.db);
  deps.pairedWorkersLatch.register('pricing stream', () => {
    const driver = new PricingStreamDriver({
      client,
      currentScope,
      openStore: (scope, pause) => new ProjectionStore({ db: deps.db, pause }, scope),
      pause: () => setImmediate(),
      readDeviceToken: deps.readSendableDeviceToken,
      clock: trustedClock,
      monotonicMs: processMonotonicMs,
      logger: deps.mainLogger,
    });
    deps.workerRegistry.register('pricing stream', () => {
      driver.stop();
    });
    void driver.requestTick();

    let reportsStopped = false;
    const sender = new PricingReportSender({
      db: deps.db,
      client,
      currentScope,
      readDeviceToken: deps.readSendableDeviceToken,
      isStopped: () => reportsStopped,
      logger: deps.mainLogger,
    });
    deps.workerRegistry.register(
      'pricing reports interval',
      scheduleAuditSync({
        flush: () => sender.flush(),
        latchStopped: () => {
          reportsStopped = true;
        },
        intervalMs: REPORT_INTERVAL_MS,
        backoff: AUDIT_SYNC_BACKOFF_POLICY,
        logger: deps.mainLogger,
      }),
    );
  });
}
