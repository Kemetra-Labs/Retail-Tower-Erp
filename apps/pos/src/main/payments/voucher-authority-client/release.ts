/**
 * RTV-141 — `vouchers.release` HTTP client: `POST /api/pos/v1/vouchers/release`.
 *
 * "Make sure this intent token does not use its voucher", for a line whose redeem was never answered.
 * It needs the paired terminal only, no cashier. Only a success settles the line; every other answer
 * leaves it as it is. After a release has been asked for, the token must never be redeemed again.
 *
 * **Redaction (FR-017):** the request carries the intent token. Neither the request nor the raw answer
 * is ever logged.
 */
import type { PosPaymentsVouchers } from '../../../shared/api-types.js';

import { createBackendTransport } from '../../http/transport.js';
import { deviceTokenFor } from './device-credential.js';
import { interpretVoucherAnswer, type VoucherClientOutcome } from './interpret-response.js';
import type { ReverseVoucherDeps } from './reverse.js';

type Schemas = PosPaymentsVouchers.components['schemas'];

export type ReleaseVoucherInput = Schemas['PosReleaseVoucherRequest'];
export type ReleaseVoucherOk = Schemas['PosReleaseVoucherResponse'];
export type ReleaseVoucherOutcome = VoucherClientOutcome<ReleaseVoucherOk>;

const RELEASE_PATH = '/api/pos/v1/vouchers/release';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 64 * 1024;
const UNREACHABLE = { kind: 'authority_unreachable' } as const;

function isReleasedResponse(raw: unknown): raw is ReleaseVoucherOk {
  if (typeof raw !== 'object' || raw === null) return false;
  const { kind } = raw as { kind?: unknown };
  return kind === 'never_used' || kind === 'reversed';
}

export async function releaseVoucher(
  input: ReleaseVoucherInput,
  deps: ReverseVoucherDeps,
): Promise<ReleaseVoucherOutcome> {
  const { baseUrl, fetch, logger, idempotencyKey, getDeviceToken, timeoutMs } = deps;
  const bearer = await deviceTokenFor(getDeviceToken, 'release', logger);
  if (bearer === null) return UNREACHABLE;
  const transport = createBackendTransport({
    baseUrl,
    fetch,
    timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });
  const answer = await transport.send({
    method: 'POST',
    path: RELEASE_PATH,
    bearer,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(input),
  });
  if (answer === null) {
    logger.warn(
      { endpoint: 'release', outcome: 'authority_unreachable' },
      'voucher_authority:transport_failure',
    );
    return UNREACHABLE;
  }
  return interpretVoucherAnswer(answer, 'release', isReleasedResponse, logger);
}
