/**
 * What manager recovery reads: the open, set-aside and held sales of this terminal, and how the
 * recovery screen sees them. Reads only; `manager-recovery.ts` holds every decision and write.
 */
import type {
  RecoveryHeldCartView,
  RecoveryOutsidePayments,
  RecoverySetAsideView,
  RecoveryStuckAttemptView,
} from '../../shared/operator/recovery.js';
import type { ExternalMethod } from '../../shared/payments/types.js';
import type { DatabaseHandle } from '../db/client.js';
import type { OperatorSessionRecord } from '../operator/session-manager.js';
import { heldCardLine } from '../payments/held-card-line.js';
import type { PaymentTenderLineRow } from '../payments/repositories/payment-tender-lines.repository.js';

export interface StuckRow {
  payment_attempt_id: string;
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  acting_operator_id: string;
  operator_session_id: string;
  envelope_cart_id: string;
  envelope_subtotal_minor: number;
  started_at: string;
  last_action_id: string;
  set_aside_at: string | null;
}

export interface HeldRow {
  cart_id: string;
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  owning_operator_id: string;
  operator_session_id: string;
  state: string;
  cart_subtotal_minor: number;
  last_action_id: string | null;
  updated_at: string;
  parked: number;
}

interface LiveLine {
  tender_type: PaymentTenderLineRow['tender_type'];
  state: PaymentTenderLineRow['state'];
  amount_applied_minor: number;
  external_method: ExternalMethod | null;
  voucher_authority_redemption_id: string | null;
}

type Get<T> = { get(...params: unknown[]): T | undefined };
type All<T> = { all(...params: unknown[]): T[] };

const LIVE = `('applying', 'applied', 'reversal_pending')`;

/** RTV-170 — the wallet and InstaPay payments among a sale's live lines; nothing when there are none. */
function outsidePayments(lines: readonly LiveLine[]): {
  outside_payments?: RecoveryOutsidePayments;
} {
  const outside = lines.filter((l) => l.tender_type === 'external_card_terminal');
  const methods = [...new Set(outside.flatMap((l) => l.external_method ?? []))];
  if (methods.length === 0) return {};
  return {
    outside_payments: { methods, with_card: outside.some((l) => l.external_method === null) },
  };
}

/** A manager / admin session on this paired terminal, as `manager()` admits it. */
export interface Admitted {
  session: OperatorSessionRecord;
  terminal_id: string;
}

const ATTEMPT_COLUMNS = `a.payment_attempt_id, a.tenant_id, a.branch_id, a.terminal_id,
              a.acting_operator_id, a.operator_session_id, a.envelope_cart_id,
              a.envelope_subtotal_minor, a.started_at, a.last_action_id, a.set_aside_at`;

export function createRecoveryReads(db: DatabaseHandle) {
  /** RTV-116: the terminal's set-aside sales, or the one named. */
  const setAsideRows = (at: Admitted, payment_attempt_id?: string): StuckRow[] =>
    (
      db.prepare(
        `SELECT ${ATTEMPT_COLUMNS} FROM payment_attempts a
          WHERE a.terminal_id = ? AND a.state = 'started' AND a.set_aside_at IS NOT NULL
            ${payment_attempt_id === undefined ? '' : 'AND a.payment_attempt_id = ?'}
          ORDER BY a.set_aside_at DESC, a.rowid DESC`,
      ) as All<StuckRow>
    ).all(at.terminal_id, ...(payment_attempt_id === undefined ? [] : [payment_attempt_id]));

  const stuckRow = (at: Admitted): StuckRow | undefined =>
    (
      db.prepare(
        `SELECT ${ATTEMPT_COLUMNS}
           FROM payment_attempts a
          WHERE a.terminal_id = ? AND a.state = 'started' AND a.set_aside_at IS NULL
            AND a.operator_session_id <> ?
            AND EXISTS (SELECT 1 FROM payment_tender_lines l
                         WHERE l.payment_attempt_id = a.payment_attempt_id AND l.state IN ${LIVE})
          LIMIT 1`,
      ) as Get<StuckRow>
    ).get(at.terminal_id, at.session.id);

  const liveLines = (row: Pick<StuckRow, 'payment_attempt_id'>): LiveLine[] =>
    (
      db.prepare(
        `SELECT tender_type, state, amount_applied_minor, external_method,
                voucher_authority_redemption_id
           FROM payment_tender_lines
          WHERE payment_attempt_id = ? AND state IN ${LIVE}`,
      ) as All<LiveLine>
    ).all(row.payment_attempt_id);

  const lineCount = (cart_id: string): number =>
    (
      db.prepare(
        `SELECT COUNT(*) AS n FROM cart_lines WHERE cart_id = ? AND removed_at IS NULL`,
      ) as Get<{ n: number }>
    ).get(cart_id)?.n ?? 0;

  /**
   * Held carts of OTHER sessions on this terminal (any owner): a draft, or a handed-off
   * cart whose sale is open (not settled, no open attempt, no force-failed
   * live tender). The stuck attempt's cart is listed as the stuck payment.
   */
  const heldRows = (at: Admitted, cart_id?: string): HeldRow[] =>
    (
      db.prepare(
        `SELECT c.cart_id, c.tenant_id, c.branch_id, c.terminal_id, c.owning_operator_id,
                c.operator_session_id, c.state, c.cart_subtotal_minor, c.last_action_id,
                c.updated_at, c.parked_at IS NOT NULL AS parked
           FROM carts c
          WHERE c.terminal_id = ? AND c.operator_session_id <> ?
            AND c.state IN ('editing', 'discount_pending_attribution', 'frozen_handed_off')
            ${cart_id === undefined ? '' : 'AND c.cart_id = ?'}
            AND NOT EXISTS (
              SELECT 1 FROM payment_attempts a
               WHERE a.envelope_cart_id = c.cart_id
                 AND (a.state IN ('settled', 'started')
                      OR (a.state = 'force_failed' AND EXISTS (
                            SELECT 1 FROM payment_tender_lines l
                             WHERE l.payment_attempt_id = a.payment_attempt_id
                               AND l.state IN ${LIVE}))))
          ORDER BY c.updated_at DESC, c.rowid DESC`,
      ) as All<HeldRow>
    ).all(at.terminal_id, at.session.id, ...(cart_id === undefined ? [] : [cart_id]));

  /**
   * What is on an open payment, an unrecorded card charge (RTV-116) apart from recorded money. A
   * voucher on its way back (RTV-102) pays nothing.
   */
  function tenderFacts(row: StuckRow) {
    const lines = liveLines(row);
    const held = heldCardLine(lines);
    const recorded = lines.filter((l) => l.state === 'applied');
    const sum = (type: LiveLine['tender_type']): number =>
      recorded.reduce((n, l) => (l.tender_type === type ? n + l.amount_applied_minor : n), 0);
    return {
      payment_attempt_id: row.payment_attempt_id,
      cart_id: row.envelope_cart_id,
      owning_operator_id: row.acting_operator_id,
      line_count: lineCount(row.envelope_cart_id),
      total_minor: row.envelope_subtotal_minor,
      uncertain_card_minor: held?.amount_applied_minor ?? 0,
      cash_minor: sum('cash'),
      card_minor: sum('external_card_terminal'),
      voucher_minor: sum('internal_voucher'),
      ...outsidePayments(lines),
    };
  }

  function stuckView(row: StuckRow): RecoveryStuckAttemptView {
    const facts = tenderFacts(row);
    const paid = facts.cash_minor + facts.card_minor + facts.voucher_minor;
    return {
      ...facts,
      remaining_minor: Math.max(0, row.envelope_subtotal_minor - paid),
      started_at: row.started_at,
    };
  }

  function setAsideView(row: StuckRow, session: OperatorSessionRecord): RecoverySetAsideView {
    return {
      ...tenderFacts(row),
      own: row.acting_operator_id === session.operator_id,
      set_aside_at: row.set_aside_at ?? row.started_at,
    };
  }

  function heldView(row: HeldRow, session: OperatorSessionRecord): RecoveryHeldCartView {
    return {
      cart_id: row.cart_id,
      owning_operator_id: row.owning_operator_id,
      kind: row.state === 'frozen_handed_off' ? 'handed_off' : 'draft',
      parked: row.parked === 1,
      own: row.owning_operator_id === session.operator_id,
      line_count: lineCount(row.cart_id),
      total_minor: row.cart_subtotal_minor,
      updated_at: row.updated_at,
    };
  }

  /**
   * The attempt as an approval sees it: its last attempt-level action and
   * every tender line's id, state and amount. A tender change does not touch
   * the attempt row, so the lines are part of the version.
   */
  function attemptVersion(row: StuckRow): string {
    const lines = (
      db.prepare(
        `SELECT tender_line_id, state, amount_applied_minor FROM payment_tender_lines
          WHERE payment_attempt_id = ? ORDER BY apply_order, tender_line_id`,
      ) as All<{ tender_line_id: string; state: string; amount_applied_minor: number }>
    ).all(row.payment_attempt_id);
    const tender = lines.map(
      (l) => `${l.tender_line_id}:${l.state}:${String(l.amount_applied_minor)}`,
    );
    return `attempt:${row.last_action_id}|${tender.join(',')}`;
  }

  return {
    setAsideRows,
    stuckRow,
    liveLines,
    heldRows,
    stuckView,
    setAsideView,
    heldView,
    attemptVersion,
  };
}
