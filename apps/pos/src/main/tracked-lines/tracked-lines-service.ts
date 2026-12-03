/**
 * RT-454 S3 — the till side of tracked selling: the lot list and the Tracked Line Validation, behind the
 * tracked-selling gate.
 *
 * Rules (`pos-sales/tracked-lines.yaml`):
 *   • the gate first: while the safety feed does not say tracked selling is on for this pairing (never
 *     synced, a sync failed under a new pairing, or the switch is off), neither operation is called and
 *     the answer is `off` (the contract: the POS MUST NOT call either while it is false);
 *   • the credential follows the session's role, resolved here in main and never bridged: a manager or
 *     admin sends the `pos_operator` envelope; a cashier sends the device token and its own user id, and
 *     needs a live online admission (the server checks it again);
 *   • a request the contract would refuse as 400 is not sent (malformed id, quantity, line ref or code);
 *   • any answer other than a contract-valid 200 is `unavailable`: the till cannot complete the line;
 *   • a TLV that reports a newer Safety Revision than the till's starts a safety sync at once, so a
 *     recall that landed since the last sync reaches the till without waiting for the schedule.
 */

import type { SafetyFeedService } from '../inventory-safety/safety-feed-service.js';
import type {
  TrackedLineCredential,
  TrackedLineIdentity,
  TrackedLineValidation,
  TrackedLinesClient,
  TrackedLotList,
  ValidateTrackedLineInput,
} from './tracked-lines-client.js';

type LotsResult =
  | { readonly kind: 'ok'; readonly list: TrackedLotList }
  | { readonly kind: 'off' | 'unavailable' | 'invalid_request' };

type ValidateResult =
  | { readonly kind: 'ok'; readonly validation: TrackedLineValidation }
  | { readonly kind: 'off' | 'unavailable' | 'invalid_request' };

export interface TrackedLinesService {
  listLots(productId: string): Promise<LotsResult>;
  validate(input: ValidateTrackedLineInput): Promise<ValidateResult>;
}

export interface TrackedLinesServiceDeps {
  readonly client: TrackedLinesClient;
  readonly safety: Pick<SafetyFeedService, 'view' | 'sync'>;
  /** The credential of the live operator session, or null when it has none. */
  readonly resolveCredential: () => Promise<TrackedLineCredential | null>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const QUANTITY = /^(?!0+(?:\.0+)?$)[0-9]{1,13}(\.[0-9]{1,6})?$/;
const SELECTIONS: ReadonlySet<unknown> = new Set([
  'scanned',
  'fefo_suggested',
  'operator_selected',
]);

function identityIsValid(identity: TrackedLineIdentity): boolean {
  if ('identityId' in identity) return UUID.test(identity.identityId);
  const { code, expiryDate } = identity;
  const codeOk = code.length >= 1 && code.length <= 128;
  return codeOk && (expiryDate === undefined || DATE.test(expiryDate));
}

/** True when the request is one the contract accepts (it would otherwise be a 400). */
export function isValidRequest(input: ValidateTrackedLineInput): boolean {
  return (
    UUID.test(input.productId) &&
    identityIsValid(input.identity) &&
    QUANTITY.test(input.quantity) &&
    SELECTIONS.has(input.selection) &&
    input.draftLineRef.length >= 1 &&
    input.draftLineRef.length <= 100
  );
}

export function createTrackedLinesService(deps: TrackedLinesServiceDeps): TrackedLinesService {
  const { client, safety } = deps;

  /** The credential when tracked selling is on; otherwise why not. */
  async function admit(): Promise<
    | { readonly ok: true; readonly credential: TrackedLineCredential; readonly revision: number }
    | { readonly ok: false; readonly kind: 'off' | 'unavailable' }
  > {
    const view = await safety.view();
    if (!view.trackedSellingEnabled || view.revision === null) return { ok: false, kind: 'off' };
    const credential = await deps.resolveCredential();
    if (credential === null) return { ok: false, kind: 'unavailable' };
    return { ok: true, credential, revision: view.revision };
  }

  function syncIfBehind(serverRevision: number, tillRevision: number): void {
    if (serverRevision > tillRevision) void safety.sync();
  }

  return {
    async listLots(productId) {
      if (!UUID.test(productId)) return { kind: 'invalid_request' };
      const admitted = await admit();
      if (!admitted.ok) return { kind: admitted.kind };
      const outcome = await client.listLots(productId, admitted.credential);
      if (outcome.kind === 'ok') syncIfBehind(outcome.list.safetyRevision, admitted.revision);
      return outcome;
    },
    async validate(input) {
      if (!isValidRequest(input)) return { kind: 'invalid_request' };
      const admitted = await admit();
      if (!admitted.ok) return { kind: admitted.kind };
      const outcome = await client.validate(input, admitted.credential);
      if (outcome.kind === 'ok') syncIfBehind(outcome.validation.safetyRevision, admitted.revision);
      return outcome;
    },
  };
}
