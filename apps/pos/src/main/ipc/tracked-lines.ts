import type { IpcMain } from 'electron';

import { TRACKED_LINES_IPC_CHANNELS } from '../../shared/tracked-lines/channels.js';
import type {
  TrackedLineValidateResponse,
  TrackedLinesStatusResponse,
  TrackedLotView,
  TrackedLotsResponse,
} from '../../shared/tracked-lines/types.js';
import type { SafetyFeedService } from '../inventory-safety/safety-feed-service.js';
import type {
  TrackedLineIdentity,
  TrackedLot,
  TrackingSelection,
  ValidateTrackedLineInput,
} from '../tracked-lines/tracked-lines-client.js';
import type { TrackedLinesService } from '../tracked-lines/tracked-lines-service.js';

/**
 * RT-454 S3 — `trackedLines:*` IPC registration. A thin wire-up: every handler first requires an operator
 * session, then answers from the tracked-lines service. The renderer sends only the product, the lot it
 * chose, the quantity, how it was chosen and its own draft-line reference; the credential, tenant, store
 * and terminal never cross the bridge. A malformed request is refused generically, before any call.
 */

export interface TrackedLinesHandlerDeps {
  readonly service: TrackedLinesService;
  readonly safety: Pick<SafetyFeedService, 'view'>;
  /** True while an operator session is active. */
  readonly hasSession: () => boolean;
}

type Raw = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown): Raw | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Raw) : null;

const optionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === 'string';

function identityOf(v: Raw): TrackedLineIdentity | null {
  const { identity_id: identityId, code, expiry_date: expiryDate } = v;
  if (!optionalString(identityId) || !optionalString(code) || !optionalString(expiryDate)) {
    return null;
  }
  if (identityId !== undefined) {
    return code === undefined && expiryDate === undefined ? { identityId } : null;
  }
  if (code === undefined) return null;
  return expiryDate === undefined ? { code } : { code, expiryDate };
}

/** The service input when the renderer request is well-typed, else null. */
export function validateInputOf(request: unknown): ValidateTrackedLineInput | null {
  const v = asRecord(request);
  if (v === null) return null;
  const { product_id: productId, quantity, selection, draft_line_ref: draftLineRef } = v;
  if (typeof productId !== 'string' || typeof quantity !== 'string') return null;
  if (typeof selection !== 'string' || typeof draftLineRef !== 'string') return null;
  const identity = identityOf(v);
  if (identity === null) return null;
  return {
    productId,
    identity,
    quantity,
    selection: selection as TrackingSelection,
    draftLineRef,
  };
}

const lotView = (lot: TrackedLot): TrackedLotView => ({
  identity_id: lot.identityId,
  code: lot.code,
  expiry_date: lot.expiryDate,
});

export function registerTrackedLinesHandlers(
  ipcMain: IpcMain,
  deps: TrackedLinesHandlerDeps,
): void {
  const { service, safety, hasSession } = deps;

  ipcMain.handle(
    TRACKED_LINES_IPC_CHANNELS.STATUS,
    async (): Promise<TrackedLinesStatusResponse> => {
      if (!hasSession()) return { kind: 'refused', reason: 'no_session' };
      const view = await safety.view();
      return {
        kind: 'ok',
        tracked_selling_enabled: view.trackedSellingEnabled,
        stale: view.stale,
        safety_revision: view.revision,
        synced_at: view.syncedAt,
      };
    },
  );

  ipcMain.handle(
    TRACKED_LINES_IPC_CHANNELS.LOTS,
    async (_event, request: unknown): Promise<TrackedLotsResponse> => {
      if (!hasSession()) return { kind: 'refused', reason: 'no_session' };
      const productId = asRecord(request)?.product_id;
      if (typeof productId !== 'string') return { kind: 'refused', reason: 'invalid_request' };
      const result = await service.listLots(productId);
      if (result.kind === 'invalid_request') return { kind: 'refused', reason: 'invalid_request' };
      if (result.kind !== 'ok') return { kind: result.kind };
      const { list } = result;
      return {
        kind: 'ok',
        product_id: list.productId,
        business_date: list.businessDate,
        fefo_policy: list.fefoPolicy,
        safety_revision: list.safetyRevision,
        lots: list.lots.map((lot) => ({
          ...lotView(lot),
          fefo_rank: lot.fefoRank,
          sellable_position: lot.sellablePosition,
        })),
      };
    },
  );

  ipcMain.handle(
    TRACKED_LINES_IPC_CHANNELS.VALIDATE,
    async (_event, request: unknown): Promise<TrackedLineValidateResponse> => {
      if (!hasSession()) return { kind: 'refused', reason: 'no_session' };
      const input = validateInputOf(request);
      if (input === null) return { kind: 'refused', reason: 'invalid_request' };
      const result = await service.validate(input);
      if (result.kind === 'invalid_request') return { kind: 'refused', reason: 'invalid_request' };
      if (result.kind !== 'ok') return { kind: result.kind };
      const { validation } = result;
      const common = {
        validation_id: validation.validationId,
        validated_at: validation.validatedAt,
        safety_revision: validation.safetyRevision,
      };
      if (validation.outcome === 'refused') {
        return { ...common, kind: 'refused_lot', reason: validation.reason };
      }
      return {
        ...common,
        kind: 'accepted',
        identity: lotView(validation.identity),
        fefo_suggestion:
          validation.fefoSuggestion === null ? null : lotView(validation.fefoSuggestion),
      };
    },
  );
}
