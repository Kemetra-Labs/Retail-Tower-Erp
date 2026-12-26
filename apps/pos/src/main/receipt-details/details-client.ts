/**
 * RTV-166 — the Backend-Core store receipt details client
 * (`store-receipt-details.openapi.yaml`, `posGetStoreReceiptDetails`):
 *
 *   read  GET /api/pos/v1/store/receipt-details   (device bearer, If-None-Match)
 *
 * Built on the shared transport (RT-880). Never throws. A server without the
 * route answers 404, which is a `server_error`: the till keeps what it has.
 */
import { conditionalGet, conditionalOutcome, strongEtag } from '../http/conditional-get.js';
import { createBackendTransport, type BackendAnswer, type FetchLike } from '../http/transport.js';
import { readDetailsBody, type ReceiptDetails } from './details-wire.js';

export const RECEIPT_DETAILS_PATH = '/api/pos/v1/store/receipt-details';
const REQUEST_TIMEOUT_MS = 10_000;
/** The answer is three short strings. */
const MAX_BODY_BYTES = 16 * 1024;

type DetailsReadOutcome =
  | { readonly kind: 'ok'; readonly details: ReceiptDetails | null; readonly etag: string | null }
  | { readonly kind: 'not_modified' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'server_error' }
  | { readonly kind: 'unreachable' };

export interface DetailsClient {
  read(deviceToken: string, ifNoneMatch: string | null): Promise<DetailsReadOutcome>;
}

export interface DetailsClientDeps {
  readonly baseUrl: string;
  readonly fetch: FetchLike;
}

function okOutcome(answer: BackendAnswer): DetailsReadOutcome {
  const body = readDetailsBody(answer.json);
  if (body === null) return { kind: 'unreadable' };
  return {
    kind: 'ok',
    details: body.details,
    etag: strongEtag(answer),
  };
}

export function createDetailsClient(deps: DetailsClientDeps): DetailsClient {
  const transport = createBackendTransport({
    baseUrl: deps.baseUrl,
    fetch: deps.fetch,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });

  return {
    async read(deviceToken, ifNoneMatch) {
      const answer = await conditionalGet(
        transport,
        RECEIPT_DETAILS_PATH,
        deviceToken,
        ifNoneMatch,
      );
      return conditionalOutcome(answer, ifNoneMatch, okOutcome);
    },
  };
}
