import type { SafetyFeedService } from '../inventory-safety/safety-feed-service.js';
import { registerTrackedLinesHandlers } from '../ipc/tracked-lines.js';
import { createTrackedLineCredentialResolver } from '../tracked-lines/tracked-line-credential.js';
import { createTrackedLinesClient } from '../tracked-lines/tracked-lines-client.js';
import { createTrackedLinesService } from '../tracked-lines/tracked-lines-service.js';
import type { CatalogueDeps } from './catalogue.js';
import { resolveApiBaseUrl } from './env.js';

/**
 * RT-454 S3 — the `trackedLines.*` bridge (`pos-sales/tracked-lines.yaml`): the lot list and the Tracked
 * Line Validation, behind the safety feed's tracked-selling gate and the operator session. Called from
 * `registerCatalogue` with the same deps (RT-893: `index.ts` may not grow). The credential follows the
 * session's role and is resolved here in main; it never crosses the bridge.
 */
export function registerTrackedLines(deps: CatalogueDeps, safety: SafetyFeedService): void {
  const { operatorSessionManager, operatorEnvelopeHolder } = deps;
  const service = createTrackedLinesService({
    client: createTrackedLinesClient({ baseUrl: resolveApiBaseUrl(), fetch: deps.backendFetch }),
    safety,
    resolveCredential: createTrackedLineCredentialResolver({
      getSessionRecord: () => operatorSessionManager.getCurrent(),
      getEnvelope: (backendSessionId) => operatorEnvelopeHolder.get(backendSessionId),
      readDeviceToken: deps.readSendableDeviceToken,
    }),
  });
  registerTrackedLinesHandlers(deps.guardedIpcMain, {
    service,
    safety,
    hasSession: () => operatorSessionManager.getCurrent() !== null,
  });
}
