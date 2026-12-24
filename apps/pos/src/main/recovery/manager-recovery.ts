/**
 * RT-441 (RT-116 S6, §5) — manager recovery on this terminal.
 *
 * A manager or admin clears what an absent operator left behind:
 *
 *   • the terminal's STUCK attempt (RT-442: started, holding live tender, bound
 *     to an ended session) — complete it through the standard 006 path
 *     (collect the remaining cash, then confirm: settlement and 008
 *     finalization run unchanged), or cancel it with an explicit LIFO
 *     reversal (`payments.cancel` semantics) once the manager confirms the
 *     cash went back and any card payment was voided on its terminal;
 *   • a HELD cart of another session (a draft, or a handed-off cart with no
 *     open payment) — cancel it with a reason: `manager_cancelled_held` for a
 *     draft, `manager_voided_post_handoff` for a handed-off cart. RT-837: that
 *     includes the manager's OWN held cart from an earlier session (owner
 *     decision: a manager cancels their own held sale normally); it is listed
 *     flagged `own`, with the same PIN approval and the same audit.
 *
 *   • RTV-116: a SET-ASIDE sale (a card charge the till could not record, see
 *     `payments/uncertain-card-sales.ts`) — close it once the charge was
 *     voided on the machine or never happened. The approval, the payment and
 *     the cart are written in one transaction, so the sale never comes back to
 *     a cashier half closed.
 *
 * Every action consumes its OWN RT-114 approval (the signed-in manager's PIN,
 * MA-2), bound to its subject, version and amount, requested on behalf of the
 * original operator. The audit is dual-attributed: `acting_operator_id` is the
 * original operator, `approving_supervisor_id` the manager (RT-116 M12).
 *
 * Ownership (M5) is not relaxed for anyone else: the payment calls run through
 * a recovery-scoped session — the attempt's own session id — built here only
 * after the approval is consumed. The cart cancel and its approval commit in
 * one transaction. A recovery-mode session ends once its stuck attempt is
 * resolved (§5.1).
 */
import { createHash, randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type { AuditEvent } from '../../shared/audit/event-shape.js';
import type {
  RecoveryBatchSkipped,
  RecoveryCancelAttemptRequest,
  RecoveryCancelAttemptResponse,
  RecoveryCancelHeldCartRequest,
  RecoveryCancelHeldCartResponse,
  RecoveryCancelHeldCartsRequest,
  RecoveryCancelHeldCartsResponse,
  RecoveryCompleteAttemptRequest,
  RecoveryCompleteAttemptResponse,
  RecoveryListHeldResponse,
  RecoveryPrepareCancelHeldCartsRequest,
  RecoveryPrepareCancelHeldCartsResponse,
  RecoveryRefusal,
  RecoveryRefusalReason,
} from '../../shared/operator/recovery.js';
import type {
  PaymentsCancelRequest,
  PaymentsCancelResponse,
  PaymentsConfirmRequest,
  PaymentsConfirmResponse,
  TenderApplyRequest,
  TenderApplyResponse,
} from '../../shared/bridge-api.js';
import type { DatabaseHandle } from '../db/client.js';
import type { CartStore } from '../cart/cart-store.js';
import type {
  ApprovalSubject,
  ApprovalSubjectResolver,
  ManagerApprovalService,
} from '../operator/manager-approval-service.js';
import type { OperatorSessionRecord } from '../operator/session-manager.js';
import type { OperatorSessionForPayments } from '../payments/require-operator-session.js';
import { heldCardLine } from '../payments/held-card-line.js';
import { vouchersBlockSettle } from '../payments/voucher-lines.js';
import type { UncertainSaleCloser } from '../payments/uncertain-sale-closer.js';
import {
  createRecoveryReads,
  type Admitted,
  type HeldRow,
  type StuckRow,
} from './recovery-reads.js';

/** The payment handlers, run under a recovery-scoped session. */
export interface RecoveryPaymentPort {
  apply(scope: OperatorSessionForPayments, req: TenderApplyRequest): Promise<TenderApplyResponse>;
  confirm(
    scope: OperatorSessionForPayments,
    req: PaymentsConfirmRequest,
  ): Promise<PaymentsConfirmResponse>;
  cancel(
    scope: OperatorSessionForPayments,
    req: PaymentsCancelRequest,
  ): Promise<PaymentsCancelResponse>;
}

/** The three payment handlers, built against a given session getter. */
export interface RecoveryPaymentHandlers {
  apply: (req: TenderApplyRequest) => Promise<TenderApplyResponse>;
  confirm: (req: PaymentsConfirmRequest) => Promise<PaymentsConfirmResponse>;
  cancel: (req: PaymentsCancelRequest) => Promise<PaymentsCancelResponse>;
}

/**
 * The recovery payment port: handlers built once with a getter that answers
 * the scope of the call in flight, and nothing outside one. Recovery runs one
 * action at a time, so one slot is enough.
 */
export function createRecoveryPaymentPort(
  build: (getCurrentSession: () => OperatorSessionForPayments | null) => RecoveryPaymentHandlers,
): RecoveryPaymentPort {
  let scope: OperatorSessionForPayments | null = null;
  const handlers = build(() => scope);
  async function within<T>(next: OperatorSessionForPayments, run: () => Promise<T>): Promise<T> {
    scope = next;
    try {
      return await run();
    } finally {
      scope = null;
    }
  }
  return {
    apply: (s, req) => within(s, () => handlers.apply(req)),
    confirm: (s, req) => within(s, () => handlers.confirm(req)),
    cancel: (s, req) => within(s, () => handlers.cancel(req)),
  };
}

export interface ManagerRecoveryDeps {
  db: DatabaseHandle;
  getSession: () => OperatorSessionRecord | null;
  /** The pairing row's real terminal_id, or null when unpaired. */
  resolveTerminalId: () => string | null;
  approvals: Pick<ManagerApprovalService, 'consume'>;
  cartStore: Pick<CartStore, 'cancelCartAndOutbox'>;
  payments: RecoveryPaymentPort;
  /** RTV-116: the payment side of closing a sale with an unrecorded card charge. */
  closeUncertainSale: UncertainSaleCloser;
  /** RTV-102: starts the voucher resolver, once a close that may leave a voucher to give back committed. */
  releaseVouchers?: () => void;
  auditEmitter: { emit(event: AuditEvent): void };
  /** End the recovery session (a sign-out, with its backend tail). */
  endRecoverySession: () => Promise<unknown>;
  clock?: () => Date;
  logger?: Pick<Logger, 'info' | 'error'>;
}

export interface ManagerRecovery {
  listHeld(): RecoveryListHeldResponse;
  completeAttempt(req: RecoveryCompleteAttemptRequest): Promise<RecoveryCompleteAttemptResponse>;
  cancelAttempt(req: RecoveryCancelAttemptRequest): Promise<RecoveryCancelAttemptResponse>;
  cancelHeldCart(req: RecoveryCancelHeldCartRequest): RecoveryCancelHeldCartResponse;
  /** RT-1563: snapshot the parked drafts a bulk cancel would cancel. Changes nothing. */
  prepareCancelHeldCarts(
    req: RecoveryPrepareCancelHeldCartsRequest,
  ): RecoveryPrepareCancelHeldCartsResponse;
  /** RT-1563: cancel the snapshot's parked drafts with ONE approval (one audit row per sale). */
  cancelHeldCarts(req: RecoveryCancelHeldCartsRequest): RecoveryCancelHeldCartsResponse;
  /** The approval subjects of the four recovery kinds (MA-2 resolvers). */
  resolvers: {
    completeAttempt: ApprovalSubjectResolver;
    cancelAttempt: ApprovalSubjectResolver;
    cancelHeldCart: ApprovalSubjectResolver;
    cancelHeldCarts: ApprovalSubjectResolver;
  };
}

/**
 * The recovery kinds' approval resolvers, bound once the recovery service exists (`ref.current`):
 * the wiring in `index.ts` spreads this, so a new recovery kind adds no line there (RT-893 ratchet).
 */
export function recoveryApprovalResolvers(ref: {
  readonly current: Pick<ManagerRecovery, 'resolvers'> | null;
}): Record<
  | 'recovery.complete_attempt'
  | 'recovery.cancel_attempt'
  | 'recovery.cancel_held_cart'
  | 'recovery.cancel_held_carts',
  ApprovalSubjectResolver
> {
  return {
    'recovery.complete_attempt': (input) => ref.current?.resolvers.completeAttempt(input) ?? null,
    'recovery.cancel_attempt': (input) => ref.current?.resolvers.cancelAttempt(input) ?? null,
    'recovery.cancel_held_cart': (input) => ref.current?.resolvers.cancelHeldCart(input) ?? null,
    'recovery.cancel_held_carts': (input) => ref.current?.resolvers.cancelHeldCarts(input) ?? null,
  };
}

type Get<T> = { get(...params: unknown[]): T | undefined };

class RecoveryRefused extends Error {
  constructor(readonly reason: RecoveryRefusalReason) {
    super(reason);
    this.name = 'RecoveryRefused';
  }
}

const refused = (reason: RecoveryRefusalReason): RecoveryRefusal => ({ kind: 'refused', reason });

/** The input an MA-2 subject resolver receives. */
interface SubjectInput {
  subjectRef: string;
  session: OperatorSessionRecord;
}

function admissionRefusal(session: OperatorSessionRecord | null): RecoveryRefusalReason | null {
  if (session === null) return 'no_session';
  if (session.lock_state === 'locked') return 'session_locked';
  const isManager = session.role === 'manager' || session.role === 'admin';
  return isManager ? null : 'role_mismatch';
}

/** §5.2: live cash or card tender needs its confirmation before anything is spent. */
function confirmationMissing(
  liveTypes: ReadonlySet<string>,
  req: RecoveryCancelAttemptRequest,
): boolean {
  const cashUnconfirmed = liveTypes.has('cash') && req.cash_returned_confirmed !== true;
  const cardUnconfirmed =
    liveTypes.has('external_card_terminal') && req.card_void_confirmed_on_terminal !== true;
  return cashUnconfirmed || cardUnconfirmed;
}

type CartCancellation = Parameters<CartStore['cancelCartAndOutbox']>;

/**
 * The cart write of a manager cancel: `manager_cancelled_held` for a draft,
 * `manager_voided_post_handoff` for a handed-off cart. The original operator
 * acts; the manager is the attribution.
 */
function heldCancellation(
  row: HeldRow,
  session: OperatorSessionRecord,
  stamp: { approval_id: string; at: string; action_id: string },
): CartCancellation {
  const frozen = row.state === 'frozen_handed_off';
  const { approval_id, at, action_id } = stamp;
  return [
    {
      cart_id: row.cart_id,
      cancelled_at: at,
      cancellation_reason: frozen ? 'manager_voided_post_handoff' : 'manager_cancelled_held',
      last_action_id: action_id,
      updated_at: at,
    },
    {
      action_id,
      cart_id: row.cart_id,
      line_id: null,
      action_kind: frozen ? 'cart.cancel.post_handoff' : 'cart.void',
      acting_operator_id: row.owning_operator_id,
      attribution_operator_id: session.operator_id,
      operator_session_id: row.operator_session_id,
      payload_json: JSON.stringify({ cart_id: row.cart_id, approval_id, recovery: true }),
      applied_at: at,
    },
  ];
}

/** RT-1563: how long a prepared batch stays valid, and how many may be open at once. */
const BATCH_TTL_MS = 10 * 60 * 1000;
const BATCH_MAX_OPEN = 8;

/** One cart of a batch snapshot: the version it was read at, which the approval binds. */
interface BatchCart {
  cart_id: string;
  version: string;
  total_minor: number;
}

/** A batch snapshot, kept in main only; the renderer holds just its reference. */
interface Batch {
  session_id: string;
  created_ms: number;
  carts: BatchCart[];
  /** The sum of the carts, checked (`Number.isSafeInteger`) when the snapshot was taken. */
  total_minor: number;
}

/** The sum of the carts' totals, or null when any amount or the running total is not a safe integer. */
function checkedTotal(carts: readonly BatchCart[]): number | null {
  let total = 0;
  for (const cart of carts) {
    if (!Number.isSafeInteger(cart.total_minor) || cart.total_minor < 0) return null;
    total += cart.total_minor;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

/** RT-1563: only a PARKED draft joins a bulk cancel; a handed-off cart stays one by one. */
const isParkedDraft = (row: HeldRow): boolean => row.parked === 1 && row.state === 'editing';

export function createManagerRecovery(deps: ManagerRecoveryDeps): ManagerRecovery {
  const { db } = deps;
  const {
    setAsideRows,
    stuckRow,
    liveLines,
    heldRows,
    stuckView,
    setAsideView,
    heldView,
    attemptVersion,
  } = createRecoveryReads(db);
  const now = (): string => (deps.clock?.() ?? new Date()).toISOString();
  let busy = false;
  /** RT-1563: the open bulk-cancel snapshots, by batch reference. */
  const batches = new Map<string, Batch>();

  /** A live, unlocked manager / admin session on a paired terminal. */
  function manager(): Admitted | RecoveryRefusal {
    const session = deps.getSession();
    const reason = admissionRefusal(session);
    if (reason !== null || session === null) return refused(reason ?? 'no_session');
    const terminal_id = deps.resolveTerminalId();
    if (terminal_id === null) return refused('no_session');
    return { session, terminal_id };
  }

  /** The terminal named on a resolver call, for the session asking. */
  function admittedFor(session: OperatorSessionRecord): Admitted | null {
    const terminal_id = deps.resolveTerminalId();
    return terminal_id === null ? null : { session, terminal_id };
  }

  /**
   * A held cart of another session, or null. RT-837 (owner decision): the
   * manager's own held cart from an earlier session is cancellable too — a
   * manager cancels their own held sale normally. Held carts only: a stuck
   * payment of one's own is still not recoverable from a new session.
   */
  function heldCartOfOtherSession(at: Admitted, cart_id: string): HeldRow | null {
    return heldRows(at, cart_id)[0] ?? null;
  }

  // ── Approval subjects (MA-2 resolvers) ──────────────────────────────────

  /** The stuck attempt named by `subjectRef`, if it is another operator's. */
  function othersStuckAttempt(input: SubjectInput): StuckRow | null {
    const at = admittedFor(input.session);
    const row = at === null ? undefined : stuckRow(at);
    if (row?.payment_attempt_id !== input.subjectRef) return null;
    return row.acting_operator_id === input.session.operator_id ? null : row;
  }

  /** RTV-116: the set-aside sale named by `subjectRef`, if it is another operator's. */
  function othersSetAsideSale(input: SubjectInput): StuckRow | null {
    const at = admittedFor(input.session);
    const row = at === null ? undefined : setAsideRows(at, input.subjectRef)[0];
    if (row === undefined) return null;
    return row.acting_operator_id === input.session.operator_id ? null : row;
  }

  function attemptSubject(
    row: StuckRow | null,
    amount: (row: StuckRow) => number,
  ): ApprovalSubject | null {
    if (row === null) return null;
    return {
      version: attemptVersion(row),
      amountMinor: amount(row),
      requesterOperatorId: row.acting_operator_id,
    };
  }

  const liveTotal = (row: StuckRow): number =>
    liveLines(row).reduce((n, l) => n + l.amount_applied_minor, 0);

  function cartSubject(input: SubjectInput): ApprovalSubject | null {
    const at = admittedFor(input.session);
    const row = at === null ? null : heldCartOfOtherSession(at, input.subjectRef);
    if (row === null) return null;
    return {
      version: cartVersion(row),
      amountMinor: row.cart_subtotal_minor,
      requesterOperatorId: row.owning_operator_id,
    };
  }

  /** What an approval of this cart binds: it changes when the cart does (an edit, a resume). */
  const cartVersion = (row: HeldRow): string => `cart:${row.last_action_id ?? row.updated_at}`;

  /** An open (unexpired) batch of THIS session, or null. An expired one is dropped. */
  function openBatch(session: OperatorSessionRecord, batch_id: string): Batch | null {
    const batch = batches.get(batch_id);
    if (batch === undefined) return null;
    if (Date.parse(now()) - batch.created_ms > BATCH_TTL_MS) {
      batches.delete(batch_id);
      return null;
    }
    return batch.session_id === session.id ? batch : null;
  }

  /**
   * RT-1563: the approval subject of a batch: a digest of every cart and the version it was
   * snapshotted at, and their total. The snapshot never changes, so the subject read when the PIN is
   * entered and the one read when the approval is consumed are the same; the renderer cannot swap a
   * cart in between. No `requesterOperatorId`: the batch spans several owners, so the manager is the
   * requester (the per-sale audit rows keep each original operator).
   */
  function batchSubject(input: SubjectInput): ApprovalSubject | null {
    const batch = openBatch(input.session, input.subjectRef);
    if (batch === null || admittedFor(input.session) === null) return null;
    const lines = [...batch.carts]
      .sort((a, b) => (a.cart_id < b.cart_id ? -1 : 1))
      .map((c) => `${c.cart_id}|${c.version}`);
    return {
      version: `batch:${createHash('sha256').update(lines.join('\n')).digest('hex')}`,
      amountMinor: batch.total_minor,
    };
  }

  const resolvers = {
    completeAttempt: (input: SubjectInput) =>
      attemptSubject(othersStuckAttempt(input), (row) => row.envelope_subtotal_minor),
    cancelAttempt: (input: SubjectInput) =>
      attemptSubject(othersStuckAttempt(input) ?? othersSetAsideSale(input), liveTotal),
    cancelHeldCart: (input: SubjectInput) => cartSubject(input),
    cancelHeldCarts: (input: SubjectInput) => batchSubject(input),
  };

  // ── Shared steps ─────────────────────────────────────────────────────────

  function audit(input: {
    category:
      | 'payment.recovery_completed'
      | 'payment.recovery_cancelled'
      | 'payment.set_aside_closed'
      | 'cart.held_cancelled_by_manager';
    scope: { tenant_id: string; branch_id: string; terminal_id: string };
    original_operator_id: string;
    session: OperatorSessionRecord;
    approver_user_id: string;
    payload: Record<string, unknown>;
    /** RT-1563: rethrow a failed write, so the caller's transaction rolls back (bulk cancel). */
    strict?: boolean;
  }): void {
    try {
      deps.auditEmitter.emit({
        event_id: randomUUID(),
        tenant_id: input.scope.tenant_id,
        branch_id: input.scope.branch_id,
        originating_terminal_id: input.scope.terminal_id,
        acting_operator_id: input.original_operator_id,
        session_id: input.session.id,
        shift_id: null,
        action_category: input.category,
        created_at: now(),
        approving_supervisor_id: input.approver_user_id,
        payload: input.payload,
      });
    } catch (err) {
      if (input.strict === true) throw err;
      deps.logger?.error({ err, category: input.category }, 'recovery.audit_failed');
    }
  }

  /** Consume the attempt approval; the caller holds the transaction it commits in. */
  function consumeForAttempt(
    kind: 'recovery.complete_attempt' | 'recovery.cancel_attempt',
    req: { payment_attempt_id: string; approval_id: string },
    session: OperatorSessionRecord,
  ): string {
    const input = { subjectRef: req.payment_attempt_id, session };
    const subject =
      kind === 'recovery.complete_attempt'
        ? resolvers.completeAttempt(input)
        : resolvers.cancelAttempt(input);
    if (subject === null) throw new RecoveryRefused('not_found');
    const outcome = deps.approvals.consume({
      approvalId: req.approval_id,
      actionKind: kind,
      subjectRef: req.payment_attempt_id,
      subject,
      session,
    });
    if (outcome.kind === 'refused') throw new RecoveryRefused(outcome.reason);
    return outcome.approverUserId;
  }

  /** The attempt's own session id (M5), the manager as the acting operator. */
  function scopeFor(row: StuckRow, session: OperatorSessionRecord): OperatorSessionForPayments {
    return {
      role: session.role,
      operator_id: session.operator_id,
      operator_session_id: row.operator_session_id,
      tenant_id: row.tenant_id,
      branch_id: row.branch_id,
      terminal_id: row.terminal_id,
      display_name: session.display_name,
    };
  }

  async function finishRecovery(session: OperatorSessionRecord, row: StuckRow): Promise<void> {
    if (session.recovery_of !== row.payment_attempt_id) return;
    try {
      await deps.endRecoverySession();
    } catch (err) {
      deps.logger?.error({ err }, 'recovery.end_session_failed');
    }
  }

  /** A refusal thrown inside becomes the answer; anything else is logged. */
  function refusalOf(err: unknown, logAs: string): RecoveryRefusal {
    if (err instanceof RecoveryRefused) return refused(err.reason);
    deps.logger?.error({ err }, logAs);
    return refused('recovery_unavailable');
  }

  /** One recovery action at a time. */
  async function guarded<T>(run: () => Promise<T>): Promise<T | RecoveryRefusal> {
    if (busy) return refused('recovery_unavailable');
    busy = true;
    try {
      return await run();
    } catch (err) {
      return refusalOf(err, 'recovery.failed');
    } finally {
      busy = false;
    }
  }

  function stuckFor(req: {
    payment_attempt_id: string;
  }): { session: OperatorSessionRecord; row: StuckRow } | RecoveryRefusal {
    const admitted = manager();
    if ('kind' in admitted) return admitted;
    const row = stuckRow(admitted);
    if (row?.payment_attempt_id !== req.payment_attempt_id) return refused('not_found');
    return { session: admitted.session, row };
  }

  /** What `cancelAttempt` may name: the stuck attempt, or (RTV-116) a set-aside sale. */
  function cancellableFor(req: {
    payment_attempt_id: string;
  }): { session: OperatorSessionRecord; row: StuckRow } | RecoveryRefusal {
    const admitted = manager();
    if ('kind' in admitted) return admitted;
    const setAside = setAsideRows(admitted, req.payment_attempt_id)[0];
    return setAside === undefined ? stuckFor(req) : { session: admitted.session, row: setAside };
  }

  /** Collect the remaining cash, if any; the change due, or a refusal. */
  async function collectRemaining(
    row: StuckRow,
    session: OperatorSessionRecord,
    req: RecoveryCompleteAttemptRequest,
    remaining_minor: number,
  ): Promise<number | RecoveryRefusal> {
    if (remaining_minor === 0) return 0;
    const applied = await deps.payments.apply(scopeFor(row, session), {
      payment_attempt_id: row.payment_attempt_id,
      tender_type: 'cash',
      amount_applied_minor: req.cash_received_minor ?? 0,
      idempotency_key: `${req.approval_id}:apply`,
    });
    if (applied.kind !== 'ok') return refused('payment_refused');
    return applied.change_due_minor ?? 0;
  }

  async function completeStuck(
    row: StuckRow,
    session: OperatorSessionRecord,
    req: RecoveryCompleteAttemptRequest,
  ): Promise<RecoveryCompleteAttemptResponse> {
    const live = liveLines(row);
    // RTV-116: only its operator records an uncertain charge; nothing else completes the sale.
    if (heldCardLine(live) !== undefined) return refused('payment_refused');
    // RTV-102: the settle would refuse, so the approval is not spent and no cash is taken.
    if (vouchersBlockSettle(live)) return refused('payment_refused');
    const { remaining_minor } = stuckView(row);
    const cash = req.cash_received_minor ?? 0;
    if (remaining_minor > 0 && cash < remaining_minor) return refused('cash_insufficient');
    const approver = db.transaction(() =>
      consumeForAttempt('recovery.complete_attempt', req, session),
    )();
    const change = await collectRemaining(row, session, req, remaining_minor);
    if (typeof change !== 'number') return change;
    const confirmed = await deps.payments.confirm(scopeFor(row, session), {
      payment_attempt_id: row.payment_attempt_id,
      idempotency_key: `${req.approval_id}:confirm`,
    });
    if (confirmed.kind !== 'ok') return refused('payment_refused');
    audit({
      category: 'payment.recovery_completed',
      scope: row,
      original_operator_id: row.acting_operator_id,
      session,
      approver_user_id: approver,
      payload: {
        payment_attempt_id: row.payment_attempt_id,
        cart_id: row.envelope_cart_id,
        approval_id: req.approval_id,
      },
    });
    await finishRecovery(session, row);
    return { kind: 'completed', change_due_minor: change };
  }

  async function cancelStuck(
    row: StuckRow,
    session: OperatorSessionRecord,
    req: RecoveryCancelAttemptRequest,
  ): Promise<RecoveryCancelAttemptResponse> {
    const live = liveLines(row);
    const liveTypes = new Set<string>(live.map((l) => l.tender_type));
    if (confirmationMissing(liveTypes, req)) return refused('confirmation_required');
    if (heldCardLine(live) !== undefined) {
      db.transaction(() => {
        closeUncertainInTransaction(row, session, req);
      })();
      deps.releaseVouchers?.();
      await finishRecovery(session, row);
      return { kind: 'cancelled' };
    }
    const approver = db.transaction(() =>
      consumeForAttempt('recovery.cancel_attempt', req, session),
    )();
    const cancelled = await deps.payments.cancel(scopeFor(row, session), {
      payment_attempt_id: row.payment_attempt_id,
      idempotency_key: `${req.approval_id}:cancel`,
    });
    if (cancelled.kind !== 'ok') return refused('payment_refused');
    auditRecoveryCancelled(row, session, req, approver);
    await finishRecovery(session, row);
    return { kind: 'cancelled' };
  }

  /** Centrally uploaded and strictly validated there: this payload gains no key. */
  function auditRecoveryCancelled(
    row: StuckRow,
    session: OperatorSessionRecord,
    req: RecoveryCancelAttemptRequest,
    approver_user_id: string,
    strict = false,
  ): void {
    audit({
      category: 'payment.recovery_cancelled',
      scope: row,
      original_operator_id: row.acting_operator_id,
      session,
      approver_user_id,
      payload: {
        payment_attempt_id: row.payment_attempt_id,
        cart_id: row.envelope_cart_id,
        approval_id: req.approval_id,
        cash_returned_confirmed: req.cash_returned_confirmed === true,
        card_void_confirmed_on_terminal: req.card_void_confirmed_on_terminal === true,
      },
      strict,
    });
  }

  /**
   * RTV-116 — a sale with an unrecorded card charge is closed whole: approval, payment, cart and
   * audit rows commit together, or none of them (a throw rolls back the approval too). The cart is
   * voided, not handed back for payment: the goods are rung up again if the customer still wants
   * them.
   */
  function closeUncertainInTransaction(
    row: StuckRow,
    session: OperatorSessionRecord,
    req: RecoveryCancelAttemptRequest,
  ): void {
    const approver = consumeForAttempt('recovery.cancel_attempt', req, session);
    const at = now();
    const uncertain_card_minor = deps.closeUncertainSale({
      payment_attempt_id: row.payment_attempt_id,
      closed_at: at,
      action_id: `${req.approval_id}:cancel`,
      session_id: session.id,
    });
    auditRecoveryCancelled(row, session, req, approver, true);
    audit({
      category: 'payment.set_aside_closed',
      scope: row,
      original_operator_id: row.acting_operator_id,
      session,
      approver_user_id: approver,
      payload: {
        payment_attempt_id: row.payment_attempt_id,
        cart_id: row.envelope_cart_id,
        uncertain_card_minor,
      },
      strict: true,
    });
    const cart = cartOfAttempt(row);
    const stamp = { approval_id: req.approval_id, at, action_id: randomUUID() };
    deps.cartStore.cancelCartAndOutbox(...heldCancellation(cart, session, stamp));
    audit({
      category: 'cart.held_cancelled_by_manager',
      scope: cart,
      original_operator_id: cart.owning_operator_id,
      session,
      approver_user_id: approver,
      payload: {
        cart_id: cart.cart_id,
        approval_id: req.approval_id,
        kind: 'handed_off',
        parked: cart.parked === 1,
      },
      strict: true,
    });
  }

  /** The handed-off cart of an attempt; its absence rolls the close back. */
  function cartOfAttempt(row: StuckRow): HeldRow {
    const cart = (
      db.prepare(
        `SELECT cart_id, tenant_id, branch_id, terminal_id, owning_operator_id,
                operator_session_id, state, cart_subtotal_minor, last_action_id, updated_at,
                parked_at IS NOT NULL AS parked
           FROM carts WHERE cart_id = ? AND state = 'frozen_handed_off'`,
      ) as Get<HeldRow>
    ).get(row.envelope_cart_id);
    if (cart === undefined) throw new RecoveryRefused('not_found');
    return cart;
  }

  /** The cancel and its approval commit together, inside the caller's transaction. */
  function cancelHeldInTransaction(
    row: HeldRow,
    session: OperatorSessionRecord,
    req: RecoveryCancelHeldCartRequest,
  ): void {
    const subject = cartSubject({ subjectRef: req.cart_id, session });
    if (subject === null) throw new RecoveryRefused('not_found');
    const consumed = deps.approvals.consume({
      approvalId: req.approval_id,
      actionKind: 'recovery.cancel_held_cart',
      subjectRef: req.cart_id,
      subject,
      session,
    });
    if (consumed.kind === 'refused') throw new RecoveryRefused(consumed.reason);
    const stamp = { approval_id: req.approval_id, at: now(), action_id: randomUUID() };
    deps.cartStore.cancelCartAndOutbox(...heldCancellation(row, session, stamp));
    audit({
      category: 'cart.held_cancelled_by_manager',
      scope: row,
      original_operator_id: row.owning_operator_id,
      session,
      approver_user_id: consumed.approverUserId,
      payload: {
        cart_id: row.cart_id,
        approval_id: req.approval_id,
        kind: row.state === 'frozen_handed_off' ? 'handed_off' : 'draft',
        parked: row.parked === 1,
      },
    });
  }

  /**
   * RT-1563: the approval and every cancel commit together. A cart that changed or left parking
   * since the snapshot is skipped and reported, never cancelled; any other failure rolls the whole
   * batch back, the approval included. The audit rows are written after the last cancel, so a
   * failure part-way leaves no audit row for a sale that was rolled back, and a failed audit write
   * rolls the cancels back too (`strict`): a bulk cancel never commits without its audit rows.
   */
  function cancelBatchInTransaction(
    batch: Batch,
    at: Admitted,
    req: RecoveryCancelHeldCartsRequest,
    cancelled: string[],
    skipped: RecoveryBatchSkipped[],
  ): void {
    const { session } = at;
    const subject = batchSubject({ subjectRef: req.batch_id, session });
    if (subject === null) throw new RecoveryRefused('not_found');
    const consumed = deps.approvals.consume({
      approvalId: req.approval_id,
      actionKind: 'recovery.cancel_held_carts',
      subjectRef: req.batch_id,
      subject,
      session,
    });
    if (consumed.kind === 'refused') throw new RecoveryRefused(consumed.reason);
    const done: HeldRow[] = [];
    for (const snap of batch.carts) {
      const row = heldCartOfOtherSession(at, snap.cart_id);
      if (row === null) {
        skipped.push({ cart_id: snap.cart_id, reason: 'no_longer_held' });
      } else if (!isParkedDraft(row) || cartVersion(row) !== snap.version) {
        skipped.push({ cart_id: snap.cart_id, reason: 'changed' });
      } else {
        const stamp = { approval_id: req.approval_id, at: now(), action_id: randomUUID() };
        deps.cartStore.cancelCartAndOutbox(...heldCancellation(row, session, stamp));
        done.push(row);
        cancelled.push(snap.cart_id);
      }
    }
    for (const row of done) {
      audit({
        category: 'cart.held_cancelled_by_manager',
        scope: row,
        original_operator_id: row.owning_operator_id,
        session,
        approver_user_id: consumed.approverUserId,
        payload: {
          cart_id: row.cart_id,
          approval_id: req.approval_id,
          kind: 'draft',
          parked: true,
        },
        strict: true,
      });
    }
  }

  return {
    resolvers,

    listHeld() {
      const admitted = manager();
      if ('kind' in admitted) return admitted;
      const stuck = stuckRow(admitted);
      return {
        kind: 'held',
        recovery_mode: admitted.session.recovery_of !== undefined,
        stuck: stuck === undefined ? null : stuckView(stuck),
        held: heldRows(admitted).map((row) => heldView(row, admitted.session)),
        set_aside: setAsideRows(admitted).map((row) => setAsideView(row, admitted.session)),
      };
    },

    completeAttempt(req) {
      return guarded(async () => {
        const found = stuckFor(req);
        return 'kind' in found ? found : completeStuck(found.row, found.session, req);
      });
    },

    cancelAttempt(req) {
      return guarded(async () => {
        const found = cancellableFor(req);
        return 'kind' in found ? found : cancelStuck(found.row, found.session, req);
      });
    },

    cancelHeldCart(req) {
      const admitted = manager();
      if ('kind' in admitted) return admitted;
      const row = heldCartOfOtherSession(admitted, req.cart_id);
      if (row === null) return refused('not_found');
      try {
        db.transaction(() => {
          cancelHeldInTransaction(row, admitted.session, req);
        })();
      } catch (err) {
        return refusalOf(err, 'recovery.cancel_held_cart_failed');
      }
      return { kind: 'cancelled' };
    },

    prepareCancelHeldCarts(req) {
      const admitted = manager();
      if ('kind' in admitted) return admitted;
      const seen = new Set<string>();
      const carts: BatchCart[] = [];
      const excluded: string[] = [];
      for (const cart_id of req.cart_ids) {
        if (seen.has(cart_id)) continue;
        seen.add(cart_id);
        const row = heldCartOfOtherSession(admitted, cart_id);
        if (row !== null && isParkedDraft(row)) {
          carts.push({ cart_id, version: cartVersion(row), total_minor: row.cart_subtotal_minor });
        } else excluded.push(cart_id);
      }
      if (carts.length === 0) return refused('not_found');
      // Money is integer minor units, safe-integer guarded: an unsafe total makes no batch (an
      // approval is bound to this total, so it must be exact).
      const total = checkedTotal(carts);
      if (total === null) return refused('invalid_input');
      for (const [id] of batches) if (openBatch(admitted.session, id) === null) batches.delete(id);
      while (batches.size >= BATCH_MAX_OPEN) {
        const oldest = batches.keys().next();
        if (oldest.done === true) break;
        batches.delete(oldest.value);
      }
      const batch_id = randomUUID();
      batches.set(batch_id, {
        session_id: admitted.session.id,
        created_ms: Date.parse(now()),
        carts,
        total_minor: total,
      });
      return {
        kind: 'prepared',
        batch_id,
        count: carts.length,
        total_minor: total,
        excluded_cart_ids: excluded,
      };
    },

    cancelHeldCarts(req) {
      const admitted = manager();
      if ('kind' in admitted) return admitted;
      const batch = openBatch(admitted.session, req.batch_id);
      if (batch === null) return refused('not_found');
      const cancelled: string[] = [];
      const skipped: RecoveryBatchSkipped[] = [];
      try {
        db.transaction(() => {
          cancelBatchInTransaction(batch, admitted, req, cancelled, skipped);
        })();
      } catch (err) {
        return refusalOf(err, 'recovery.cancel_held_carts_failed');
      }
      batches.delete(req.batch_id);
      return { kind: 'cancelled_batch', cancelled_cart_ids: cancelled, skipped };
    },
  };
}
