/**
 * RT-309 D9 review round (coordinator, Codex finding 4) — `payments.confirm` awaits the voucher
 * redeem; the session lock is checked only at entry. If the session is conflict-locked, ended or
 * replaced while the redeem is in flight, the attempt must NOT settle.
 *
 * RTV-102: it is no longer failed either. The used voucher stays on the open payment with its
 * redemption id, for its cashier or a manager to finish or cancel; a cancel gives it back.
 */
import { describe, expect, it } from 'vitest';

import { createPaymentsConfirmHandler } from '../../../../src/main/payments/handlers/payments-confirm.js';
import type { OperatorSessionForPayments } from '../../../../src/main/payments/require-operator-session.js';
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

type Change = 'conflict_locked' | 'ended' | 'replaced' | 'none';

function setup(change: Change) {
  const session = makeSession({ user_id: '44444444-4444-4444-8444-444444444444' });
  let current: OperatorSessionForPayments | null = session;
  let conflictLocked = false;
  const fsm = makePaymentAttemptFsmDouble();
  const auditEmitter = makeAuditEmitterDouble();
  const asked: string[] = [];
  const voucher = (tender_line_id: string) =>
    makeLineRow({
      tender_line_id,
      tender_type: 'internal_voucher',
      voucher_redemption_intent_token: 'TOKEN-SECRET',
    });
  const handler = createPaymentsConfirmHandler({
    ...makeSettlementDeps(fsm, auditEmitter),
    getCurrentSession: () => current,
    isAuthorityConflictLocked: () => conflictLocked,
    attemptsRepo: makeAttemptsRepoDouble([makeAttemptRow()]),
    linesRepo: makeLinesRepoDouble([voucher('v1'), voucher('v2')]),
    idempotency: makeIdempotencyHelperDouble(),
    voucherRedeemer: {
      redeem: (id) => {
        asked.push(id);
        // The authority change lands while the redeem is in flight.
        if (change === 'conflict_locked') conflictLocked = true;
        if (change === 'ended') current = null;
        if (change === 'replaced') current = { ...session, operator_session_id: 'sess-other' };
        return Promise.resolve({ kind: 'redeemed', redemption_id: `redemption-${id}` });
      },
    },
    clock: () => new Date('2026-05-25T10:00:05.000Z'),
  });
  return { handler, fsm, auditEmitter, asked };
}

const REQ = { payment_attempt_id: 'pa-1', idempotency_key: 'idem-fence-1' };

describe('RT-309 D9 — payments.confirm is fenced by the session across the voucher redeem', () => {
  it.each(['conflict_locked', 'ended', 'replaced'] as const)(
    'session %s during the redeem: never settles, asks for no further voucher, ends nothing',
    async (change) => {
      const h = setup(change);
      expect(await h.handler(REQ)).toEqual({ kind: 'refused', reason: 'no_session' });
      expect(h.asked).toEqual(['v1']);
      expect(h.fsm.confirm).not.toHaveBeenCalled();
      expect(h.fsm.fail).not.toHaveBeenCalled();
      expect(h.auditEmitter.captured).toEqual([]);
    },
  );

  it('control: no authority change, the attempt settles', async () => {
    const h = setup('none');
    expect(await h.handler(REQ)).toEqual({ kind: 'ok', settled_at: '2026-05-25T10:00:05.000Z' });
    expect(h.asked).toEqual(['v1', 'v2']);
  });
});
