/**
 * RTV-116 — a card charge the till could not record is kept until it is settled (design 32).
 *
 * The real payment handlers, state machines, repositories, sign-in admission and held-cart
 * lifecycle over an in-memory SQLite database with every migration. A "restart" is a new process
 * (`boot`) on the same database: nothing in memory survives it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  freshGrantDb,
  initGrantSql,
} from '../../../../src/main/operator/__tests__/__helpers__/offline-grant-fixture.js';
import { makeSqlJsHandle } from '../../../unit/main/cart/__helpers__/sql-js-handle.js';
import { realSettlementDeps } from '../../../unit/main/payments/__fixtures__/real-settlement-deps.js';
import { bindCartStore } from '../../../../src/main/cart/cart-store.js';
import {
  createHeldCarts,
  registerHeldCartLifecycle,
} from '../../../../src/main/cart/held-carts.js';
import { bindParkStore } from '../../../../src/main/cart/park/park-store.js';
import {
  createLockStateReader,
  createSafePointProbe,
} from '../../../../src/main/operator/lock-state-reader.js';
import { resolveSessionScope } from '../../../../src/main/operator/resolve-session-scope.js';
import { createSessionAdmission } from '../../../../src/main/operator/session-admission.js';
import { SessionManager } from '../../../../src/main/operator/session-manager.js';
import {
  createPaymentAuditEmitter,
  type PaymentAuditEvent,
} from '../../../../src/main/payments/audit-emitter.js';
import { bindCartPaymentEligibility } from '../../../../src/main/payments/cart-payment-eligibility.js';
import { createPaymentAttemptFsm } from '../../../../src/main/payments/fsm/payment-attempt-fsm.js';
import { createTenderLineFsm } from '../../../../src/main/payments/fsm/tender-line-fsm.js';
import { createPaymentsCancelHandler } from '../../../../src/main/payments/handlers/payments-cancel.js';
import { createPaymentsConfirmHandler } from '../../../../src/main/payments/handlers/payments-confirm.js';
import { createPaymentsStartHandler } from '../../../../src/main/payments/handlers/payments-start.js';
import { createTenderApplyHandler } from '../../../../src/main/payments/handlers/tender-apply.js';
import { createTenderReverseHandler } from '../../../../src/main/payments/handlers/tender-reverse.js';
import { createHeldAttempts } from '../../../../src/main/payments/held-attempts.js';
import { createIdempotencyHelper } from '../../../../src/main/payments/idempotency.js';
import { bindPaymentActionOutboxRepository } from '../../../../src/main/payments/repositories/payment-action-outbox.repository.js';
import {
  bindAttemptHasLiveTender,
  bindPaymentAttemptsRepository,
  bindSessionHasLiveTender,
} from '../../../../src/main/payments/repositories/payment-attempts.repository.js';
import { bindPaymentTenderLinesRepository } from '../../../../src/main/payments/repositories/payment-tender-lines.repository.js';
import { createUncertainCardSales } from '../../../../src/main/payments/uncertain-card-sales.js';
import type { TenderApplyResponse } from '../../../../src/shared/bridge-api.js';
import type { AuditEvent } from '../../../../src/shared/audit/event-shape.js';
import type { ExternalMethod } from '../../../../src/shared/payments/types.js';
import type { Role } from '../../../../src/shared/operator/role.js';

const TERMINAL = 'terminal-1';
const OWNER = 'op-owner';
const OTHER = 'op-other';
const NOW = '2026-12-24T10:00:00.000Z';
const TOTAL = 10_000;

let raw: SqlJsDatabase;
beforeAll(async () => {
  await initGrantSql();
});
beforeEach(() => {
  raw = freshGrantDb();
});
afterEach(() => {
  raw.close();
});

/** One running app process on the terminal. */
function boot() {
  const db = makeSqlJsHandle(raw);
  const attempts = bindPaymentAttemptsRepository(db);
  const lines = bindPaymentTenderLinesRepository(db);
  const outbox = bindPaymentActionOutboxRepository(db);
  const tenderLineFsm = createTenderLineFsm({ db, attempts, lines, outbox });
  const paymentAttemptFsm = createPaymentAttemptFsm({ db, attempts, lines, outbox });
  const paymentAudit: PaymentAuditEvent[] = [];
  const localAudit: AuditEvent[] = [];
  const paymentAuditEmitter = createPaymentAuditEmitter({
    sink: { write: (event) => paymentAudit.push(event) },
  });
  const auditEmitter = { emit: (event: AuditEvent): void => void localAudit.push(event) };
  const sessions = new SessionManager();
  const clock = (): Date => new Date(NOW);
  const uuid = (): string => crypto.randomUUID();
  const resolveTerminalId = (): string => TERMINAL;
  const admission = createSessionAdmission({
    db,
    sessionManager: sessions,
    resolveTerminalId,
    auditEmitter,
    clock,
  });
  const held = createHeldCarts({
    db,
    cartStore: bindCartStore(db),
    auditEmitter,
    resolveTerminalId,
    attempts: createHeldAttempts({
      db,
      paymentAttemptFsm,
      auditEmitter: paymentAuditEmitter,
      uuid,
      clock,
    }),
    clock,
  });
  registerHeldCartLifecycle({ sessionManager: sessions, heldCarts: held });
  const scope = () => resolveSessionScope(sessions.getCurrent(), TERMINAL);
  const flags = { card: true, methods: true, unitsWaiting: false };
  const warn = vi.fn();
  const validateVoucher = vi.fn();
  const shared = {
    getCurrentSession: scope,
    attemptsRepo: attempts,
    linesRepo: lines,
    idempotency: createIdempotencyHelper({ outbox }),
    auditEmitter: paymentAuditEmitter,
    clock,
  };
  const applyDeps = {
    ...shared,
    tenderLineFsm,
    uuid,
    isCardTenderEnabled: () => flags.card,
    isExternalMethodEnabled: () => flags.methods,
    logger: { warn },
    validateVoucher,
  };
  const uncertain = createUncertainCardSales({
    db,
    auditEmitter,
    clock,
    unitsWaiting: () => flags.unitsWaiting,
  });
  const lockDeps = { db, sessionManager: sessions, resolveTerminalId };
  return {
    db,
    sessions,
    admission,
    held,
    flags,
    warn,
    validateVoucher,
    paymentAudit,
    localAudit,
    tenderLineFsm,
    lines,
    scope,
    park: bindParkStore(db),
    hasLiveTender: bindSessionHasLiveTender(db),
    lockState: createLockStateReader(lockDeps),
    atSafePoint: createSafePointProbe(lockDeps),
    start: createPaymentsStartHandler({
      ...shared,
      paymentAttemptFsm,
      uuid,
      checkCartForPayment: bindCartPaymentEligibility(db),
      attemptHasLiveTender: bindAttemptHasLiveTender(db),
    }),
    applyDeps,
    apply: createTenderApplyHandler(applyDeps),
    reverse: createTenderReverseHandler({ ...shared, tenderLineFsm }),
    cancel: createPaymentsCancelHandler({ ...shared, paymentAttemptFsm, outboxRepo: outbox }),
    confirm: createPaymentsConfirmHandler({
      ...shared,
      ...realSettlementDeps({
        db,
        paymentAttemptFsm,
        attempts,
        lines,
        auditEmitter: paymentAuditEmitter,
      }),
    }),
    setAside: (id: string) => uncertain.setAside(scope(), id),
    resume: (id: string) => uncertain.resume(scope(), id),
    list: () => uncertain.list(scope()),
  };
}
type App = ReturnType<typeof boot>;

/** A sign-in through the admission guard, as every real path does. */
function signIn(app: App, operator_id: string, role: Role = 'cashier') {
  const verdict = app.admission.admit({ operator_id, role });
  if (verdict.kind === 'refused') return verdict;
  app.sessions.create({
    operator_id,
    display_name: operator_id,
    role,
    tenant_id: 't1',
    branch_id: 'b1',
    backend_session_id: '',
    ...(verdict.recovery_of === undefined ? {} : { recovery_of: verdict.recovery_of }),
  });
  return verdict;
}

function insertCart(app: App, cart_id: string, state = 'frozen_handed_off'): void {
  const session = app.scope();
  if (session === null) throw new Error('no session');
  raw.run(
    `INSERT INTO carts (cart_id, tenant_id, branch_id, terminal_id, owning_operator_id,
       operator_session_id, state, cart_subtotal_minor, handoff_envelope_json, last_action_id,
       created_at, updated_at)
     VALUES (?, 't1', 'b1', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      cart_id,
      TERMINAL,
      session.operator_id,
      session.operator_session_id,
      state,
      TOTAL,
      state === 'frozen_handed_off'
        ? JSON.stringify({
            version: 'v1',
            cart_id,
            handoff_action_id: `h-${cart_id}`,
            subtotal_minor: TOTAL,
            lines: [],
            discount_placeholders: [],
          })
        : null,
      `a-${cart_id}`,
      NOW,
      NOW,
    ],
  );
  raw.run(
    `INSERT INTO cart_lines (line_id, cart_id, item_ref, display_name, quantity,
       unit_price_minor, line_subtotal_minor, note, removed_at, last_action_id,
       created_at, updated_at)
     VALUES (?, ?, 'ref', 'Item', 1, ?, ?, NULL, NULL, 'a', ?, ?)`,
    [`l-${cart_id}`, cart_id, TOTAL, TOTAL, NOW, NOW],
  );
}

async function startOn(app: App, cart_id: string) {
  return app.start({
    envelope_handoff_action_id: `h-${cart_id}`,
    envelope_cart_id: cart_id,
    envelope_subtotal_minor: TOTAL,
    envelope_version: 'v1',
    idempotency_key: crypto.randomUUID(),
  });
}

async function checkout(app: App, cart_id: string): Promise<string> {
  insertCart(app, cart_id);
  const started = await startOn(app, cart_id);
  if (started.kind !== 'ok') throw new Error(`start refused: ${started.reason}`);
  return started.payment_attempt_id;
}

type Tender = 'cash' | 'external_card_terminal' | 'internal_voucher';

function pay(
  app: App,
  payment_attempt_id: string,
  tender_type: Tender,
  amount_applied_minor: number,
  over: {
    idempotency_key?: string;
    external_reference?: string;
    external_method?: ExternalMethod;
  } = {},
): Promise<TenderApplyResponse> {
  return app.apply({
    payment_attempt_id,
    tender_type,
    amount_applied_minor,
    idempotency_key: crypto.randomUUID(),
    ...(tender_type === 'internal_voucher' ? { voucher_code: 'V-1' } : {}),
    ...over,
  });
}

/** A card apply whose write fails after the machine charged: the handler throws. */
async function failCard(
  app: App,
  id: string,
  amount = TOTAL,
  key = 'k-card',
  method?: ExternalMethod,
): Promise<void> {
  const failing = createTenderApplyHandler({
    ...app.applyDeps,
    tenderLineFsm: {
      apply: () => {
        throw new Error('disk I/O error');
      },
      holdCard: (input) => app.tenderLineFsm.holdCard(input),
    },
  });
  await expect(
    failing({
      payment_attempt_id: id,
      tender_type: 'external_card_terminal',
      amount_applied_minor: amount,
      idempotency_key: key,
      ...(method === undefined ? {} : { external_method: method }),
    }),
  ).rejects.toThrow('disk I/O error');
}

const rows = (sql: string, ...params: (string | number)[]): unknown[][] =>
  raw.exec(sql, params)[0]?.values ?? [];
const tenderOf = (id: string): unknown[][] =>
  rows(
    `SELECT tender_type, state, amount_applied_minor FROM payment_tender_lines
      WHERE payment_attempt_id = ? ORDER BY apply_order`,
    id,
  );
const attemptOf = (id: string): unknown[] | undefined =>
  rows(`SELECT state, set_aside_at FROM payment_attempts WHERE payment_attempt_id = ?`, id)[0];
const HELD = ['external_card_terminal', 'applying', TOTAL];
const UNRESOLVED = { kind: 'refused', reason: 'card_charge_unresolved' };

/** The owner is signed in with an uncertain charge on `cart-1`. */
async function uncertainSale(app: App, cash = 0): Promise<string> {
  signIn(app, OWNER);
  const id = await checkout(app, 'cart-1');
  if (cash > 0) await pay(app, id, 'cash', cash);
  await failCard(app, id, TOTAL - cash);
  return id;
}

describe('a card charge the till could not record is held', () => {
  it('when the write throws: the error still reaches the caller, and one audit row is written', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    expect(tenderOf(id)).toEqual([HELD]);
    const events = app.paymentAudit.filter((e) => e.action_category === 'tender.charge_unrecorded');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({
      payment_attempt_id: id,
      amount_applied_minor: TOTAL,
      refusal_reason: null,
    });
    expect(rows(`SELECT 1 FROM payment_action_outbox WHERE action_kind LIKE 'tender%'`)).toEqual(
      [],
    );
  });

  it('when main refuses the apply, keeping the refusal it gave', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    await expect(
      pay(app, id, 'external_card_terminal', TOTAL, { external_reference: '1234567' }),
    ).resolves.toMatchObject({ kind: 'refused', reason: 'invalid_input' });
    expect(tenderOf(id)).toContainEqual(HELD);
  });

  it('never for a cash refusal, a switched-off card, or a caller the session gate refused', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    app.flags.card = false;
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toMatchObject({
      reason: 'card_tender_disabled',
    });
    app.flags.card = true;
    await pay(app, id, 'cash', TOTAL * 100_000);
    app.sessions.end('signed_out');
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toMatchObject({
      kind: 'refused',
      reason: 'no_session',
    });
    expect(tenderOf(id).filter((l) => l[1] === 'applying')).toEqual([]);
  });

  it('never beside a charge already recorded: a lost answer replays, a paid sale holds nothing', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    await pay(app, id, 'external_card_terminal', 4_000, { idempotency_key: 'k-card' });
    // Recorded under this key: a later failure on the same key is not a second charge.
    const again = createTenderApplyHandler({
      ...app.applyDeps,
      idempotency: {
        checkOrReserve: () => {
          throw new Error('disk I/O error');
        },
      },
    });
    await expect(
      again({
        payment_attempt_id: id,
        tender_type: 'external_card_terminal',
        amount_applied_minor: 4_000,
        idempotency_key: 'k-card',
      }),
    ).rejects.toThrow('disk I/O error');
    expect(tenderOf(id)).toEqual([['external_card_terminal', 'applied', 4_000]]);
    await pay(app, id, 'cash', 6_000);
    await pay(app, id, 'external_card_terminal', 1_000);
    expect(tenderOf(id).filter((l) => l[1] === 'applying')).toEqual([]);
  });

  it('a second card on a split sale is held too', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    await pay(app, id, 'external_card_terminal', 4_000);
    await failCard(app, id, 6_000);
    expect(tenderOf(id)).toEqual([
      ['external_card_terminal', 'applied', 4_000],
      ['external_card_terminal', 'applying', 6_000],
    ]);
  });

  it('a failed hold is logged and never replaces the original error', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    const apply = createTenderApplyHandler({
      ...app.applyDeps,
      tenderLineFsm: {
        apply: () => {
          throw new Error('disk I/O error');
        },
        holdCard: () => {
          throw new Error('disk full');
        },
      },
    });
    await expect(
      apply({
        payment_attempt_id: id,
        tender_type: 'external_card_terminal',
        amount_applied_minor: TOTAL,
        idempotency_key: 'k',
      }),
    ).rejects.toThrow('disk I/O error');
    expect(app.warn).toHaveBeenCalledOnce();
  });
});

describe('while a charge is held', () => {
  it('only the same charge is recorded, once, and the sale then settles', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    await expect(pay(app, id, 'external_card_terminal', TOTAL - 1)).resolves.toEqual(UNRESOLVED);
    const recorded = await pay(app, id, 'external_card_terminal', TOTAL, {
      external_reference: '4321',
      idempotency_key: 'k-card',
    });
    expect(recorded).toMatchObject({ kind: 'ok' });
    expect(tenderOf(id)).toEqual([['external_card_terminal', 'applied', TOTAL]]);
    expect(rows(`SELECT external_reference, applied_at FROM payment_tender_lines`)).toEqual([
      ['4321', NOW],
    ]);
    // The same press again replays; it records nothing twice.
    await expect(
      pay(app, id, 'external_card_terminal', TOTAL, {
        external_reference: '4321',
        idempotency_key: 'k-card',
      }),
    ).resolves.toEqual(recorded);
    await expect(
      app.confirm({ payment_attempt_id: id, idempotency_key: 'k-confirm' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(attemptOf(id)?.[0]).toBe('settled');
  });

  it('it is recorded even when card payment was switched off since', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    app.flags.card = false;
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toMatchObject({
      kind: 'ok',
    });
  });

  it('no other tender, reverse, confirm or cancel goes through, and nothing is written', async () => {
    const app = boot();
    const id = await uncertainSale(app, 3_000);
    const before = tenderOf(id);
    const cashLine = app.lines.findByAttempt(id)[0]?.tender_line_id ?? '';
    await expect(pay(app, id, 'cash', 7_000)).resolves.toEqual(UNRESOLVED);
    await expect(pay(app, id, 'internal_voucher', 7_000)).resolves.toEqual(UNRESOLVED);
    await expect(
      app.reverse({ tender_line_id: cashLine, idempotency_key: 'k-rev' }),
    ).resolves.toEqual(UNRESOLVED);
    await expect(
      app.cancel({ payment_attempt_id: id, idempotency_key: 'k-cancel' }),
    ).resolves.toEqual(UNRESOLVED);
    await expect(
      app.confirm({ payment_attempt_id: id, idempotency_key: 'k-confirm' }),
    ).resolves.toEqual(UNRESOLVED);
    expect(app.validateVoucher).not.toHaveBeenCalled();
    expect(tenderOf(id)).toEqual(before);
    expect(attemptOf(id)).toEqual(['started', null]);
  });

  it('a restart keeps it: the owner signs in to the same sale and records the charge', async () => {
    const id = await uncertainSale(boot());
    const app = boot();
    signIn(app, OWNER);
    expect(app.held.getResumeState(app.sessions.getCurrent())).toMatchObject({
      cart_id: 'cart-1',
      payment_attempt_id: id,
    });
    await expect(startOn(app, 'cart-1')).resolves.toEqual({ kind: 'ok', payment_attempt_id: id });
    await expect(pay(app, id, 'cash', TOTAL)).resolves.toEqual(UNRESOLVED);
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toMatchObject({
      kind: 'ok',
    });
  });
});

describe('RTV-170 — a wallet or InstaPay payment the till could not record', () => {
  async function heldTransfer(app: App, method: ExternalMethod): Promise<string> {
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    await failCard(app, id, TOTAL, 'k-transfer', method);
    return id;
  }
  const methodsOf = (id: string): unknown[][] =>
    rows(
      `SELECT external_method, state FROM payment_tender_lines WHERE payment_attempt_id = ?`,
      id,
    );

  it.each([
    ['mobile_wallet', 'instapay'],
    ['instapay', 'mobile_wallet'],
  ] as const)('%s is held as itself; only it records the charge', async (method, other) => {
    const app = boot();
    const id = await heldTransfer(app, method);
    expect(methodsOf(id)).toEqual([[method, 'applying']]);
    // The same amount by card or by the other method is another payment.
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toEqual(UNRESOLVED);
    await expect(
      pay(app, id, 'external_card_terminal', TOTAL, { external_method: other }),
    ).resolves.toEqual(UNRESOLVED);
    // Its own switch may be off by now.
    app.flags.methods = false;
    await expect(
      pay(app, id, 'external_card_terminal', TOTAL, { external_method: method }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(methodsOf(id)).toEqual([[method, 'applied']]);
  });

  it('is never held when its switch refused it: nobody was asked to pay', async () => {
    const app = boot();
    signIn(app, OWNER);
    app.flags.methods = false;
    const id = await checkout(app, 'cart-1');
    await expect(
      pay(app, id, 'external_card_terminal', TOTAL, { external_method: 'instapay' }),
    ).resolves.toEqual({ kind: 'refused', reason: 'external_method_disabled' });
    expect(tenderOf(id)).toEqual([]);
  });

  it('is named in the set-aside list; a card there is not', async () => {
    const app = boot();
    const id = await heldTransfer(app, 'mobile_wallet');
    expect(app.setAside(id)).toEqual({ kind: 'ok' });
    const second = await checkout(app, 'cart-2');
    await failCard(app, second);
    expect(app.setAside(second)).toEqual({ kind: 'ok' });
    const list = app.list();
    if (list.kind !== 'ok') throw new Error('list refused');
    const byId = new Map(list.sales.map((s) => [s.payment_attempt_id, s]));
    expect(byId.get(id)).toMatchObject({ uncertain_method: 'mobile_wallet' });
    expect(byId.get(second)).not.toHaveProperty('uncertain_method');
  });
});

describe('a second sale in the same session', () => {
  it('the open payment is named with its own cart, never the newer one', async () => {
    const id = await uncertainSale(boot());
    const app = boot();
    signIn(app, OWNER);
    insertCart(app, 'cart-2', 'editing');
    expect(app.held.getResumeState(app.sessions.getCurrent())).toMatchObject({
      cart_id: 'cart-1',
      payment_attempt_id: id,
    });
    expect(app.setAside(id)).toEqual({ kind: 'ok' });
    expect(app.held.getResumeState(app.sessions.getCurrent())).toMatchObject({
      cart_id: 'cart-2',
      payment_attempt_id: null,
    });
  });
});

describe('setting the sale aside: no manager in the shop', () => {
  it('the cashier serves the next customer, then opens the sale again and records the charge', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    expect(app.setAside(id)).toEqual({ kind: 'ok' });
    expect(app.setAside(id)).toEqual({ kind: 'ok' });

    // Nothing of the session waits on it any more.
    const session_id = app.scope()?.operator_session_id ?? '';
    expect(app.hasLiveTender(session_id)).toBe(false);
    expect(app.park.sessionInCheckout(session_id)).toBe(false);
    expect(app.atSafePoint()).toBe(true);
    expect(app.lockState().summary).toBeNull();
    expect(app.held.getResumeState(app.sessions.getCurrent())).toEqual({
      cart_id: null,
      payment_attempt_id: null,
      other_held_cart_count: 0,
    });

    const next = await checkout(app, 'cart-2');
    await pay(app, next, 'cash', TOTAL);
    // The other sale is still open, so the first is not opened over it.
    expect(app.resume(id)).toEqual({
      kind: 'refused',
      reason: 'attempt_already_started_on_terminal',
    });
    await expect(
      app.confirm({ payment_attempt_id: next, idempotency_key: 'k-next' }),
    ).resolves.toMatchObject({ kind: 'ok' });

    expect(app.list()).toEqual({
      kind: 'ok',
      sales: [
        {
          payment_attempt_id: id,
          line_count: 1,
          total_minor: TOTAL,
          uncertain_card_minor: TOTAL,
          set_aside_at: NOW,
        },
      ],
    });
    // RTV-20: a scan still waiting for a price check is a sale in progress, though its cart is empty.
    app.flags.unitsWaiting = true;
    expect(app.resume(id)).toEqual({
      kind: 'refused',
      reason: 'attempt_already_started_on_terminal',
    });
    app.flags.unitsWaiting = false;
    expect(app.resume(id)).toEqual({ kind: 'ok', cart_id: 'cart-1' });
    expect(app.resume(id)).toEqual({ kind: 'ok', cart_id: 'cart-1' });
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toMatchObject({
      kind: 'ok',
    });
    await expect(
      app.confirm({ payment_attempt_id: id, idempotency_key: 'k-first' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(app.localAudit.map((e) => e.action_category)).toEqual([
      'payment.set_aside',
      'payment.set_aside_resumed',
    ]);
  });

  it('a set-aside sale is never paid again, by a new payment or on the old one', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    app.setAside(id);
    await expect(startOn(app, 'cart-1')).resolves.toEqual(UNRESOLVED);
    for (const tender of ['external_card_terminal', 'cash', 'internal_voucher'] as const) {
      await expect(pay(app, id, tender, TOTAL)).resolves.toEqual(UNRESOLVED);
    }
    expect(app.validateVoucher).not.toHaveBeenCalled();
    expect(tenderOf(id)).toEqual([HELD]);
  });

  it('is refused for a sale with no uncertain charge, and for another operator', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    expect(app.setAside(id)).toEqual({ kind: 'refused', reason: 'invalid_input' });
    await failCard(app, id);
    app.setAside(id);
    app.sessions.end('signed_out');
    signIn(app, OTHER);
    expect(app.resume(id)).toEqual({ kind: 'refused', reason: 'wrong_owner' });
    expect(app.list()).toEqual({ kind: 'ok', sales: [] });
    app.sessions.end('signed_out');
    expect(app.setAside(id)).toEqual({ kind: 'refused', reason: 'no_session' });
    expect(app.resume(id)).toEqual({ kind: 'refused', reason: 'no_session' });
    expect(app.list()).toEqual({ kind: 'refused', reason: 'no_session' });
  });

  it('is refused for an unknown sale, a finished one, and one of another branch', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    expect(app.setAside('pa-unknown')).toEqual({ kind: 'refused', reason: 'attempt_terminal' });
    for (const column of ['tenant_id', 'branch_id', 'terminal_id']) {
      const own = rows(`SELECT ${column} FROM payment_attempts`)[0]?.[0] as string;
      raw.run(`UPDATE payment_attempts SET ${column} = 'elsewhere'`);
      expect(app.setAside(id)).toEqual({ kind: 'refused', reason: 'tenant_isolation' });
      expect(app.resume(id)).toEqual({ kind: 'refused', reason: 'tenant_isolation' });
      raw.run(`UPDATE payment_attempts SET ${column} = ?`, [own]);
    }
    await pay(app, id, 'external_card_terminal', TOTAL);
    await app.confirm({ payment_attempt_id: id, idempotency_key: 'k-done' });
    expect(app.setAside(id)).toEqual({ kind: 'refused', reason: 'attempt_terminal' });
    expect(app.resume(id)).toEqual({ kind: 'refused', reason: 'attempt_terminal' });
  });

  it('an open sale of the operator’s earlier session is not reached from another session', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    raw.run(`UPDATE payment_attempts SET operator_session_id = 'sess-earlier'`);
    expect(app.setAside(id)).toEqual({ kind: 'refused', reason: 'wrong_owner' });
    expect(app.resume(id)).toEqual({ kind: 'refused', reason: 'wrong_owner' });
    expect(attemptOf(id)).toEqual(['started', null]);
  });

  it('is not opened over a draft with items', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    app.setAside(id);
    insertCart(app, 'cart-draft', 'editing');
    expect(app.resume(id)).toEqual({
      kind: 'refused',
      reason: 'attempt_already_started_on_terminal',
    });
  });

  it('writes both marks or neither', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    raw.run(`UPDATE carts SET parked_at = ? WHERE cart_id = 'cart-1'`, [NOW]);
    expect(() => app.setAside(id)).toThrow(/cart set aside/);
    expect(attemptOf(id)).toEqual(['started', null]);
  });

  it('survives sign-out and a restart, and opens in a later session of its operator', async () => {
    const first = boot();
    const id = await uncertainSale(first);
    first.setAside(id);
    first.sessions.end('signed_out');
    expect(first.paymentAudit.map((e) => e.action_category)).not.toContain(
      'payment.held_on_session_end',
    );
    const app = boot();
    signIn(app, OWNER);
    expect(app.held.getResumeState(app.sessions.getCurrent()).cart_id).toBeNull();
    expect(app.resume(id)).toEqual({ kind: 'ok', cart_id: 'cart-1' });
    expect(rows(`SELECT operator_session_id, parked_at FROM carts`)).toEqual([
      [app.scope()?.operator_session_id, null],
    ]);
    await expect(pay(app, id, 'external_card_terminal', TOTAL)).resolves.toMatchObject({
      kind: 'ok',
    });
  });
});

describe('somebody else signs in while an uncertain sale is open', () => {
  it.each([
    ['a cashier, card only', 'cashier', 0],
    ['a cashier, with cash already on the sale', 'cashier', 3_000],
    ['a manager', 'manager', 0],
  ] as const)('%s: admitted normally, and the sale waits aside', async (_name, role, cash) => {
    const app = boot();
    const id = await uncertainSale(app, cash);
    app.sessions.lock(NOW);
    // The read-only check, before the network call, changes nothing.
    expect(app.admission.check({ operator_id: OTHER, role })).toEqual({ kind: 'admitted' });
    expect(attemptOf(id)).toEqual(['started', null]);
    expect(signIn(app, OTHER, role)).toEqual({ kind: 'admitted' });
    expect(attemptOf(id)).toEqual(['started', NOW]);
    expect(app.localAudit).toContainEqual(
      expect.objectContaining({
        action_category: 'payment.set_aside',
        acting_operator_id: OTHER,
        payload: {
          payment_attempt_id: id,
          cart_id: 'cart-1',
          uncertain_card_minor: TOTAL - cash,
          cause: 'other_operator_sign_in',
        },
      }),
    );
    const next = await checkout(app, 'cart-2');
    await expect(pay(app, next, 'cash', TOTAL)).resolves.toMatchObject({ kind: 'ok' });
  });

  it('after a restart too', async () => {
    const id = await uncertainSale(boot());
    const app = boot();
    expect(signIn(app, OTHER)).toEqual({ kind: 'admitted' });
    expect(attemptOf(id)).toEqual(['started', NOW]);
  });

  it('an open payment without an uncertain charge still refuses another cashier', async () => {
    const app = boot();
    signIn(app, OWNER);
    const id = await checkout(app, 'cart-1');
    await pay(app, id, 'cash', 3_000);
    app.sessions.lock(NOW);
    expect(signIn(app, OTHER)).toMatchObject({
      refusal: { category: 'terminal_has_unresolved_payment' },
    });
    expect(attemptOf(id)).toEqual(['started', null]);
  });

  it('if it cannot be set aside, the ordinary rule decides and the session stays', async () => {
    const app = boot();
    const id = await uncertainSale(app);
    app.sessions.lock(NOW);
    raw.run(`UPDATE carts SET parked_at = ? WHERE cart_id = 'cart-1'`, [NOW]);
    expect(signIn(app, OTHER)).toMatchObject({
      refusal: { category: 'terminal_has_unresolved_payment' },
    });
    expect(signIn(app, OTHER, 'manager')).toEqual({ kind: 'admitted', recovery_of: id });
  });
});
