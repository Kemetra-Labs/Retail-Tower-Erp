/**
 * RTV-170 — a mobile wallet or InstaPay payment through the registered `tender.apply` channel, over
 * the real handlers, state machine and repositories: each method has its own switch, fail-closed,
 * and is recorded as itself.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it } from 'vitest';

import { registerPaymentsHandlers } from '../../../../src/main/ipc/payments.js';
import { tenderApplyActionPayload } from '../../../../src/main/payments/action-payload.js';
import {
  createPaymentAuditEmitter,
  type PaymentAuditEvent,
} from '../../../../src/main/payments/audit-emitter.js';
import { createPaymentsStartHandler } from '../../../../src/main/payments/handlers/payments-start.js';
import { createTenderApplyHandler } from '../../../../src/main/payments/handlers/tender-apply.js';
import type {
  PaymentsStartResponse,
  TenderApplyResponse,
} from '../../../../src/shared/bridge-api.js';
import {
  PAYMENTS_IPC_CHANNELS,
  TENDER_IPC_CHANNELS,
} from '../../../../src/shared/payments/channels.js';
import { EXTERNAL_METHODS, type ExternalMethod } from '../../../../src/shared/payments/types.js';
import { makeSession } from './__fixtures__/bridge-handler-deps.js';
import { bindRealPaymentsCore, freshMigratedDbPerTest } from './__fixtures__/real-payments-core.js';

const currentDb = freshMigratedDbPerTest();

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
type Switches = Partial<Record<ExternalMethod | 'card', boolean>>;
const DISABLED = { kind: 'refused', reason: 'external_method_disabled' };

async function build(on: Switches) {
  const core = bindRealPaymentsCore(currentDb());
  const audits: PaymentAuditEvent[] = [];
  const auditEmitter = createPaymentAuditEmitter({
    sink: { write: (event) => audits.push(event) },
  });
  let n = 0;
  const shared = {
    getCurrentSession: () => makeSession({ user_id: '44444444-4444-4444-8444-444444444444' }),
    attemptsRepo: core.attempts,
    idempotency: core.idempotency,
    auditEmitter,
    clock: (): Date => new Date('2026-12-26T10:00:00.000Z'),
    uuid: (): string => `uuid-${String(++n)}`,
  };
  const handlers = new Map<string, Handler>();
  const unused = (): Promise<never> => Promise.reject(new Error('not under test'));
  const noSession = () => ({ kind: 'refused' as const, reason: 'no_session' as const });
  registerPaymentsHandlers(
    {
      handle: (channel: string, fn: Handler): void => void handlers.set(channel, fn),
    } as unknown as IpcMain,
    {
      paymentsStart: createPaymentsStartHandler({
        ...shared,
        paymentAttemptFsm: core.paymentAttemptFsm,
        checkCartForPayment: () => ({ kind: 'ok' }),
        attemptHasLiveTender: () => false,
      }),
      tenderApply: createTenderApplyHandler({
        ...shared,
        linesRepo: core.lines,
        tenderLineFsm: core.tenderLineFsm,
        isCardTenderEnabled: () => on.card === true,
        isExternalMethodEnabled: (method) => on[method] === true,
      }),
      paymentsConfirm: unused,
      paymentsCancel: unused,
      paymentsSubscribe: unused,
      paymentsRead: unused,
      tenderReverse: unused,
      tenderRead: unused,
      uncertainSales: { setAside: noSession, resume: noSession, list: noSession },
      getCurrentSession: () => null,
    },
  );
  const invoke = (channel: string, request: unknown): Promise<unknown> =>
    Promise.resolve(handlers.get(channel)?.({} as IpcMainInvokeEvent, request));
  const started = (await invoke(PAYMENTS_IPC_CHANNELS.START, {
    envelope_handoff_action_id: 'handoff-1',
    envelope_cart_id: 'cart-1',
    envelope_subtotal_minor: 1500,
    envelope_version: 'v1',
    idempotency_key: 'k-start',
  })) as PaymentsStartResponse;
  if (started.kind !== 'ok') throw new Error(`start refused: ${started.reason}`);
  const attempt = started.payment_attempt_id;
  return {
    outbox: core.outbox,
    audits,
    recorded: () =>
      core.lines
        .findByAttempt(attempt)
        .map((l) => [l.tender_type, l.external_method, l.amount_applied_minor, l.state]),
    apply: (over: Record<string, unknown>) =>
      invoke(TENDER_IPC_CHANNELS.APPLY, {
        payment_attempt_id: attempt,
        tender_type: 'external_card_terminal',
        amount_applied_minor: 1500,
        idempotency_key: 'k-1',
        ...over,
      }) as Promise<TenderApplyResponse>,
  };
}

describe('RTV-170 — the switches', () => {
  it.each(EXTERNAL_METHODS)(
    '%s off: refused even with card and the other method on; nothing kept',
    async (method) => {
      const other = method === 'instapay' ? 'mobile_wallet' : 'instapay';
      const s = await build({ card: true, [other]: true });
      const answer = await s.apply({ external_method: method, external_reference: 'A1B2C3' });
      expect(answer).toEqual(DISABLED);
      expect(s.recorded()).toEqual([]);
      expect(s.outbox.findByActionId('k-1')).toBeUndefined();
      const refusals = s.audits.filter((e) => e.action_category === 'tender.refused');
      expect(refusals).toHaveLength(1);
      expect(refusals[0]?.payload).toMatchObject({
        external_method: method,
        refusal_reason: 'external_method_disabled',
      });
      expect(JSON.stringify(refusals)).not.toContain('A1B2C3');
    },
  );

  it('a method switched on does not switch the card on', async () => {
    const s = await build({ mobile_wallet: true, instapay: true });
    expect(await s.apply({})).toEqual({ kind: 'refused', reason: 'card_tender_disabled' });
    expect(s.recorded()).toEqual([]);
  });
});

describe('RTV-170 — recording', () => {
  it.each(EXTERNAL_METHODS)(
    '%s on: recorded as itself, reference masked in the audit',
    async (m) => {
      const s = await build({ [m]: true });
      const first = await s.apply({ external_method: m, external_reference: 'A1B2C3' });
      expect(first.kind).toBe('ok');
      expect(s.recorded()).toEqual([['external_card_terminal', m, 1500, 'applied']]);
      const applied = s.audits.filter((e) => e.action_category === 'tender.applied');
      expect(applied[0]?.payload).toMatchObject({
        external_method: m,
        external_reference: '*****',
      });
      expect(JSON.stringify(s.audits)).not.toContain('A1B2C3');
      // The same press again records nothing twice.
      expect(await s.apply({ external_method: m, external_reference: 'A1B2C3' })).toEqual(first);
      expect(s.recorded()).toHaveLength(1);
    },
  );

  it('splits with cash, and each line keeps its own method', async () => {
    const s = await build({ mobile_wallet: true, instapay: true });
    const cash = { tender_type: 'cash', amount_applied_minor: 500, idempotency_key: 'k-cash' };
    expect((await s.apply(cash)).kind).toBe('ok');
    const part = { amount_applied_minor: 400, external_method: 'mobile_wallet' };
    expect((await s.apply({ ...part, idempotency_key: 'k-w' })).kind).toBe('ok');
    const rest = { amount_applied_minor: 600, external_method: 'instapay' };
    expect((await s.apply({ ...rest, idempotency_key: 'k-i' })).kind).toBe('ok');
    expect(s.recorded()).toEqual([
      ['cash', null, 500, 'applied'],
      ['external_card_terminal', 'mobile_wallet', 400, 'applied'],
      ['external_card_terminal', 'instapay', 600, 'applied'],
    ]);
  });

  it('one key never stands for two methods', async () => {
    const s = await build({ card: true, mobile_wallet: true, instapay: true });
    expect((await s.apply({ external_method: 'mobile_wallet' })).kind).toBe('ok');
    expect((await s.apply({ external_method: 'instapay' })).kind).toBe('refused');
    expect((await s.apply({})).kind).toBe('refused');
    expect(s.recorded()).toEqual([['external_card_terminal', 'mobile_wallet', 1500, 'applied']]);
  });

  it.each([
    ['an unknown method', { external_method: 'paypal' }],
    ['a method that is not text', { external_method: 1 }],
    ['a method on cash', { tender_type: 'cash', external_method: 'mobile_wallet' }],
  ])('%s refuses the request instead of being recorded as something else', async (_name, over) => {
    const s = await build({ card: true, mobile_wallet: true, instapay: true });
    expect(await s.apply(over)).toMatchObject({ kind: 'refused' });
    expect(s.recorded()).toEqual([]);
  });

  it('a card request keeps the payload its idempotency hash is made from', () => {
    const card = {
      payment_attempt_id: 'pa',
      tender_type: 'external_card_terminal' as const,
      amount_applied_minor: 1500,
    };
    expect(tenderApplyActionPayload(card)).not.toHaveProperty('external_method');
    expect(tenderApplyActionPayload({ ...card, external_method: 'instapay' })).toMatchObject({
      external_method: 'instapay',
    });
  });
});
