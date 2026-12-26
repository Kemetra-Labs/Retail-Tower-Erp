/**
 * A device-bearer conditional read (`If-None-Match` in, `ETag` out) over the
 * shared transport (RT-880).
 */
import { statusOutcome, type BackendAnswer, type BackendTransport } from './transport.js';

export function conditionalGet(
  transport: BackendTransport,
  path: string,
  deviceToken: string,
  ifNoneMatch: string | null,
): Promise<BackendAnswer | null> {
  return transport.send({
    method: 'GET',
    path,
    bearer: deviceToken,
    headers: {
      Accept: 'application/json',
      ...(ifNoneMatch === null ? {} : { 'If-None-Match': ifNoneMatch }),
    },
    readHeaders: ['etag'],
  });
}

/**
 * Backend-Core's strong ETag (a quoted SHA-256) is the only value its `If-None-Match` accepts; any
 * other is a 400. An ETag that does not match (an intermediary weakened or rewrote it, or it is
 * empty) is never kept: the next read is unconditional.
 */
const STRONG_ETAG = /^"[0-9a-f]{64}"$/;

export function strongEtag(answer: BackendAnswer): string | null {
  const etag = answer.headers?.['etag'];
  return etag !== undefined && STRONG_ETAG.test(etag) ? etag : null;
}

export type ConditionalFailure =
  | { readonly kind: 'not_modified' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'server_error' }
  | { readonly kind: 'unreachable' };

const STATUS_OUTCOMES: Readonly<Partial<Record<number, ConditionalFailure>>> = {
  401: { kind: 'unauthorized' },
};
const SERVER_ERROR: ConditionalFailure = { kind: 'server_error' };

/** A 200 goes to `ok`; a 304 to an unconditional read is off-contract, never "unchanged". */
export function conditionalOutcome<T>(
  answer: BackendAnswer | null,
  ifNoneMatch: string | null,
  ok: (answer: BackendAnswer) => T,
): T | ConditionalFailure {
  if (answer === null) return { kind: 'unreachable' };
  if (answer.status === 200) return ok(answer);
  if (answer.status === 304) {
    return ifNoneMatch === null ? { kind: 'unreadable' } : { kind: 'not_modified' };
  }
  return statusOutcome(answer.status, STATUS_OUTCOMES, SERVER_ERROR);
}
