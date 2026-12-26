/**
 * RTV-102 (docs/design/vnext/33-voucher-payment-safe.md) — a voucher is never used up with no sale,
 * and money paid beside a voucher that fails is never forgotten.
 *
 * Real handlers, state machines, redeemer and resolver over a migrated SQLite database. Only the
 * server is a double; it keeps the rules the till relies on: the answer to a redeem is stored per key
 * and body, a used token is `intent_token_not_found`, a reverse frees the voucher, and a release
 * (RTV-141) frees it by its token and closes the token.
 */
import { describe, expect, it } from 'vitest';

import {
  createPaymentAuditEmitter,
  type PaymentAuditEvent,
} from '../../../src/main/payments/audit-emitter.js';
import { createDeferredReversalResolver } from '../../../src/main/payments/deferred-reversal-resolver.js';
import { createPaymentsCancelHandler } from '../../../src/main/payments/handlers/payments-cancel.js';
import { createPaymentsConfirmHandler } from '../../../src/main/payments/handlers/payments-confirm.js';
import { createTenderReverseHandler } from '../../../src/main/payments/handlers/tender-reverse.js';
import type { OperatorSessionForPayments } from '../../../src/main/payments/require-operator-session.js';
import type {
  RedeemVoucherInput,
  RedeemVoucherOutcome,
} from '../../../src/main/payments/voucher-authority-client/redeem.js';
import type {
  ReleaseVoucherInput,
  ReleaseVoucherOutcome,
} from '../../../src/main/payments/voucher-authority-client/release.js';
import type { ReverseVoucherOutcome } from '../../../src/main/payments/voucher-authority-client/reverse.js';
import { createVoucherRedeemer } from '../../../src/main/payments/voucher-redeemer.js';
import {
  bindRealPaymentsCore,
  freshMigratedDbPerTest,
} from '../../unit/main/payments/__fixtures__/real-payments-core.js';
import { realSettlementDeps } from '../../unit/main/payments/__fixtures__/real-settlement-deps.js';

const PA = 'pa-1';
const AT = '2026-12-24T10:00:00.000Z';
const CASHIER_USER = '44444444-4444-4444-8444-444444444444';
const SESSION: OperatorSessionForPayments = {
  role: 'cashier',
  operator_id: 'op-1',
  operator_session_id: 'sess-1',
  tenant_id: 'tenant-1',
  branch_id: 'branch-1',
  terminal_id: 'terminal-1',
  display_name: 'Cashier',
  user_id: CASHIER_USER,
};

const UNREACHABLE = { kind: 'authority_unreachable' } as const;

/** What happens to one redeem request on its way. */
type Trip = 'answered' | 'answer_lost' | 'never_arrives' | 'throws';

function makeServer() {
  const used = new Map<string, string>(); // token -> redemption id
  const stored = new Map<string, { body: string; outcome: RedeemVoucherOutcome }>();
  const refuseWith = new Map<
    string,
    Extract<RedeemVoucherOutcome, { kind: 'refused' }>['reason']
  >();
  const closed = new Set<string>(); // tokens a release answered for
  const trips: Trip[] = [];
  const server = {
    /** Every redeem, reverse and release that left the till, in order. */
    calls: [] as string[],
    bodies: [] as RedeemVoucherInput[],
    releaseBodies: [] as ReleaseVoucherInput[],
    releaseKeys: [] as string[],
    /** A sale pays with this token's voucher. */
    soldWith: new Set<string>(),
    releaseTrip: 'answered' as Trip,
    /** Runs while the redeem is on its way back: the cashier acts before the answer comes. */
    beforeAnswer: undefined as ((token: string) => unknown) | undefined,
    /** Runs before the redeem reaches the server: the cashier acts, and a release may win. */
    beforeDecide: undefined as (() => unknown) | undefined,
    cashierSignedIn: true,
    reverseReachable: true,
    refuseWith,
    /** The next redeems' fate, in order; after them every request is answered. */
    trip: (...next: Trip[]) => void trips.push(...next),
    isUsed: (token: string) => used.has(token),
    async redeem(
      input: RedeemVoucherInput,
      { idempotencyKey }: { idempotencyKey: string },
    ): Promise<RedeemVoucherOutcome> {
      const token = input.redemption_intent_token;
      server.calls.push(`redeem ${idempotencyKey}`);
      server.bodies.push(input);
      const trip = trips.shift() ?? 'answered';
      if (trip === 'throws') throw new Error('INJECTED: transport');
      if (trip === 'never_arrives') return UNREACHABLE;
      await server.beforeDecide?.();
      const outcome = decide(token, idempotencyKey, JSON.stringify(input));
      await Promise.resolve();
      await server.beforeAnswer?.(token);
      return trip === 'answer_lost' ? UNREACHABLE : outcome;
    },
    reverse(redemption_id: string): Promise<ReverseVoucherOutcome> {
      server.calls.push(`reverse ${redemption_id}`);
      if (!server.reverseReachable) return Promise.resolve(UNREACHABLE);
      for (const [token, id] of used) if (id === redemption_id) used.delete(token);
      return Promise.resolve({
        kind: 'reversed',
        already_reversed: false,
        redemption_id,
        reversed_at: AT,
      });
    },
    release(
      input: ReleaseVoucherInput,
      { idempotencyKey }: { idempotencyKey: string },
    ): Promise<ReleaseVoucherOutcome> {
      const token = input.redemption_intent_token;
      server.calls.push(`release ${token}`);
      server.releaseBodies.push(input);
      server.releaseKeys.push(idempotencyKey);
      if (server.releaseTrip === 'throws') return Promise.reject(new Error('INJECTED: transport'));
      if (server.releaseTrip === 'never_arrives') return Promise.resolve(UNREACHABLE);
      if (server.soldWith.has(token)) {
        return Promise.resolve({ kind: 'refused', reason: 'redemption_consumed_by_sale' });
      }
      const outcome = free(token);
      return Promise.resolve(server.releaseTrip === 'answer_lost' ? UNREACHABLE : outcome);
    },
  };
  const freed = new Map<string, string>(); // token -> the redemption a release reversed
  function free(token: string): ReleaseVoucherOutcome {
    const already_resolved = closed.has(token);
    closed.add(token);
    const redemption_id = used.get(token) ?? freed.get(token);
    if (redemption_id === undefined) return { kind: 'never_used', already_resolved };
    used.delete(token);
    freed.set(token, redemption_id);
    return { kind: 'reversed', redemption_id, reversed_at: AT, already_resolved };
  }
  function decide(token: string, key: string, body: string): RedeemVoucherOutcome {
    const replay = stored.get(key);
    if (replay !== undefined) {
      if (replay.body !== body) return { kind: 'refused', reason: 'idempotency_key_conflict' };
      return replay.outcome;
    }
    if (!server.cashierSignedIn) return { kind: 'refused', reason: 'validation_failure' };
    if (used.has(token) || closed.has(token))
      return { kind: 'refused', reason: 'intent_token_not_found' };
    const refusal = refuseWith.get(token);
    if (refusal !== undefined) return { kind: 'refused', reason: refusal };
    used.set(token, `redemption-${token}`);
    const outcome: RedeemVoucherOutcome = {
      kind: 'redeemed',
      idempotent_replayed: false,
      redeemed_at: AT,
      redemption_id: `redemption-${token}`,
    };
    stored.set(key, { body, outcome });
    return outcome;
  }
  return server;
}

type Server = ReturnType<typeof makeServer>;
const db = freshMigratedDbPerTest();

/** The till over this test's database. Calling it twice is a restart. */
function boot(server: Server) {
  const core = bindRealPaymentsCore(db());
  const { attempts: attemptsRepo, lines: linesRepo, outbox: outboxRepo } = core;
  const { tenderLineFsm, paymentAttemptFsm, idempotency } = core;
  const audits: PaymentAuditEvent[] = [];
  const till = {
    session: SESSION as OperatorSessionForPayments | null,
    conflictLocked: false,
    settleThrows: false,
  };
  const auditEmitter = createPaymentAuditEmitter({
    sink: {
      write: (e) => {
        if (till.settleThrows && e.action_category === 'payment.settled') {
          throw new Error('INJECTED: audit insert');
        }
        audits.push(e);
      },
    },
  });
  const clock = (): Date => new Date(AT);
  const voucherRedeemer = createVoucherRedeemer({
    attemptsRepo,
    linesRepo,
    tenderLineFsm,
    auditEmitter,
    redeemVoucher: (input, options) => server.redeem(input, options),
    clock,
  });
  const resolver = createDeferredReversalResolver({
    linesRepo,
    attemptsRepo,
    tenderLineFsm,
    auditEmitter,
    reverseVoucher: ({ redemption_id }) => server.reverse(redemption_id),
    releaseVoucher: (input, options) => server.release(input, options),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    clock,
  });
  let releases = 0;
  const common = {
    getCurrentSession: () => till.session,
    attemptsRepo,
    linesRepo,
    idempotency,
    auditEmitter,
    clock,
    releaseVouchers: () => {
      releases += 1;
      resolver.kick();
    },
  };
  const confirmHandler = createPaymentsConfirmHandler({
    ...common,
    ...realSettlementDeps({
      db: core.handle,
      paymentAttemptFsm,
      attempts: attemptsRepo,
      lines: linesRepo,
      auditEmitter,
    }),
    isAuthorityConflictLocked: () => till.conflictLocked,
    voucherRedeemer,
  });
  const cancelHandler = createPaymentsCancelHandler({ ...common, outboxRepo, paymentAttemptFsm });
  const reverseHandler = createTenderReverseHandler({ ...common, tenderLineFsm });
  return {
    ...core,
    till,
    audits,
    resolver,
    releases: () => releases,
    confirm: (key = 'confirm-1') =>
      confirmHandler({ payment_attempt_id: PA, idempotency_key: key }),
    cancel: (key = 'cancel-1') => cancelHandler({ payment_attempt_id: PA, idempotency_key: key }),
    reverse: (tender_line_id: string, key = 'reverse-1') =>
      reverseHandler({ tender_line_id, idempotency_key: key }),
    line: (id: string) => linesRepo.findByLineId(id),
    attempt: () => attemptsRepo.findById(PA),
    categories: () => audits.map((a) => a.action_category),
    /** Lets every kicked resolver run finish. */
    settleDown: async () => {
      for (let i = 0; i < 50; i += 1) await Promise.resolve();
    },
  };
}

type Till = ReturnType<typeof boot>;

function start(till: Till, subtotal: number): void {
  expect(
    till.paymentAttemptFsm.start({
      payment_attempt_id: PA,
      tenant_id: SESSION.tenant_id,
      branch_id: SESSION.branch_id,
      terminal_id: SESSION.terminal_id,
      acting_operator_id: SESSION.operator_id,
      operator_session_id: SESSION.operator_session_id,
      envelope_handoff_action_id: 'handoff-1',
      envelope_cart_id: 'cart-1',
      envelope_subtotal_minor: subtotal,
      started_at: AT,
      action_id: 'start-1',
    }).kind,
  ).toBe('ok');
}

function apply(till: Till, id: string, type: 'cash' | 'internal_voucher', amount: number): void {
  expect(
    till.tenderLineFsm.apply({
      tender_line_id: id,
      payment_attempt_id: PA,
      tender_type: type,
      amount_applied_minor: amount,
      ...(type === 'internal_voucher'
        ? {
            voucher_outcome: {
              kind: 'validated' as const,
              redemption_intent_token: `token-${id}`,
              applied_amount_minor: amount,
            },
          }
        : {}),
      attribution_operator_id: SESSION.operator_id,
      applied_at: AT,
      action_id: `apply-${id}`,
    }).kind,
  ).toBe('ok');
}

/** A 100.00 sale: 60.00 cash and a 40.00 voucher. */
function cashAndVoucher(till: Till): void {
  start(till, 10_000);
  apply(till, 'cash', 'cash', 6_000);
  apply(till, 'v1', 'internal_voucher', 4_000);
}

function twoVouchers(till: Till): void {
  start(till, 10_000);
  apply(till, 'v1', 'internal_voucher', 6_000);
  apply(till, 'v2', 'internal_voucher', 4_000);
}

const DEPENDENCY = { kind: 'refused', reason: 'dependency_unavailable' };

describe('RTV-102 — fault 1: the payment is cancelled while the voucher is being used', () => {
  it('gives the voucher back, and the settle is refused', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.beforeAnswer = () => till.cancel();
    expect(await till.confirm()).toEqual({ kind: 'refused', reason: 'attempt_terminal' });
    await till.settleDown();
    expect(server.isUsed('token-v1')).toBe(false);
    expect(till.attempt()?.state).toBe('cancelled');
    expect(till.line('v1')?.state).toBe('reversed');
    expect(till.categories()).toEqual([
      'tender.reversed', // the cash
      'tender.reversal_pending',
      'payment.cancelled',
      'tender.reversed', // the voucher, given back
    ]);
    // The cancel came before the answer, so only the token was known.
    expect(server.calls).toEqual(['redeem v1:redeem', 'release token-v1']);
  });

  it('gives it back after a restart too', async () => {
    const server = makeServer();
    const before = boot(server);
    cashAndVoucher(before);
    server.reverseReachable = false;
    server.releaseTrip = 'never_arrives';
    server.beforeAnswer = () => before.cancel();
    await before.confirm();
    await before.settleDown();
    expect(server.isUsed('token-v1')).toBe(true);
    server.reverseReachable = true;
    await boot(server).resolver.runOnce();
    expect(server.isUsed('token-v1')).toBe(false);
  });

  it('never uses the second voucher when the cancel lands during the first', async () => {
    const server = makeServer();
    const till = boot(server);
    twoVouchers(till);
    server.beforeAnswer = () => till.cancel();
    expect(await till.confirm()).toEqual({ kind: 'refused', reason: 'attempt_terminal' });
    await till.settleDown();
    expect(server.calls.filter((c) => c.startsWith('redeem'))).toEqual(['redeem v1:redeem']);
    expect([till.line('v1')?.state, till.line('v2')?.state]).toEqual(['reversed', 'reversed']);
    expect(server.isUsed('token-v1')).toBe(false);
  });

  it('a cancel before the voucher is asked for needs no server', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    expect(await till.cancel()).toMatchObject({
      reversed_tender_line_ids: ['v1', 'cash'],
      reversal_pending_tender_line_ids: [],
    });
    await till.settleDown();
    expect(server.calls).toEqual([]);
    expect(till.releases()).toBe(0);
  });
});

describe('RTV-102 — fault 2: the answer is lost', () => {
  it.each(['answer_lost', 'throws'] as const)('%s: the payment stays open', async (trip) => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip(trip);
    expect(await till.confirm()).toEqual(DEPENDENCY);
    expect(till.attempt()?.state).toBe('started');
    expect(till.line('v1')).toMatchObject({
      state: 'applied',
      voucher_redeem_operator_user_id: CASHIER_USER,
    });
  });

  it('confirming again settles, with the same key and body', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('answer_lost');
    await till.confirm();
    expect(await till.confirm('confirm-2')).toMatchObject({ kind: 'ok' });
    expect(server.calls).toEqual(['redeem v1:redeem', 'redeem v1:redeem']);
    expect(server.bodies[1]).toEqual(server.bodies[0]);
    expect(till.line('v1')?.voucher_authority_redemption_id).toBe('redemption-token-v1');
  });

  it.each([false, true])(
    'cancelling gives the voucher back (restart: %s), even with the cashier gone',
    async (restart) => {
      const server = makeServer();
      const till = boot(server);
      cashAndVoucher(till);
      server.trip('answer_lost');
      await till.confirm();
      server.cashierSignedIn = false;
      if (restart) server.releaseTrip = 'never_arrives';
      expect(await till.cancel()).toMatchObject({
        reversed_tender_line_ids: ['cash'],
        reversal_pending_tender_line_ids: ['v1'],
      });
      await till.settleDown();
      if (restart) {
        expect(server.isUsed('token-v1')).toBe(true);
        server.releaseTrip = 'answered';
        await boot(server).resolver.runOnce();
      }
      expect(server.isUsed('token-v1')).toBe(false);
      expect(till.line('v1')?.state).toBe('reversed');
    },
  );

  it('RTV-141: a request that never arrived closes as never used, with the cashier gone', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('never_arrives');
    await till.confirm();
    server.cashierSignedIn = false;
    await till.cancel();
    await till.settleDown();
    expect(till.line('v1')).toMatchObject({ state: 'reversed', reversal_pending_since: null });
    expect(server.calls).toEqual(['redeem v1:redeem', 'release token-v1']);
    // The late request, or a till that asks again, finds the token closed.
    server.cashierSignedIn = true;
    expect(
      await server.redeem(
        {
          payment_attempt_id: PA,
          redemption_intent_token: 'token-v1',
          operatorUserId: CASHIER_USER,
        },
        { idempotencyKey: 'late' },
      ),
    ).toEqual({ kind: 'refused', reason: 'intent_token_not_found' });
  });

  // The server looks at the token before the voucher, so on a repeated ask these prove it unused.
  it.each([
    'intent_token_expired',
    'voucher_already_redeemed',
    'voucher_cancelled',
    'voucher_expired',
    'voucher_branch_mismatch',
  ] as const)('a repeated ask refused as %s closes the voucher as not used', async (reason) => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('never_arrives');
    await till.confirm();
    server.refuseWith.set('token-v1', reason);
    await till.confirm('confirm-2');
    expect(till.line('v1')?.state).toBe('reversed');
    expect(till.attempt()?.state).toBe('started');
  });

  it('asks again as the cashier of the first ask, whoever confirms now', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('answer_lost');
    await till.confirm();
    till.till.session = { ...SESSION, user_id: '55555555-5555-4555-8555-555555555555' };
    expect(await till.confirm('confirm-2')).toMatchObject({ kind: 'ok' });
    expect(server.bodies[1]).toEqual(server.bodies[0]);
  });

  it('a repeated ask refused as already used stays unknown, never "not used"', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('answer_lost');
    await till.confirm();
    // The stored answer is gone: the same token now reads as consumed.
    const forgetful = makeServer();
    forgetful.refuseWith.set('token-v1', 'intent_token_not_found');
    const later = boot(forgetful);
    expect(await later.confirm('confirm-2')).toEqual(DEPENDENCY);
    expect(later.line('v1')?.state).toBe('applied');
  });
});

describe('RTV-141 — the till never learned whether the voucher was used', () => {
  /** A cancelled payment whose voucher line is pending with no redemption id. */
  async function pendingWithoutId(server: Server): Promise<Till> {
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('answer_lost');
    await till.confirm();
    server.releaseTrip = 'never_arrives';
    await till.cancel();
    await till.settleDown();
    expect(till.line('v1')).toMatchObject({
      state: 'reversal_pending',
      voucher_authority_redemption_id: null,
    });
    return till;
  }

  it('after a restart with nobody signed in, the voucher is given back and the line closes', async () => {
    const server = makeServer();
    await pendingWithoutId(server);
    server.releaseTrip = 'answered';
    server.cashierSignedIn = false;
    const restarted = boot(server);
    restarted.till.session = null;
    await restarted.resolver.runOnce();
    expect(server.isUsed('token-v1')).toBe(false);
    expect(restarted.line('v1')).toMatchObject({ state: 'reversed', reversal_pending_since: null });
    expect(restarted.audits).toMatchObject([
      {
        action_category: 'tender.reversed',
        payload: { tender_line_id: 'v1', reversal_pending_since: AT },
      },
    ]);
    // The line's own token and payment, and no cashier.
    expect(server.releaseBodies.at(-1)).toEqual({
      payment_attempt_id: PA,
      redemption_intent_token: 'token-v1',
    });
  });

  it.each(['answer_lost', 'throws'] as const)(
    'a release whose answer does not come (%s) is asked again under a new key, and never as a redeem',
    async (trip) => {
      const server = makeServer();
      const till = await pendingWithoutId(server);
      server.releaseTrip = trip;
      await till.resolver.runOnce();
      expect(till.line('v1')?.state).toBe('reversal_pending');
      server.releaseTrip = 'answered';
      await till.resolver.runOnce();
      expect(till.line('v1')?.state).toBe('reversed');
      expect(server.calls.filter((c) => c.startsWith('redeem'))).toHaveLength(1);
      expect(new Set(server.releaseKeys).size).toBe(server.releaseKeys.length);
      // `Idempotency-Key` of the contract: 16 to 128 visible ASCII characters.
      for (const key of server.releaseKeys) expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
      expect(till.categories().filter((c) => c === 'tender.reversed')).toHaveLength(2); // cash, v1
    },
  );

  // The release answers first, or its answer is lost and the redeem's refusal closes the line.
  it.each([
    ['cancel', 'answered', { kind: 'refused', reason: 'attempt_terminal' }],
    ['cancel', 'answer_lost', { kind: 'refused', reason: 'attempt_terminal' }],
    ['tender.reverse', 'answered', undefined],
    ['tender.reverse', 'answer_lost', undefined],
  ] as const)(
    'a %s whose release (%s) reaches the server before the redeem leaves the voucher unused',
    async (act, releaseTrip, confirmAnswer) => {
      const server = makeServer();
      const till = boot(server);
      cashAndVoucher(till);
      server.releaseTrip = releaseTrip;
      server.beforeDecide = async () => {
        await (act === 'cancel' ? till.cancel() : till.reverse('v1'));
        await till.settleDown();
      };
      const confirmed = await till.confirm();
      await till.settleDown();
      expect(confirmed.kind).toBe('refused');
      if (confirmAnswer !== undefined) expect(confirmed).toEqual(confirmAnswer);
      expect(server.calls.slice(0, 2)).toEqual(['redeem v1:redeem', 'release token-v1']);
      expect(server.isUsed('token-v1')).toBe(false);
      expect(till.line('v1')?.state).toBe('reversed');
      const givenBack = till.audits.filter(
        (a) =>
          a.action_category === 'tender.reversed' &&
          (a.payload as { tender_line_id?: string }).tender_line_id === 'v1',
      );
      expect(givenBack).toHaveLength(1);
      expect(till.attempt()?.state).toBe(act === 'cancel' ? 'cancelled' : 'started');
    },
  );

  it('a voucher that a sale pays with is refused, and the line stays pending', async () => {
    const server = makeServer();
    const till = await pendingWithoutId(server);
    server.releaseTrip = 'answered';
    server.soldWith.add('token-v1');
    await till.resolver.runOnce();
    expect(till.line('v1')?.state).toBe('reversal_pending');
    expect(server.isUsed('token-v1')).toBe(true);
  });

  it('a settled payment never causes a release or a reverse', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    expect(await till.confirm()).toMatchObject({ kind: 'ok' });
    await boot(server).resolver.runOnce();
    expect(server.calls).toEqual(['redeem v1:redeem']);
    expect(server.isUsed('token-v1')).toBe(true);
  });

  it('gives back only the voucher that was taken off, not the other one of the payment', async () => {
    const server = makeServer();
    const till = boot(server);
    twoVouchers(till);
    server.trip('answered', 'answer_lost');
    expect(await till.confirm()).toEqual(DEPENDENCY);
    await till.reverse('v2');
    await till.settleDown();
    expect([server.isUsed('token-v1'), server.isUsed('token-v2')]).toEqual([true, false]);
    expect([till.line('v1')?.state, till.line('v2')?.state]).toEqual(['applied', 'reversed']);
    expect(till.attempt()?.state).toBe('started');
  });
});

describe('RTV-102 — fault 3: the voucher fails beside money already taken', () => {
  it('keeps the cash on the open payment, and other money finishes it', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.refuseWith.set('token-v1', 'voucher_expired');
    expect(await till.confirm()).toEqual({ kind: 'refused', reason: 'voucher_expired' });
    expect(till.attempt()?.state).toBe('started');
    expect(till.line('cash')?.state).toBe('applied');
    expect(till.line('v1')?.state).toBe('reversed');
    expect(till.audits.map((a) => [a.action_category, a.payload])).toMatchObject([
      ['tender.reversed', { tender_line_id: 'v1', tender_type: 'internal_voucher' }],
    ]);
    expect(till.lines.settlementSumMinor(PA)).toBe(6_000);
    expect(await till.confirm('confirm-2')).toEqual({
      kind: 'refused',
      reason: 'tender_underpaid',
    });
    apply(till, 'cash-2', 'cash', 4_000);
    expect(await till.confirm('confirm-3')).toMatchObject({ kind: 'ok' });
  });

  it('two vouchers, the second refused: the first is not used again and is given back on cancel', async () => {
    const server = makeServer();
    const till = boot(server);
    twoVouchers(till);
    server.refuseWith.set('token-v2', 'voucher_cancelled');
    expect(await till.confirm()).toEqual({ kind: 'refused', reason: 'voucher_cancelled' });
    expect(till.line('v1')?.state).toBe('applied');
    await till.confirm('confirm-2');
    expect(server.calls).toEqual(['redeem v1:redeem', 'redeem v2:redeem']);
    await till.cancel();
    await till.settleDown();
    expect(server.isUsed('token-v1')).toBe(false);
  });
});

describe('RTV-102 — a voucher of a sale that settled is never given back', () => {
  it('stays used after a cancel attempt and a resolver run', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    expect(await till.confirm()).toMatchObject({ kind: 'ok' });
    expect(await till.cancel()).toEqual({ kind: 'refused', reason: 'attempt_terminal' });
    await till.resolver.runOnce();
    expect(server.isUsed('token-v1')).toBe(true);
    expect(server.calls).toEqual(['redeem v1:redeem']);
  });

  it('is not taken off, nor is its cash, by a late tender.reverse', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    await till.confirm();
    const refused = { kind: 'refused', reason: 'attempt_terminal' };
    expect(await till.reverse('v1', 'late-1')).toEqual(refused);
    expect(await till.reverse('cash', 'late-2')).toEqual(refused);
    await till.settleDown();
    expect(till.line('v1')?.state).toBe('applied');
    expect(till.line('cash')?.state).toBe('applied');
    expect(server.isUsed('token-v1')).toBe(true);
    expect(till.categories()).toEqual(['payment.settled']);
  });

  it('two confirms at once ask once and settle once', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    const answers = await Promise.all([till.confirm('a'), till.confirm('b')]);
    expect(answers.map((a) => a.kind).sort()).toEqual(['ok', 'refused']);
    expect(server.calls).toEqual(['redeem v1:redeem']);
    expect(till.line('v1')?.state).toBe('applied');
    expect(till.categories()).toEqual(['payment.settled']);
  });

  it('a settle that throws changes nothing; the next confirm settles without a second redeem', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    till.till.settleThrows = true;
    await expect(till.confirm()).rejects.toThrow(/INJECTED/);
    expect(till.attempt()?.state).toBe('started');
    expect(till.line('v1')?.state).toBe('applied');
    till.till.settleThrows = false;
    expect(await till.confirm('confirm-2')).toMatchObject({ kind: 'ok' });
    expect(server.calls).toEqual(['redeem v1:redeem']);
  });
});

describe('RTV-102 — the session is lost while the voucher is being used', () => {
  it.each(['ended', 'replaced', 'conflict_locked'] as const)(
    '%s: no settle, no further voucher, and the payment stays open',
    async (change) => {
      const server = makeServer();
      const till = boot(server);
      twoVouchers(till);
      server.beforeAnswer = () => {
        if (change === 'ended') till.till.session = null;
        if (change === 'replaced') {
          till.till.session = { ...SESSION, operator_session_id: 'sess-2' };
        }
        if (change === 'conflict_locked') till.till.conflictLocked = true;
      };
      expect(await till.confirm()).toEqual({ kind: 'refused', reason: 'no_session' });
      expect(server.calls).toEqual(['redeem v1:redeem']);
      expect(till.attempt()?.state).toBe('started');
      expect(till.line('v1')?.voucher_authority_redemption_id).toBe('redemption-token-v1');
    },
  );
});

describe('RTV-102 — tender.reverse on a used voucher', () => {
  it('blocks the settle until the voucher is given back, then the rest can be paid', async () => {
    const server = makeServer();
    const till = boot(server);
    twoVouchers(till);
    server.refuseWith.set('token-v2', 'voucher_expired');
    await till.confirm();
    server.reverseReachable = false;
    expect(await till.reverse('v1')).toEqual({
      kind: 'ok',
      reversed_at: AT,
      state: 'reversal_pending',
    });
    await till.settleDown();
    apply(till, 'cash', 'cash', 10_000);
    expect(await till.confirm('confirm-2')).toEqual(DEPENDENCY);
    server.reverseReachable = true;
    await till.settleDown();
    await till.resolver.runOnce();
    expect(server.isUsed('token-v1')).toBe(false);
    expect(await till.confirm('confirm-3')).toMatchObject({ kind: 'ok' });
    // The replay still gives the first answer.
    expect(await till.reverse('v1')).toMatchObject({ state: 'reversal_pending' });
  });

  it('refuses a voucher that was never asked for', async () => {
    const till = boot(makeServer());
    cashAndVoucher(till);
    expect(await till.reverse('v1')).toEqual({ kind: 'refused', reason: 'line_not_applied' });
  });
});

describe('RTV-102 — repeats', () => {
  it('a cancel replayed after the resolver ran gives the first answer', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('answer_lost');
    await till.confirm();
    const first = await till.cancel();
    await till.settleDown();
    expect(till.line('v1')?.state).toBe('reversed');
    expect(await till.cancel()).toEqual(first);
    expect(first).toMatchObject({ reversal_pending_tender_line_ids: ['v1'] });
  });

  it('a voucher that becomes pending during a resolver run is given back by the same call', async () => {
    const server = makeServer();
    const till = boot(server);
    cashAndVoucher(till);
    server.trip('answer_lost');
    await till.confirm();
    const running = till.resolver.runOnce(); // nothing pending yet
    await till.cancel();
    await running;
    await till.settleDown();
    expect(server.isUsed('token-v1')).toBe(false);
  });
});
