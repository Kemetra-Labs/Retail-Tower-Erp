/**
 * RT-1836 — the Backend-Core `posCaptureLostDemand` client
 * (`POST /api/pos/v1/catalog/lost-demand`, `catalog/lost-demand.yaml`).
 *
 * Built on the RT-880 shared transport. Auth is the `pos_operator` envelope (the route is guarded by
 * `PosOperatorAuthGuard`, as `posCaptureItem`); no envelope → no request. Every send carries the row's
 * `client_event_id` as `Idempotency-Key` (the contract requires them equal), so a resend replays the first
 * answer. The body is the contract's: the event key, reason, item kind, exactly one subject field, the
 * quantity, the business day, the instant and `source: cashier_manual`. The principal supplies tenant,
 * store, terminal and operator.
 *
 * Status table:
 *   200 / 201                 → accepted (201 recorded; 200 already recorded)
 *   401 / 403                 → unauthorized (the envelope is stale; the row waits for a good one)
 *   429 `daily_cap_reached`   → refused for good (the contract: "not a retry signal")
 *   429 any other code        → retry (an edge rate limit must not lose events)
 *   404 / 408 / 425 / 5xx     → retry (404: a Backend-Core or edge without the route)
 *   any other status (400, 409 key conflict, 422 pii_suspected / product_not_available, …)
 *                             → refused for good
 *   no answer (network, timeout, unreadable body) → unreachable
 *
 * The answer body is read only for its error code, with a byte cap. Never throws; never logs or stores the
 * envelope.
 */
import { createBackendTransport, statusOutcome, type FetchLike } from '../http/transport.js';
import type { PendingLostDemand } from './event-store.js';

const LOST_DEMAND_PATH = '/api/pos/v1/catalog/lost-demand';
const LOST_DEMAND_REQUEST_TIMEOUT_MS = 10_000;
/** The answers are small; only an error code is read. */
const LOST_DEMAND_MAX_BODY_BYTES = 64 * 1024;
const DAILY_CAP_CODE = 'daily_cap_reached';

export type LostDemandSendOutcome =
  | {
      readonly kind: 'accepted' | 'refused' | 'retry' | 'unauthorized';
      readonly status: number;
    }
  | { readonly kind: 'unreachable' };

export interface LostDemandSendInput {
  readonly event: PendingLostDemand;
  /** The current operator envelope; empty → no request. */
  readonly envelope: string;
}

export interface LostDemandClient {
  send(input: LostDemandSendInput): Promise<LostDemandSendOutcome>;
}

export interface LostDemandClientDeps {
  readonly baseUrl: string;
  /** The shared `backendFetch` (request id, build identity, status observer). */
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
}

type Kind = 'accepted' | 'refused' | 'retry' | 'unauthorized';

const STATUS_TABLE: Readonly<Partial<Record<number, Kind>>> = {
  200: 'accepted',
  201: 'accepted',
  401: 'unauthorized',
  403: 'unauthorized',
  404: 'retry',
  408: 'retry',
  425: 'retry',
};

/** The canonical error envelope's `error.code`, or null. */
function errorCodeOf(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const error = (json as Record<string, unknown>)['error'];
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as Record<string, unknown>)['code'];
  return typeof code === 'string' ? code : null;
}

export function lostDemandKindOf(status: number, json: unknown): Kind {
  if (status === 429) return errorCodeOf(json) === DAILY_CAP_CODE ? 'refused' : 'retry';
  if (status >= 500) return 'retry';
  return statusOutcome(status, STATUS_TABLE, 'refused');
}

/** The contract request body (`PosCaptureLostDemandRequest`). */
export function lostDemandBody(event: PendingLostDemand): Record<string, unknown> {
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
        bearer: input.envelope,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': input.event.client_event_id,
        },
        body: JSON.stringify(lostDemandBody(input.event)),
      });
      if (answer === null) return { kind: 'unreachable' };
      return { kind: lostDemandKindOf(answer.status, answer.json), status: answer.status };
    },
  };
}
