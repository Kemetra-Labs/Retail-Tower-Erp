import { createSafetyFeedClient } from '../inventory-safety/safety-feed-client.js';
import {
  createSafetyFeedService,
  type SafetyFeedService,
} from '../inventory-safety/safety-feed-service.js';
import { scopeOfPairing } from './availability.js';
import type { CatalogueDeps } from './catalogue.js';
import { resolveApiBaseUrl } from './env.js';

/**
 * RT-454 S2 — the inventory safety feed worker (`inventory/inventory-safety-feed.yaml`): the till's hold
 * set, Safety Revision, Safety TTL and the `tracked_selling_enabled` gate, synced for the paired store
 * three times per TTL. Called from `registerCatalogue` with the same deps (RT-893: `index.ts` may not grow).
 *
 * It registers no bridge yet: the lot picker (RT-454 S3) reads the returned service. Until a sync under the
 * current pairing succeeds, tracked selling reads as off. Like the availability worker it is not observed by
 * the RT-215 revocation detector; a 401 here only fails the sync.
 */
export function registerInventorySafety(deps: CatalogueDeps): SafetyFeedService {
  const { pairingStore, mainLogger } = deps;
  const service = createSafetyFeedService({
    client: createSafetyFeedClient({
      baseUrl: resolveApiBaseUrl(),
      fetch: deps.backendFetch,
      readToken: deps.readSendableDeviceToken,
    }),
    readScope: async () => scopeOfPairing(await pairingStore.getStatus()),
    now: () => new Date(),
    // Only the error's class name is logged: never a message, body or token.
    onError: (error) => {
      const name = error instanceof Error ? error.name : 'unknown';
      mainLogger.warn({ error: name }, 'inventory_safety:sync_failed');
    },
  });
  deps.pairedWorkersLatch.register('inventory safety sync', () => {
    deps.workerRegistry.register('inventory safety sync', service.start());
    mainLogger.info('inventory_safety:started');
  });
  return service;
}
