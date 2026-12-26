/**
 * RTV-116 (design 32 §4.4 to §4.6) — a sale whose card charge the till could not record is set
 * aside, so the till serves the next customer while the sale keeps its warning.
 *
 * Setting aside records, cancels and settles nothing. It marks two rows together:
 *   • `payment_attempts.set_aside_at` — the attempt stays `started` but no longer takes the
 *     terminal's one open-payment slot (migration 0082);
 *   • `carts.parked_at` — every reader of the session's open sale already skips a parked cart.
 *
 * It ends in one of three ways: its operator opens it again and records the same charge, a manager
 * closes it (`uncertain-sale-closer.ts`), or it stays, across restarts and sessions.
 *
 * Everything here is local and synchronous; nothing calls a backend.
 */
import { randomUUID } from 'node:crypto';

import type { ActionCategory, AuditEvent } from '../../shared/audit/event-shape.js';
import type {
  ExternalMethod,
  PaymentsListSetAsideResponse,
  PaymentsResumeSetAsideResponse,
  PaymentsSetAsideResponse,
  RefusalReason,
  SetAsideSaleView,
} from '../../shared/payments/types.js';
import type { DatabaseHandle } from '../db/client.js';
import {
  requireOperatorSession,
  type OperatorSessionForPayments,
} from './require-operator-session.js';

export interface UncertainCardSalesDeps {
  db: DatabaseHandle;
  auditEmitter: { emit(event: AuditEvent): void };
  clock?: () => Date;
  /** A unit the cashier added still waits for a price check (RTV-20): its sale is open, unwritten. */
  unitsWaiting?: () => boolean;
}

export interface UncertainCardSales {
  /** The session's own open sale, when it holds an unrecorded card charge. Idempotent. */
  setAside(
    session: OperatorSessionForPayments | null,
    payment_attempt_id: string,
  ): PaymentsSetAsideResponse;
  /** The operator's own set-aside sale, from any later session, once no other sale is open. */
  resume(
    session: OperatorSessionForPayments | null,
    payment_attempt_id: string,
  ): PaymentsResumeSetAsideResponse;
  /** The operator's own set-aside sales on this terminal. */
  list(session: OperatorSessionForPayments | null): PaymentsListSetAsideResponse;
  /**
   * Somebody else signs in while the sale is open: set it aside, so an uncertain charge never locks
   * the till. False when the attempt holds no unrecorded charge (the ordinary rules then apply).
   */
  setAsideForSignIn(payment_attempt_id: string, signing_in_operator_id: string): boolean;
}

interface SaleRow {
  payment_attempt_id: string;
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  acting_operator_id: string;
  operator_session_id: string;
  envelope_cart_id: string;
  state: 'started' | 'settled' | 'cancelled' | 'failed' | 'force_failed';
  set_aside_at: string | null;
  uncertain_card_minor: number | null;
}

type Get<T> = { get(...params: unknown[]): T | undefined };
type All<T> = { all(...params: unknown[]): T[] };
type Run = { run(...params: unknown[]): { changes: number } };

const ROLES = ['cashier', 'manager', 'admin'] as const;

const held = (column: 'amount_applied_minor' | 'external_method'): string =>
  `(SELECT l.${column} FROM payment_tender_lines l
    WHERE l.payment_attempt_id = a.payment_attempt_id
      AND l.tender_type = 'external_card_terminal' AND l.state = 'applying' LIMIT 1)`;
const HELD_AMOUNT = held('amount_applied_minor');
/** RTV-170 — NULL when the held charge was the card machine's. */
const HELD_METHOD = held('external_method');

const refused = (reason: RefusalReason): { kind: 'refused'; reason: RefusalReason } => ({
  kind: 'refused',
  reason,
});

/** A write that must touch exactly one row; anything else rolls the transaction back. */
function expectOne(changes: number, what: string): void {
  if (changes !== 1)
    throw new Error(`uncertain-card-sales: ${what} touched ${String(changes)} rows`);
}

const find = (db: DatabaseHandle, payment_attempt_id: string): SaleRow | undefined =>
  (
    db.prepare(
      `SELECT a.payment_attempt_id, a.tenant_id, a.branch_id, a.terminal_id,
              a.acting_operator_id, a.operator_session_id, a.envelope_cart_id, a.state,
              a.set_aside_at, ${HELD_AMOUNT} AS uncertain_card_minor
         FROM payment_attempts a WHERE a.payment_attempt_id = ?`,
    ) as Get<SaleRow>
  ).get(payment_attempt_id);

/** Another sale is in progress: an open payment on the terminal, or this session's cart. */
function otherSaleOpen(db: DatabaseHandle, session: OperatorSessionForPayments): boolean {
  const hit = (
    db.prepare(
      `SELECT 1 AS hit
        WHERE EXISTS (SELECT 1 FROM payment_attempts a
                       WHERE a.terminal_id = ? AND a.state = 'started' AND a.set_aside_at IS NULL)
           OR EXISTS (SELECT 1 FROM carts c
                       WHERE c.operator_session_id = ? AND c.parked_at IS NULL
                         AND c.state <> 'cancelled'
                         AND NOT EXISTS (SELECT 1 FROM payment_attempts s
                                          WHERE s.envelope_cart_id = c.cart_id
                                            AND s.state = 'settled')
                         AND EXISTS (SELECT 1 FROM cart_lines l
                                      WHERE l.cart_id = c.cart_id AND l.removed_at IS NULL))`,
    ) as Get<{ hit: 1 }>
  ).get(session.terminal_id, session.operator_session_id);
  return hit !== undefined;
}

/** The sale named, if it is this operator's own on this terminal and still open. */
function ownSale(
  db: DatabaseHandle,
  session: OperatorSessionForPayments,
  payment_attempt_id: string,
): SaleRow | RefusalReason {
  const row = find(db, payment_attempt_id);
  if (row === undefined) return 'attempt_terminal';
  if (
    row.tenant_id !== session.tenant_id ||
    row.branch_id !== session.branch_id ||
    row.terminal_id !== session.terminal_id
  ) {
    return 'tenant_isolation';
  }
  if (row.acting_operator_id !== session.operator_id) return 'wrong_owner';
  return row.state === 'started' ? row : 'attempt_terminal';
}

/** The operator's own set-aside sales on this terminal, newest first. */
function ownSales(db: DatabaseHandle, session: OperatorSessionForPayments): SetAsideSaleView[] {
  return (
    db.prepare(
      `SELECT a.payment_attempt_id, a.envelope_subtotal_minor AS total_minor, a.set_aside_at,
              (SELECT COUNT(*) FROM cart_lines l
                WHERE l.cart_id = a.envelope_cart_id AND l.removed_at IS NULL) AS line_count,
              COALESCE(${HELD_AMOUNT}, 0) AS uncertain_card_minor,
              ${HELD_METHOD} AS uncertain_method
         FROM payment_attempts a
        WHERE a.tenant_id = ? AND a.branch_id = ? AND a.terminal_id = ?
          AND a.acting_operator_id = ? AND a.state = 'started' AND a.set_aside_at IS NOT NULL
        ORDER BY a.set_aside_at DESC, a.rowid DESC`,
    ) as All<
      Omit<SetAsideSaleView, 'uncertain_method'> & { uncertain_method: ExternalMethod | null }
    >
  )
    .all(session.tenant_id, session.branch_id, session.terminal_id, session.operator_id)
    .map(({ uncertain_method, ...sale }) =>
      uncertain_method === null ? sale : { ...sale, uncertain_method },
    );
}

export function createUncertainCardSales(deps: UncertainCardSalesDeps): UncertainCardSales {
  const { db, auditEmitter } = deps;
  const now = (): string => (deps.clock?.() ?? new Date()).toISOString();

  function audit(
    row: SaleRow,
    action_category: ActionCategory,
    actor: { operator_id: string; session_id: string | null },
    payload: Record<string, unknown>,
  ): void {
    auditEmitter.emit({
      event_id: randomUUID(),
      tenant_id: row.tenant_id,
      branch_id: row.branch_id,
      originating_terminal_id: row.terminal_id,
      acting_operator_id: actor.operator_id,
      session_id: actor.session_id,
      shift_id: null,
      action_category,
      created_at: now(),
      approving_supervisor_id: null,
      payload: {
        payment_attempt_id: row.payment_attempt_id,
        cart_id: row.envelope_cart_id,
        ...payload,
      },
    });
  }

  /** Both marks and the audit row commit together. */
  function markSetAside(
    row: SaleRow,
    actor: { operator_id: string; session_id: string | null },
    cause: 'operator' | 'other_operator_sign_in',
  ): void {
    db.transaction(() => {
      const at = now();
      expectOne(
        (
          db.prepare(
            `UPDATE payment_attempts SET set_aside_at = ?
              WHERE payment_attempt_id = ? AND state = 'started' AND set_aside_at IS NULL`,
          ) as Run
        ).run(at, row.payment_attempt_id).changes,
        'attempt set aside',
      );
      expectOne(
        (
          db.prepare(
            `UPDATE carts SET parked_at = ?, updated_at = ?
              WHERE cart_id = ? AND state = 'frozen_handed_off' AND parked_at IS NULL`,
          ) as Run
        ).run(at, at, row.envelope_cart_id).changes,
        'cart set aside',
      );
      audit(row, 'payment.set_aside', actor, {
        uncertain_card_minor: row.uncertain_card_minor,
        cause,
      });
    })();
  }

  function reopen(row: SaleRow, session: OperatorSessionForPayments): void {
    db.transaction(() => {
      expectOne(
        (
          db.prepare(
            `UPDATE payment_attempts SET set_aside_at = NULL, operator_session_id = ?
              WHERE payment_attempt_id = ? AND state = 'started' AND set_aside_at IS NOT NULL`,
          ) as Run
        ).run(session.operator_session_id, row.payment_attempt_id).changes,
        'attempt opened again',
      );
      expectOne(
        (
          db.prepare(
            `UPDATE carts SET parked_at = NULL, operator_session_id = ?, updated_at = ?
              WHERE cart_id = ? AND state = 'frozen_handed_off' AND parked_at IS NOT NULL`,
          ) as Run
        ).run(session.operator_session_id, now(), row.envelope_cart_id).changes,
        'cart opened again',
      );
      audit(
        row,
        'payment.set_aside_resumed',
        { operator_id: session.operator_id, session_id: session.operator_session_id },
        {
          from_operator_session_id: row.operator_session_id,
          to_operator_session_id: session.operator_session_id,
        },
      );
    })();
  }

  return {
    setAside(current, payment_attempt_id) {
      const gate = requireOperatorSession({ session: current, allowedRoles: ROLES });
      if (gate.kind === 'refused') return gate;
      const row = ownSale(db, gate.session, payment_attempt_id);
      if (typeof row === 'string') return refused(row);
      if (row.set_aside_at !== null) return { kind: 'ok' };
      if (row.operator_session_id !== gate.session.operator_session_id) {
        return refused('wrong_owner');
      }
      // Only an unrecorded card charge is set aside; any other sale is finished or cancelled.
      if (row.uncertain_card_minor === null) return refused('invalid_input');
      const actor = {
        operator_id: gate.session.operator_id,
        session_id: gate.session.operator_session_id,
      };
      markSetAside(row, actor, 'operator');
      return { kind: 'ok' };
    },

    resume(current, payment_attempt_id) {
      const gate = requireOperatorSession({ session: current, allowedRoles: ROLES });
      if (gate.kind === 'refused') return gate;
      const row = ownSale(db, gate.session, payment_attempt_id);
      if (typeof row === 'string') return refused(row);
      if (row.set_aside_at === null) {
        // Already open: a repeated press in the same session gets the same answer.
        return row.operator_session_id === gate.session.operator_session_id
          ? { kind: 'ok', cart_id: row.envelope_cart_id }
          : refused('wrong_owner');
      }
      if (deps.unitsWaiting?.() === true || otherSaleOpen(db, gate.session)) {
        return refused('attempt_already_started_on_terminal');
      }
      reopen(row, gate.session);
      return { kind: 'ok', cart_id: row.envelope_cart_id };
    },

    list(current) {
      const gate = requireOperatorSession({ session: current, allowedRoles: ROLES });
      if (gate.kind === 'refused') return gate;
      return { kind: 'ok', sales: ownSales(db, gate.session) };
    },

    setAsideForSignIn(payment_attempt_id, signing_in_operator_id) {
      const row = find(db, payment_attempt_id);
      if (row?.state !== 'started' || row.uncertain_card_minor === null) return false;
      if (row.set_aside_at !== null) return true;
      // The new session does not exist yet: the audit row names the operator, not a session.
      markSetAside(
        row,
        { operator_id: signing_in_operator_id, session_id: null },
        'other_operator_sign_in',
      );
      return true;
    },
  };
}
