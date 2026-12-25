/**
 * RT-1110 — how the voucher clients read a V-A response. `validate`, `redeem`,
 * `reverse` and `release` map a response the same way, so the mapping lives here once:
 *
 *   - 2xx: the body is the success shape (checked by the client's own guard), else
 *     `authority_unreachable` (a malformed or unparsable success body);
 *   - a 4xx that is not 401 / 408 / 425 / 429: the closed-set refusal (`error.code`), or
 *     `validation_failure` when the body has no code (redeem: `authority_unreachable`, RTV-102,
 *     because a refusal there says the voucher was not used, and this one may not be V-A's);
 *   - 401 / 408 / 425 / 429 / 5xx / anything else: `authority_unreachable`.
 *
 * Redaction (FR-017): only the validated `error.code` is propagated; the raw body is
 * never stringified into a log argument.
 */
import type { VoucherEndpoint } from './device-credential.js';
import { extractErrorCode } from './error-body.js';
import {
  mapRefusalCode,
  type VoucherAuthorityLogger,
  type VoucherRefusalReason,
} from './refusal-mapping.js';

/** What a voucher client returns: its success shape, a closed-set refusal, or unreachable. */
export type VoucherClientOutcome<T> =
  | T
  | { kind: 'refused'; reason: VoucherRefusalReason }
  | { kind: 'authority_unreachable' };

const UNREACHABLE = { kind: 'authority_unreachable' } as const;

const NOT_A_REFUSAL: ReadonlySet<number> = new Set([401, 408, 425, 429]);

/**
 * A 4xx the closed refusal set can describe: not 401 (auth), 408 (timeout, RTV-102) or 425 (in
 * flight), and, RT-1331,
 * not 429 (`RATE_LIMITED`: the authority is throttling this terminal, which says nothing about
 * the voucher, so it is the retryable `authority_unreachable`, never a "not found").
 */
function isRefusalStatus(status: number): boolean {
  return status >= 400 && status < 500 && !NOT_A_REFUSAL.has(status);
}

function readSuccess<T>(
  json: unknown,
  endpoint: VoucherEndpoint,
  isSuccess: (raw: unknown) => raw is T,
  logger: VoucherAuthorityLogger,
): VoucherClientOutcome<T> {
  // Defensive: confirm the discriminator is present before trusting it.
  if (isSuccess(json)) return json;
  const reason = json === undefined ? 'json_parse_failure' : 'malformed_success_body';
  logger.warn({ endpoint, reason }, 'voucher_authority:malformed_response');
  return UNREACHABLE;
}

function readRefusal(
  { status, json }: VoucherAnswer,
  endpoint: VoucherEndpoint,
  logger: VoucherAuthorityLogger,
): { kind: 'refused'; reason: VoucherRefusalReason } | typeof UNREACHABLE {
  // Extract ONLY the `error.code`: never log the whole body.
  const code = extractErrorCode(json);
  if (!code) {
    logger.warn(
      { endpoint, reason: 'missing_error_code', status },
      'voucher_authority:refused_no_code',
    );
    return endpoint === 'redeem' ? UNREACHABLE : { kind: 'refused', reason: 'validation_failure' };
  }
  return { kind: 'refused', reason: mapRefusalCode(code, endpoint, logger) };
}

/** A status and its parsed body; `json` is undefined when there was no readable JSON. */
export interface VoucherAnswer {
  readonly status: number;
  readonly json: unknown;
}

function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Reads an answer the shared transport already parsed. */
export function interpretVoucherAnswer<T>(
  answer: VoucherAnswer,
  endpoint: VoucherEndpoint,
  isSuccess: (raw: unknown) => raw is T,
  logger: VoucherAuthorityLogger,
): VoucherClientOutcome<T> {
  if (isSuccessStatus(answer.status)) return readSuccess(answer.json, endpoint, isSuccess, logger);
  if (isRefusalStatus(answer.status)) return readRefusal(answer, endpoint, logger);
  // 401 / 408 / 425 / 429 / 5xx / anything else.
  logger.warn(
    { endpoint, status: answer.status, outcome: 'authority_unreachable' },
    'voucher_authority:non_ok_response',
  );
  return UNREACHABLE;
}

async function jsonOf(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

/** The same, for the older clients that hold a raw `Response`. */
export async function interpretVoucherResponse<T>(
  response: Response,
  endpoint: VoucherEndpoint,
  isSuccess: (raw: unknown) => raw is T,
  logger: VoucherAuthorityLogger,
): Promise<VoucherClientOutcome<T>> {
  const { status } = response;
  const readable = isSuccessStatus(status) || isRefusalStatus(status);
  const json = readable ? await jsonOf(response) : undefined;
  return interpretVoucherAnswer({ status, json }, endpoint, isSuccess, logger);
}
