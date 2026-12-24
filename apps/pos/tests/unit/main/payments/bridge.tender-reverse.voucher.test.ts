/**
 * 006 T222 — `tender.reverse` on a voucher line.
 *
 * RTV-102 (docs/design/vnext/33-voucher-payment-safe.md §3.4): the line leaves `applied` first, so
 * the payment cannot settle on a voucher that is being given back. The handler answers
 * `reversal_pending` and starts the resolver, which is the only one to ask the authority.
 */
import { describe, expect, it, vi } from 'vitest';

import { createTenderReverseHandler } from '../../../../src/main/payments/handlers/tender-reverse.js';
import type { PaymentTenderLineRow } from '../../../../src/main/payments/repositories/payment-tender-lines.repository.js';
import {
  makeAttemptRow,
  makeAttemptsRepoDouble,
  makeAuditEmitterDouble,
  makeIdempotencyHelperDouble,
  makeLineRow,
  makeLinesRepoDouble,
  makeSession,
  makeTenderLineFsmDouble,
  type IdempotencyDoubleOutcome,
} from './__fixtures__/bridge-handler-deps.js';

const AT = '2026-05-25T10:00:10.000Z';
const REQ = { tender_line_id: 'tl-voucher-1', idempotency_key: 'idem-reverse-voucher-1' };
const PENDING = { kind: 'ok', reversed_at: AT, state: 'reversal_pending' };

function setup(line: Partial<PaymentTenderLineRow> = {}, idempotency?: IdempotencyDoubleOutcome) {
  const fsm = makeTenderLineFsmDouble();
  fsm.reverse.mockImplementation((input) => ({
    kind: 'ok',
    reversed_at: input.reversed_at,
    state: 'reversal_pending',
    tender_type: 'internal_voucher',
    manual_void_required: false,
  }));
  const auditEmitter = makeAuditEmitterDouble();
  const releaseVouchers = vi.fn();
  const handler = createTenderReverseHandler({
    getCurrentSession: () => makeSession(),
    attemptsRepo: makeAttemptsRepoDouble([makeAttemptRow()]),
    linesRepo: makeLinesRepoDouble([
      makeLineRow({
        tender_line_id: 'tl-voucher-1',
        tender_type: 'internal_voucher',
        voucher_authority_redemption_id: 'redemption-ABC',
        ...line,
      }),
    ]),
    tenderLineFsm: fsm,
    idempotency: makeIdempotencyHelperDouble(idempotency),
    auditEmitter,
    releaseVouchers,
    clock: () => new Date(AT),
  });
  return { handler, fsm, auditEmitter, releaseVouchers };
}

describe('T222 — tender.reverse voucher path', () => {
  it.each<[string, Partial<PaymentTenderLineRow>]>([
    ['a redeemed voucher', {}],
    [
      'a voucher whose redeem was not answered',
      { voucher_authority_redemption_id: null, voucher_redeem_operator_user_id: 'user-1' },
    ],
  ])('%s goes to reversal_pending, is audited, and starts the resolver', async (_name, line) => {
    const h = setup(line);
    expect(await h.handler(REQ)).toEqual(PENDING);
    expect(h.fsm.reverse).toHaveBeenCalledWith(
      expect.objectContaining({ tender_line_id: 'tl-voucher-1', reversed_at: AT }),
    );
    expect(h.auditEmitter.captured).toHaveLength(1);
    expect(h.auditEmitter.captured[0]).toMatchObject({
      action_category: 'tender.reversal_pending',
      payload: { tender_line_id: 'tl-voucher-1', reversal_pending_since: AT },
    });
    expect(h.releaseVouchers).toHaveBeenCalledTimes(1);
  });

  it('refuses line_not_applied for a voucher never asked for, and changes nothing', async () => {
    const h = setup({ voucher_authority_redemption_id: null });
    expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason: 'line_not_applied' });
    expect(h.fsm.reverse).not.toHaveBeenCalled();
    expect(h.releaseVouchers).not.toHaveBeenCalled();
  });

  it('forwards a refusal of the state machine without audit', async () => {
    const h = setup();
    h.fsm.reverse.mockReturnValueOnce({ kind: 'refused', reason: 'card_charge_unresolved' });
    expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason: 'card_charge_unresolved' });
    expect(h.auditEmitter.captured).toEqual([]);
    expect(h.releaseVouchers).not.toHaveBeenCalled();
  });

  it.each(['reversal_pending', 'reversed'] as const)(
    'replays the first answer while the line is %s',
    async (state) => {
      const h = setup({ state }, { kind: 'replay', created_at: AT });
      expect(await h.handler(REQ)).toEqual(PENDING);
      expect(h.fsm.reverse).not.toHaveBeenCalled();
    },
  );
});
