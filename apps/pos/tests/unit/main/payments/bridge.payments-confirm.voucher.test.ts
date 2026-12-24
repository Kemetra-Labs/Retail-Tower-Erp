/**
 * 006 T221 — `payments.confirm` with voucher lines, against a double of the redeemer.
 *
 * RTV-102 (docs/design/vnext/33-voucher-payment-safe.md): a voucher never ends the payment. The
 * handler redeems each applied voucher that is not redeemed yet, in order, and settles only when all
 * are; whatever goes wrong, the attempt stays open. The whole path over a real database is in
 * `tests/integration/payments/voucher-payment-safe.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';

import { createPaymentsConfirmHandler } from '../../../../src/main/payments/handlers/payments-confirm.js';
import type { OperatorSessionForPayments } from '../../../../src/main/payments/require-operator-session.js';
import type { PaymentTenderLineRow } from '../../../../src/main/payments/repositories/payment-tender-lines.repository.js';
import type {
  VoucherRedeemAnswer,
  VoucherRedeemer,
} from '../../../../src/main/payments/voucher-redeemer.js';
import {
  makeAttemptRow,
  makeAttemptsRepoDouble,
  makeAuditEmitterDouble,
  makeIdempotencyHelperDouble,
  makeLineRow,
  makeLinesRepoDouble,
  makePaymentAttemptFsmDouble,
  makeSession,
  makeSettlementDeps,
} from './__fixtures__/bridge-handler-deps.js';

const AT = '2026-05-25T10:00:05.000Z';
/** RT-1110: the admitted cashier's `users.id`. */
const OPERATOR_USER_ID = '44444444-4444-4444-8444-444444444444';
const REQ = { payment_attempt_id: 'pa-1', idempotency_key: 'idem-confirm-voucher-1' };
const OK = { kind: 'ok', settled_at: AT };
const REDEEMED = { kind: 'redeemed', redemption_id: 'redemption-ABC' } as const;

function voucher(id: string, over: Partial<PaymentTenderLineRow> = {}): PaymentTenderLineRow {
  return makeLineRow({
    tender_line_id: id,
    tender_type: 'internal_voucher',
    voucher_redemption_intent_token: 'TOKEN-SECRET',
    ...over,
  });
}

function setup(
  lines: PaymentTenderLineRow[],
  answers: VoucherRedeemAnswer[] = [],
  over: { session?: OperatorSessionForPayments; redeemer?: false } = {},
) {
  const fsm = makePaymentAttemptFsmDouble();
  const auditEmitter = makeAuditEmitterDouble();
  const redeem = vi.fn<VoucherRedeemer['redeem']>(() =>
    Promise.resolve(answers.shift() ?? REDEEMED),
  );
  const releaseVouchers = vi.fn();
  const handler = createPaymentsConfirmHandler({
    ...makeSettlementDeps(fsm, auditEmitter),
    getCurrentSession: () => over.session ?? makeSession({ user_id: OPERATOR_USER_ID }),
    attemptsRepo: makeAttemptsRepoDouble([makeAttemptRow()]),
    linesRepo: makeLinesRepoDouble(lines),
    idempotency: makeIdempotencyHelperDouble(),
    clock: () => new Date(AT),
    voucherRedeemer: over.redeemer === false ? undefined : { redeem },
    releaseVouchers,
  });
  return { handler, fsm, auditEmitter, redeem, releaseVouchers };
}

describe('T221 — payments.confirm voucher path', () => {
  it('redeems every voucher as the admitted cashier, then settles', async () => {
    const h = setup([voucher('v1'), voucher('v2')]);
    expect(await h.handler(REQ)).toEqual(OK);
    expect(h.redeem.mock.calls).toEqual([
      ['v1', OPERATOR_USER_ID],
      ['v2', OPERATOR_USER_ID],
    ]);
    expect(h.fsm.confirm).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for cash, for a redeemed voucher or for one no longer applied', async () => {
    const lines = [
      makeLineRow({ tender_line_id: 'cash' }),
      voucher('v1', { voucher_authority_redemption_id: 'redemption-1' }),
      voucher('v2', { state: 'reversed' }),
    ];
    // RTV-102: so a manager may complete a fully redeemed payment even with no redeemer wired.
    const h = setup(lines, [], { redeemer: false });
    expect(await h.handler(REQ)).toEqual(OK);
    expect(h.redeem).not.toHaveBeenCalled();
  });

  it('refuses dependency_unavailable while vouchers are off (no redeemer)', async () => {
    const h = setup([voucher('v1')], [], { redeemer: false });
    expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason: 'dependency_unavailable' });
    expect(h.fsm.confirm).not.toHaveBeenCalled();
  });

  it('RT-1110: a session with no cashier admission is refused role_denied', async () => {
    const h = setup([voucher('v1')], [{ kind: 'no_cashier' }], {
      session: makeSession({ role: 'manager' }),
    });
    expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason: 'role_denied' });
    expect(h.redeem).toHaveBeenCalledWith('v1', null);
  });

  it.each([
    'voucher_not_found',
    'voucher_expired',
    'voucher_cancelled',
    'voucher_already_redeemed',
    'voucher_tenant_mismatch',
    'voucher_branch_mismatch',
  ] as const)('RT-1331: a voucher refused with %s is named to the cashier', async (reason) => {
    const h = setup([voucher('v1')], [{ kind: 'never_used', reason }]);
    expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason });
  });

  it.each<VoucherRedeemAnswer>([
    { kind: 'never_used', reason: 'intent_token_expired' },
    { kind: 'never_used', reason: 'validation_failure' },
    { kind: 'unknown' },
  ])('RT-1331: %o is dependency_unavailable', async (answer) => {
    const h = setup([voucher('v1')], [answer]);
    expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason: 'dependency_unavailable' });
  });

  it('RTV-102: stops at the first voucher not redeemed, and the attempt stays open', async () => {
    const h = setup([voucher('v1'), voucher('v2'), voucher('v3')], [REDEEMED, { kind: 'unknown' }]);
    await h.handler(REQ);
    expect(h.redeem).toHaveBeenCalledTimes(2);
    expect(h.fsm.confirm).not.toHaveBeenCalled();
    expect(h.fsm.fail).not.toHaveBeenCalled();
    expect(h.auditEmitter.captured).toEqual([]);
    expect(h.releaseVouchers).toHaveBeenCalledTimes(1);
  });

  it('the redemption intent token never appears in the answer or the audit', async () => {
    const h = setup([voucher('v1')]);
    const answer = await h.handler(REQ);
    expect(h.auditEmitter.captured).toHaveLength(1);
    expect(JSON.stringify([answer, h.auditEmitter.captured])).not.toContain('TOKEN-SECRET');
  });
});
