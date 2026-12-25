import { setImmediate } from 'node:timers/promises';
import { AUDIT_SYNC_BACKOFF_POLICY, scheduleAuditSync } from '../audit/schedule-audit-sync.js';
import type { DatabaseHandle } from '../db/client.js';
import { needsCatalogueRefresh } from '../pricing/authority-switch.js';
import { PriceList } from '../pricing/price-list.js';
import { createPricingStreamClient } from '../pricing/pricing-stream-client.js';
import { priceChecks } from '../pricing/price-checks.js';
import { ProjectionStore, type PairingScope } from '../pricing/projection-store.js';
import { PricingReportSender } from '../pricing/report-sender.js';
import { PricingStreamDriver } from '../pricing/stream-driver.js';
import { processMonotonicMs, trustedClock } from '../trusted-clock/runtime.js';
import type { BrandingDeps } from './branding.js';
import { resolveApiBaseUrl } from './env.js';

/**
 * Whether this build tells Backend-Core that it can follow a cutover (`X-Pos-Pricing-Capable: 1`,
 * spec 044 §7.3), on the catalogue read-down and on the pricing stream, and asks for its price list.
 * A pricing request also records the device as ready, so one sent too early would let a tenant switch
 * while this till cannot follow.
 *
 * A scan follows the authority of the catalogue the till holds, never this constant (`price-list.ts`): a
 * build switched off again after a cutover still holds a `pricing` catalogue, and then refuses to sell.
 *
 * Keep it `false` until the cashier sees that prices are old or that price changes are paused (spec 043
 * §7.3, §4.2), and a check runs at once on reconnect and on a manual refresh.
 *
 * Before it becomes `true` there must also be a support step for a trusted clock that a wrong server
 * time pushed far ahead: until real time catches up, such a till would refuse every check.
 *
 * The till sells only in EGP and only at prices that include tax, so a Store whose Price Book says
 * otherwise has nothing for sale under `pricing`: it must not be cut over.
 */
export const PRICING_STREAM_READY = false;

/** RTV-20 B4 (spec 043 §7, §8) — the prices a scan, a search and a resumed sale read. */
export function createPriceList(db: DatabaseHandle): PriceList {
  return new PriceList({
    db,
    clock: trustedClock,
    ready: PRICING_STREAM_READY,
    checks: priceChecks,
  });
}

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
  /** Ask for a catalogue sync now; one that is already running is enough. */
  refreshCatalogue: () => void,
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
      onManifestRead: () => {
        if (needsCatalogueRefresh(deps.db)) refreshCatalogue();
      },
      logger: deps.mainLogger,
    });
    priceChecks.bind(() => driver.checkNow());
    deps.workerRegistry.register('pricing stream', () => {
      priceChecks.bind(null);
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
