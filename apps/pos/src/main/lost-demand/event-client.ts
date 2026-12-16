/**
 * RT-1836 — the Backend-Core `posCaptureLostDemand` client
 * (`POST /api/pos/v1/catalog/lost-demand`, `catalog/lost-demand.yaml`).
 *
 * Built on the RT-880 shared transport. Two credentials (contract 1.1.0-draft, RT-1844 / RT-1845):
 *   • envelope path: the `pos_operator` envelope, for a row recorded by a manager or admin (or before RT-1845);
 *   • device path: the paired device token plus `operator_user_id`, the admitted cashier who recorded the row
 *     (`cashier_user_id`), whoever is signed in now. Backend-Core accepts it only when a cashier admission of
 *     this device covered `captured_at`.
 * No token → no request. Every send carries the row's
 * `client_event_id` as `Idempotency-Key` (the contract requires them equal), so a resend replays the first
 * answer. The body is the contract's: the event key, reason, item kind, exactly one subject field, the
 * quantity, the business day, the instant and `source: cashier_manual`. The principal supplies tenant,
 * store, terminal and operator.
 *
 * Status table:
 *   200 / 201                 → accepted (201 recorded; 200 already recorded)
 *   401 / 403 (envelope)      → unauthorized (the envelope is stale; the row waits for a good one)
 *   401 (device)              → unauthorized (the device token is revoked or stale; the drain stops)
 *   403 (device) `refused`    → refused: the cashier claim was refused, a property of the row (no covering
 *                               admission, a revoked cashier, clock skew), never of the device. The drain does not
 *                               settle it: it falls the row back to the envelope path, so it is never lost
 *   403 (device) other code   → retry (an edge or proxy 403 must not refuse the queue)
 *   429 `daily_cap_reached`   → refused for good (the contract: "not a retry signal")
 *   429 any other code        → retry (an edge rate limit must not lose events)
 *   404 / 408 / 425 / 5xx     → retry (404: a Backend-Core or edge without the route)
 *   any other status (400, 409 key conflict, 422 pii_suspected / product_not_available, …)
 *                             → refused for good
 *   no answer (network, timeout, unreadable body) → unreachable
 *
 * The answer body is read only for its error code, with a byte cap. Never throws; never logs or stores a
 * token.
 */
import {
  operatorSendKind,
  type OperatorClientDeps,
  type OperatorSendKind,
  type OperatorSendOutcome,
} from '../http/operator-outbox.js';
import { createBackendTransport } from '../http/transport.js';
import type { LostDemandPath, PendingLostDemand } from './event-store.js';

const LOST_DEMAND_PATH = '/api/pos/v1/catalog/lost-demand';
const LOST_DEMAND_REQUEST_TIMEOUT_MS = 10_000;
/** The answers are small; only an error code is read. */
const LOST_DEMAND_MAX_BODY_BYTES = 64 * 1024;
const DAILY_CAP_CODE = 'daily_cap_reached';

export type LostDemandSendOutcome = OperatorSendOutcome;

export interface LostDemandSendInput {
  readonly event: PendingLostDemand;
  /** The envelope (envelope path) or the device token (device path). */
  readonly token: string;
  readonly path: LostDemandPath;
}

export interface LostDemandClient {
  send(input: LostDemandSendInput): Promise<LostDemandSendOutcome>;
}

export type LostDemandClientDeps = OperatorClientDeps;

/** The body code of a device-path 403 whose cashier claim Backend-Core refused (lost-demand 1.1.0-draft). */
const DEVICE_CLAIM_REFUSED_CODE = 'refused';

/** The canonical error envelope's `error.code`, or null. */
function errorCodeOf(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const error = (json as Record<string, unknown>)['error'];
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as Record<string, unknown>)['code'];
  return typeof code === 'string' ? code : null;
}

export function lostDemandKindOf(
  status: number,
  json: unknown,
  path: LostDemandPath = 'envelope',
): OperatorSendKind {
  // RT-1845: only the contract's claim refusal (`refused`) is final for the row's cashier claim (the drain then
  // falls the row back to the envelope path); any other 403 (an edge or proxy) is retried, never refused.
  if (path === 'device' && status === 403) {
    return errorCodeOf(json) === DEVICE_CLAIM_REFUSED_CODE ? 'refused' : 'retry';
  }
  return operatorSendKind(status, errorCodeOf(json) === DAILY_CAP_CODE ? 'refused' : 'retry');
}

/** The contract request body (`PosCaptureLostDemandRequest`); `operator_user_id` on the device path only. */
export function lostDemandBody(
  event: PendingLostDemand,
  path: LostDemandPath = 'envelope',
): Record<string, unknown> {
  const { subject } = event;
  return {
    client_event_id: event.client_event_id,
    reason: event.reason,
    item_kind: subject.item_kind,
    ...(subject.item_kind === 'product' ? { product_id: subject.product_id } : {}),
    ...(subject.item_kind === 'barcode' ? { barcode: subject.barcode } : {}),
    ...(subject.item_kind === 'text' ? { description: subject.description } : {}),
    quantity_requested: event.quantity,
    business_day: event.business_day,
    captured_at: event.captured_at,
    source: 'cashier_manual',
    ...(path === 'device' && event.cashier_user_id !== null
      ? { operator_user_id: event.cashier_user_id }
      : {}),
  };
}

export function createLostDemandClient(deps: LostDemandClientDeps): LostDemandClient {
  const transport = createBackendTransport({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    timeoutMs: deps.timeoutMs ?? LOST_DEMAND_REQUEST_TIMEOUT_MS,
    maxBodyBytes: LOST_DEMAND_MAX_BODY_BYTES,
  });

  return {
    async send(input) {
      const answer = await transport.send({
        method: 'POST',
        path: LOST_DEMAND_PATH,
        bearer: input.token,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': input.event.client_event_id,
        },
        body: JSON.stringify(lostDemandBody(input.event, input.path)),
      });
      if (answer === null) return { kind: 'unreachable' };
      return {
        kind: lostDemandKindOf(answer.status, answer.json, input.path),
        status: answer.status,
      };
    },
  };
}
