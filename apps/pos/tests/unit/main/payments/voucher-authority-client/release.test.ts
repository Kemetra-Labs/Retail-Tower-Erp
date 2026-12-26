/**
 * RTV-141 — the `vouchers.release` client: what it sends, and which answers settle the line. The device
 * token cases it shares with the other clients are in `device-credential.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { releaseVoucher } from '../../../../../src/main/payments/voucher-authority-client/release.js';
import {
  BASE_URL,
  FAKE_IDEMPOTENCY_KEY,
  FAKE_PAYMENT_ATTEMPT_ID,
  FAKE_REDEMPTION_ID,
  bareResponse,
  captureFetch,
  errorBody,
  fakeDeviceToken,
  jsonResponse,
  makeLogger,
} from './_fixtures.js';

const TOKEN = 'OPAQUE-INTENT-TOKEN-MUST-NEVER-LOG';
const INPUT = { payment_attempt_id: FAKE_PAYMENT_ATTEMPT_ID, redemption_intent_token: TOKEN };
const REVERSED = {
  kind: 'reversed',
  redemption_id: FAKE_REDEMPTION_ID,
  reversed_at: '2026-12-24T10:00:00.000Z',
  already_resolved: true,
};
const UNREACHABLE = { kind: 'authority_unreachable' };

async function release(answer: Response | Error) {
  const { fetchImpl, captured } = captureFetch(answer);
  const logger = makeLogger();
  const outcome = await releaseVoucher(INPUT, {
    baseUrl: `${BASE_URL}/`,
    fetch: fetchImpl,
    logger,
    idempotencyKey: FAKE_IDEMPOTENCY_KEY,
    getDeviceToken: fakeDeviceToken,
  });
  const logged = JSON.stringify(
    [logger.info, logger.warn, logger.error].flatMap((sink) => sink.mock.calls),
  );
  expect(logged).not.toContain(TOKEN);
  return { outcome, captured, logged };
}

describe('releaseVoucher', () => {
  it('posts the token and the payment, and no cashier', async () => {
    const { captured } = await release(jsonResponse(REVERSED, 200));
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(`${BASE_URL}/api/pos/v1/vouchers/release`);
    expect(captured[0]?.init.method).toBe('POST');
    expect(captured[0]?.init.headers).toMatchObject({ 'Idempotency-Key': FAKE_IDEMPOTENCY_KEY });
    expect(JSON.parse(captured[0]?.init.body as string)).toEqual(INPUT);
  });

  it.each([[{ kind: 'never_used', already_resolved: false }], [REVERSED]])(
    'returns the settled answer %j',
    async (body) => {
      expect((await release(jsonResponse(body, 200))).outcome).toEqual(body);
    },
  );

  it.each([
    [404, 'intent_token_not_found'],
    [400, 'intent_token_payment_attempt_mismatch'],
    [409, 'redemption_consumed_by_sale'],
  ])('%i %s is a refusal by its own name', async (status, reason) => {
    const { outcome, logged } = await release(jsonResponse(errorBody(reason), status));
    expect(outcome).toEqual({ kind: 'refused', reason });
    expect(logged).not.toContain('unknown_refusal_code');
  });

  it.each<[string, () => Response | Error]>([
    ['a network failure', () => new Error('ECONNREFUSED')],
    ['a timeout', () => new DOMException('aborted', 'AbortError')],
    ['425: the first ask is still running', () => bareResponse(425)],
    ['a server error', () => bareResponse(503)],
    ['a 200 that is not JSON', () => new Response('not-json', { status: 200 })],
    ['a 200 with no body object', () => jsonResponse(null, 200)],
    ['a 200 of another shape', () => jsonResponse({ kind: 'redeemed' }, 200)],
  ])('%s settles nothing', async (_name, answer) => {
    expect((await release(answer())).outcome).toEqual(UNREACHABLE);
  });
});
