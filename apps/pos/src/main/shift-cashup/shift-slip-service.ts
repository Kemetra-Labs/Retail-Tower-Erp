/**
 * RTV-155 — prints the shift slips from the stored shift facts of this terminal.
 *
 * The renderer only says which slip: never an amount, a name or the difference. A printer fault
 * answers `print_failed` and changes nothing: the shift fact is already committed.
 *
 * Original or copy, and whether the difference is printed, are decided here:
 *   • the slip of a close or a cash movement is an original until it has printed once in this run;
 *     «print the last shift slip» is always a copy;
 *   • the difference is printed only on the original of a close a manager approved on this till
 *     in this run, and only for whoever closed it: the one place the screen shows it.
 *
 * Names are not in the shift facts (`users.id` only). The closer's and approver's names are kept
 * the first time a close slip is asked for (0086), so a later copy still names them.
 */
import type { DatabaseHandle } from '../db/client.js';
import { printedBranchName } from '../receipt-details/printed-branch-name.js';
import type { PrintPipeline, RenderedReceipt } from '../receipts/print-pipeline.js';
import type {
  ShiftMovementReasonCode,
  ShiftSlipRequest,
  ShiftSlipResult,
} from '../../shared/shift-cashup/types.js';
import { renderCloseSlip, renderMovementSlip } from './shift-slip.js';

/** The signed-in operator: their scope, their `users.id` when known, and their name. */
interface ShiftSlipSession {
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  userIds: readonly string[];
  displayName: string;
}

export interface ShiftSlipServiceDeps {
  db: DatabaseHandle;
  printer: Pick<PrintPipeline, 'printRendered'>;
  session: () => ShiftSlipSession | null;
  isSessionLocked: () => boolean;
  now: () => string;
  logger?: { warn(payload: Record<string, unknown>, message: string): void };
}

export interface ShiftSlipService {
  /** A close a manager approved just now: its original slip carries the difference. */
  noteApprovedClose(shiftId: string): void;
  print(request: ShiftSlipRequest): Promise<ShiftSlipResult>;
}

interface CloseRow {
  shift_id: string;
  currency_code: string;
  opened_at: string;
  closed_at: string;
  opening_user_id: string;
  closing_user_id: string;
  close_kind: string;
  opening_float_minor: number;
  pay_in_total_minor: number;
  pay_out_total_minor: number;
  counted_cash_minor: number;
  variance_minor: number;
  variance_approved_by_user_id: string | null;
}

interface MovementRow {
  shift_id: string;
  currency_code: string;
  kind: 'pay_in' | 'pay_out';
  amount_minor: number;
  reason_code: ShiftMovementReasonCode;
  note: string | null;
  occurred_at: string;
  operator_user_id: string;
}

interface Names {
  cashier_name: string | null;
  approver_name: string | null;
}

type Run = { run(...params: unknown[]): unknown };

type One = (sql: string, ...params: unknown[]) => unknown;

/** RTV-166: the name is the store's saved one when the till has it. */
function tillHeader(
  db: DatabaseHandle,
  one: One,
): { branch_name: string | null; terminal_label: string | null } {
  const row = one(`SELECT terminal_label FROM terminal_assignment WHERE id = 1`) as
    | { terminal_label: string }
    | undefined;
  return { branch_name: printedBranchName(db), terminal_label: row?.terminal_label ?? null };
}

function isOwn(session: ShiftSlipSession, userId: string): boolean {
  const id = userId.toLowerCase();
  return session.userIds.some((own) => own.toLowerCase() === id);
}

function nameOf(one: One, session: ShiftSlipSession, userId: string): string | null {
  const id = userId.toLowerCase();
  if (isOwn(session, id)) {
    return session.displayName === '' ? null : session.displayName;
  }
  const row = one(`SELECT display_name FROM manager_pin_records WHERE user_id = ? LIMIT 1`, id) as
    | { display_name: string }
    | undefined;
  return row?.display_name ?? null;
}

interface Slip {
  key: string;
  copy: boolean;
  rendered: RenderedReceipt;
}

/** Prints a slip; a second request for one still printing gets the same answer. */
function createSlipSender(
  printer: ShiftSlipServiceDeps['printer'],
  printed: Set<string>,
): (slip: Slip) => Promise<ShiftSlipResult> {
  const printing = new Map<string, Promise<ShiftSlipResult>>();
  const send = async (slip: Slip): Promise<ShiftSlipResult> => {
    const result = await printer.printRendered(slip.rendered);
    if (!result.ok) return { kind: 'print_failed' };
    // A copy does not use up the original.
    if (!slip.copy) printed.add(slip.key);
    return { kind: 'printed' };
  };
  return (slip) => {
    // A copy asked for while the original is printing is its own paper.
    const request = `${slip.key}:${String(slip.copy)}`;
    const running = printing.get(request);
    if (running !== undefined) return running;
    const next = send(slip).finally(() => {
      printing.delete(request);
    });
    printing.set(request, next);
    return next;
  };
}

export function createShiftSlipService(deps: ShiftSlipServiceDeps): ShiftSlipService {
  const { db } = deps;
  const approved = new Set<string>();
  const printed = new Set<string>();
  const printOnce = createSlipSender(deps.printer, printed);

  /** The first row of a fixed query; the caller names its shape. */
  const one = (sql: string, ...params: unknown[]): unknown =>
    (db.prepare(sql) as { get(...values: unknown[]): unknown }).get(...params);

  /** The closer's and approver's names: as kept at the first slip, else looked up now. */
  function closeNames(session: ShiftSlipSession, row: CloseRow): Names {
    const kept = one(
      `SELECT cashier_name, approver_name FROM shift_slip_names WHERE shift_id = ?`,
      row.shift_id,
    ) as Names | undefined;
    if (kept !== undefined) return kept;
    const names: Names = {
      cashier_name: nameOf(one, session, row.closing_user_id),
      approver_name:
        row.variance_approved_by_user_id === null
          ? null
          : nameOf(one, session, row.variance_approved_by_user_id),
    };
    if (names.cashier_name !== null) {
      (
        db.prepare(
          `INSERT OR IGNORE INTO shift_slip_names
             (shift_id, cashier_name, approver_name, recorded_at) VALUES (?, ?, ?, ?)`,
        ) as Run
      ).run(row.shift_id, names.cashier_name, names.approver_name, deps.now());
    }
    return names;
  }

  /** The close of `shiftId`, else the latest close on this till. */
  function closeSlip(
    session: ShiftSlipSession,
    reprint: boolean,
    shiftId: string | null,
  ): Slip | null {
    const row = one(
      `SELECT c.shift_id, o.currency_code, o.opened_at, c.closed_at, o.opening_user_id,
              c.closing_user_id, c.close_kind, c.opening_float_minor, c.pay_in_total_minor,
              c.pay_out_total_minor, c.counted_cash_minor, c.variance_minor,
              c.variance_approved_by_user_id
         FROM shift_cashup_closes c JOIN shift_cashup_opens o ON o.shift_id = c.shift_id
        WHERE o.tenant_id = ? AND o.branch_id = ? AND o.terminal_id = ?
          AND (? IS NULL OR c.shift_id = ?)
        ORDER BY c.closed_at DESC, c.rowid DESC LIMIT 1`,
      session.tenant_id,
      session.branch_id,
      session.terminal_id,
      shiftId,
      shiftId,
    ) as CloseRow | undefined;
    if (row === undefined) return null;
    const key = `close:${row.shift_id}`;
    const copy = reprint || printed.has(key);
    const names = closeNames(session, row);
    const header = tillHeader(db, one);
    const rendered = renderCloseSlip(
      {
        branchName: header.branch_name,
        terminalLabel: header.terminal_label,
        shiftId: row.shift_id,
        currencyCode: row.currency_code,
        openedAt: row.opened_at,
        closedAt: row.closed_at,
        openedByName:
          row.opening_user_id === row.closing_user_id
            ? names.cashier_name
            : nameOf(one, session, row.opening_user_id),
        closedByName: names.cashier_name,
        approvedByName: names.approver_name,
        forced: row.close_kind === 'forced',
        openingFloatMinor: row.opening_float_minor,
        payInTotalMinor: row.pay_in_total_minor,
        payOutTotalMinor: row.pay_out_total_minor,
        countedCashMinor: row.counted_cash_minor,
        varianceMinor:
          !copy && approved.has(row.shift_id) && isOwn(session, row.closing_user_id)
            ? row.variance_minor
            : null,
      },
      copy,
    );
    return { key, copy, rendered };
  }

  function movementSlip(session: ShiftSlipSession, movementId: string): Slip | null {
    const row = one(
      `SELECT m.shift_id, o.currency_code, m.kind, m.amount_minor, m.reason_code, m.note,
              m.occurred_at, m.operator_user_id
         FROM shift_cashup_movements m JOIN shift_cashup_opens o ON o.shift_id = m.shift_id
        WHERE m.movement_id = ? AND o.tenant_id = ? AND o.branch_id = ? AND o.terminal_id = ?`,
      movementId,
      session.tenant_id,
      session.branch_id,
      session.terminal_id,
    ) as MovementRow | undefined;
    if (row === undefined) return null;
    const key = `movement:${movementId}`;
    const copy = printed.has(key);
    const header = tillHeader(db, one);
    const rendered = renderMovementSlip(
      {
        branchName: header.branch_name,
        terminalLabel: header.terminal_label,
        shiftId: row.shift_id,
        currencyCode: row.currency_code,
        kind: row.kind,
        amountMinor: row.amount_minor,
        reasonCode: row.reason_code,
        note: row.note,
        byName: nameOf(one, session, row.operator_user_id),
        at: row.occurred_at,
      },
      copy,
    );
    return { key, copy, rendered };
  }

  return {
    noteApprovedClose(shiftId) {
      approved.add(shiftId);
    },

    async print(request) {
      const session = deps.session();
      if (session === null) return { kind: 'refused', reason: 'no_session' };
      if (deps.isSessionLocked()) return { kind: 'refused', reason: 'session_locked' };
      try {
        const slip =
          request.kind === 'movement'
            ? movementSlip(session, request.movementId)
            : closeSlip(session, request.reprint === true, request.shiftId ?? null);
        if (slip === null) return { kind: 'nothing_to_print' };
        return await printOnce(slip);
      } catch (error) {
        deps.logger?.warn(
          { err_name: error instanceof Error ? error.name : typeof error },
          'shift_slip:print_failed',
        );
        return { kind: 'print_failed' };
      }
    },
  };
}
