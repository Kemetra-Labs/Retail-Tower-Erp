/**
 * RT-15 S2 — the return journal repository (migration 0039).
 *
 * The journal is written BEFORE a return is sent (AC8). Every state change is a
 * guarded UPDATE that only moves a row out of `pending` / `unknown`, so a
 * second confirmation (a resolver racing the submit, a replayed answer) changes
 * nothing and reports `false` — the caller then emits no second audit event and
 * no second payout (the schema triggers are the backstop).
 *
 * `DatabaseHandle` is injected so tests run on sql.js.
 */
import type { DatabaseHandle } from '../db/client.js';
import type { ReturnState, ReturnsRefusalReason } from '../../shared/returns/types.js';
import { releasedByCloseSql } from './returns-dispositions-repository.js';

export interface ReturnScope {
  readonly tenantId: string;
  readonly branchId: string;
  readonly terminalId: string;
}

export interface JournalLine {
  readonly lineRef: string;
  readonly quantity: number;
}

export interface NewJournalEntry {
  readonly returnId: string;
  readonly scope: ReturnScope;
  readonly saleId: string;
  readonly saleNumber: string;
  readonly serverSaleRef: string;
  readonly externalId: string;
  readonly operatorId: string;
  readonly operatorSessionId: string;
  readonly currencyCode: string;
  readonly quotedTotalMinor: number;
  readonly requestBodyJson: string;
  readonly lines: readonly JournalLine[];
  readonly now: string;
}

export interface JournalEntry extends Omit<NewJournalEntry, 'now'> {
  readonly state: ReturnState;
  readonly returnRef: string | null;
  readonly returnTotalMinor: number | null;
  readonly refusalReason: ReturnsRefusalReason | null;
  readonly attemptCount: number;
  /** When the last send was attempted (the resolver's backoff anchor); null if never. */
  readonly lastAttemptAt: string | null;
  readonly createdAt: string;
  readonly confirmedAt: string | null;
}

/** One journal row at one instant: the argument of the simple transitions. */
export interface ReturnStamp {
  readonly returnId: string;
  readonly now: string;
}

export interface ConfirmInput {
  readonly returnId: string;
  readonly returnRef: string;
  readonly returnTotalMinor: number;
  readonly now: string;
}

export interface RefuseInput {
  readonly returnId: string;
  readonly reason: ReturnsRefusalReason;
  readonly now: string;
}

export interface ReturnsRepository {
  /**
   * Insert header + lines in one transaction; `within` (e.g. the attempt audit)
   * runs inside it with the new row, so both commit or neither does.
   */
  insert(entry: NewJournalEntry, within?: (inserted: JournalEntry) => void): void;
  read(returnId: string): JournalEntry | null;
  /** This terminal's returns, newest first. */
  listRecent(scope: ReturnScope, limit: number): JournalEntry[];
  /**
   * This terminal's `pending` / `unknown` returns the resolver may resend, oldest first: a
   * return with a disposition (closed, or needs_support) is not listed (RT-1498 S4), nor is one held
   * by a `retry_hold` newer than its last attempt (RT-1498 close slice).
   */
  listUnresolved(scope: ReturnScope): JournalEntry[];
  /**
   * RT-1553: the scope's returns that a close still frees (closed, with no late-commit raise after
   * it), oldest first; only those of `saleId` when it is given. The late-commit detection reads them.
   */
  listClosed(scope: ReturnScope, saleId?: string): JournalEntry[];
  /**
   * True when the sale already has a `pending` / `unknown` return that is not closed. A
   * needs_support return still blocks (OD-196-4); only a close frees the sale (RT-1498 S4), and a
   * late commit after the close (RT-1553, migration 0071) blocks it again. RTV-152: given the
   * server's sale ref, a return journaled against it under another local id blocks too.
   */
  hasUnresolvedForSale(saleId: string, serverSaleRef?: string): boolean;
  recordAttempt(stamp: ReturnStamp): void;
  /** pending/unknown → unknown. False when the row was already final. */
  markUnknown(stamp: ReturnStamp): boolean;
  /** pending/unknown → confirmed. False when already confirmed or final. */
  markConfirmed(input: ConfirmInput): boolean;
  /** pending/unknown → refused. False when already final. */
  markRefused(input: RefuseInput): boolean;
}

interface Stmt {
  run(...params: unknown[]): { changes: number };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface HeaderRow {
  return_id: string;
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  sale_id: string;
  sale_number: string;
  server_sale_ref: string;
  external_id: string;
  operator_id: string;
  operator_session_id: string;
  currency_code: string;
  quoted_total_minor: number;
  request_body_json: string;
  state: ReturnState;
  return_ref: string | null;
  return_total_minor: number | null;
  refusal_reason: ReturnsRefusalReason | null;
  attempt_count: number;
  last_attempt_at: string | null;
  created_at: string;
  confirmed_at: string | null;
}

const UNRESOLVED = `state IN ('pending', 'unknown')`;

/**
 * RT-1498 S4 (migration 0070): a row with a terminal close is out of the flow for good, and a row
 * with any disposition (a close or needs_support) is not resent by the resolver. `needs_support`
 * is NOT a close: it keeps blocking the sale and can still be confirmed by a matching answer.
 */
const DISPOSITION_OF_ROW = `FROM return_journal_dispositions d WHERE d.return_id = return_journal.return_id`;
const CLOSED = `EXISTS (SELECT 1 ${DISPOSITION_OF_ROW} AND d.kind = 'not_recorded_closed')`;
const DISPOSED = `EXISTS (SELECT 1 ${DISPOSITION_OF_ROW} AND d.kind IN ('not_recorded_closed', 'needs_support'))`;
/**
 * RT-1498 close slice: a `retry_hold` (a status read answered "not recorded") newer than the row's last
 * attempt holds the background and bar resends, so the quiet period can elapse. Only an explicit
 * per-row resend moves `last_attempt_at` past it. It never frees the sale (not part of `OPEN`).
 */
const HELD = `EXISTS (SELECT 1 ${DISPOSITION_OF_ROW} AND d.kind = 'retry_hold'
  AND (return_journal.last_attempt_at IS NULL OR d.created_at > return_journal.last_attempt_at))`;
/** Still in the flow: unresolved and not closed (every guarded transition requires it). */
const OPEN = `${UNRESOLVED} AND NOT ${CLOSED}`;
/**
 * RT-1553: still blocks its sale: unresolved, and either never closed or closed and then seen recorded
 * (the late commit of migration 0071 re-blocks the sale). Not `OPEN`: a late-commit row stays closed
 * for every transition (frozen), it only blocks a new return again.
 */
const BLOCKS_SALE = `${UNRESOLVED} AND NOT ${releasedByCloseSql('return_journal')}`;
const SCOPE_WHERE = 'tenant_id = ? AND branch_id = ? AND terminal_id = ?';

function scopeParams(scope: ReturnScope): string[] {
  return [scope.tenantId, scope.branchId, scope.terminalId];
}

function toEntry(row: HeaderRow, lines: JournalLine[]): JournalEntry {
  return {
    returnId: row.return_id,
    scope: { tenantId: row.tenant_id, branchId: row.branch_id, terminalId: row.terminal_id },
    saleId: row.sale_id,
    saleNumber: row.sale_number,
    serverSaleRef: row.server_sale_ref,
    externalId: row.external_id,
    operatorId: row.operator_id,
    operatorSessionId: row.operator_session_id,
    currencyCode: row.currency_code,
    quotedTotalMinor: row.quoted_total_minor,
    requestBodyJson: row.request_body_json,
    lines,
    state: row.state,
    returnRef: row.return_ref,
    returnTotalMinor: row.return_total_minor,
    refusalReason: row.refusal_reason,
    attemptCount: row.attempt_count,
    lastAttemptAt: row.last_attempt_at,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
  };
}

function insertHeader(db: DatabaseHandle, e: NewJournalEntry): void {
  (
    db.prepare(
      `INSERT INTO return_journal
         (return_id, tenant_id, branch_id, terminal_id, sale_id, sale_number, server_sale_ref,
          external_id, operator_id, operator_session_id, currency_code, quoted_total_minor,
          request_body_json, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ) as Stmt
  ).run(
    e.returnId,
    ...scopeParams(e.scope),
    e.saleId,
    e.saleNumber,
    e.serverSaleRef,
    e.externalId,
    e.operatorId,
    e.operatorSessionId,
    e.currencyCode,
    e.quotedTotalMinor,
    e.requestBodyJson,
    e.now,
    e.now,
  );
}

type InsertHook = (inserted: JournalEntry) => void;

class SqlReturnsRepository implements ReturnsRepository {
  private readonly insertTx: (entry: NewJournalEntry, within: InsertHook) => void;

  constructor(private readonly db: DatabaseHandle) {
    this.insertTx = db.transaction((entry: NewJournalEntry, within: InsertHook): void => {
      insertHeader(db, entry);
      const line = this.prepare(
        'INSERT INTO return_journal_lines (return_id, line_ref, quantity) VALUES (?, ?, ?)',
      );
      for (const l of entry.lines) line.run(entry.returnId, l.lineRef, l.quantity);
      const inserted = this.read(entry.returnId);
      if (inserted !== null) within(inserted);
    });
  }

  private prepare(sql: string): Stmt {
    return this.db.prepare(sql) as Stmt;
  }

  private linesOf(returnId: string): JournalLine[] {
    const rows = this.prepare(
      'SELECT line_ref, quantity FROM return_journal_lines WHERE return_id = ? ORDER BY line_ref',
    ).all(returnId) as { line_ref: string; quantity: number }[];
    return rows.map((r) => ({ lineRef: r.line_ref, quantity: r.quantity }));
  }

  private hydrate(rows: unknown[]): JournalEntry[] {
    return (rows as HeaderRow[]).map((row) => toEntry(row, this.linesOf(row.return_id)));
  }

  /** Run a guarded UPDATE; true when it changed a row. */
  private update(statement: { sql: string; params: unknown[] }): boolean {
    return this.prepare(statement.sql).run(...statement.params).changes > 0;
  }

  insert(entry: NewJournalEntry, within: InsertHook = () => undefined): void {
    this.insertTx(entry, within);
  }

  read(returnId: string): JournalEntry | null {
    const row = this.prepare('SELECT * FROM return_journal WHERE return_id = ?').get(returnId);
    return row === undefined ? null : toEntry(row as HeaderRow, this.linesOf(returnId));
  }

  listRecent(scope: ReturnScope, limit: number): JournalEntry[] {
    const sql = `SELECT * FROM return_journal WHERE ${SCOPE_WHERE}
                 ORDER BY created_at DESC, return_id DESC LIMIT ?`;
    return this.hydrate(this.prepare(sql).all(...scopeParams(scope), limit));
  }

  listUnresolved(scope: ReturnScope): JournalEntry[] {
    const sql = `SELECT * FROM return_journal WHERE ${SCOPE_WHERE} AND ${UNRESOLVED}
                 AND NOT ${DISPOSED} AND NOT ${HELD} ORDER BY created_at ASC, return_id ASC`;
    return this.hydrate(this.prepare(sql).all(...scopeParams(scope)));
  }

  listClosed(scope: ReturnScope, saleId?: string): JournalEntry[] {
    const forSale = saleId === undefined ? '' : 'AND sale_id = ?';
    const sql = `SELECT * FROM return_journal WHERE ${SCOPE_WHERE} AND ${UNRESOLVED}
                 AND ${releasedByCloseSql('return_journal')} ${forSale}
                 ORDER BY created_at ASC, return_id ASC`;
    const params = saleId === undefined ? scopeParams(scope) : [...scopeParams(scope), saleId];
    return this.hydrate(this.prepare(sql).all(...params));
  }

  hasUnresolvedForSale(saleId: string, serverSaleRef: string = saleId): boolean {
    const sql = `SELECT 1 FROM return_journal
                 WHERE (sale_id = ? OR server_sale_ref = ? COLLATE NOCASE)
                   AND ${BLOCKS_SALE} LIMIT 1`;
    return this.prepare(sql).get(saleId, serverSaleRef) !== undefined;
  }

  recordAttempt({ returnId, now }: ReturnStamp): void {
    this.update({
      sql: `UPDATE return_journal SET attempt_count = attempt_count + 1, last_attempt_at = ?,
         updated_at = ? WHERE return_id = ? AND ${OPEN}`,
      params: [now, now, returnId],
    });
  }

  markUnknown({ returnId, now }: ReturnStamp): boolean {
    return this.update({
      sql: `UPDATE return_journal SET state = 'unknown', updated_at = ?
       WHERE return_id = ? AND ${OPEN}`,
      params: [now, returnId],
    });
  }

  markConfirmed(input: ConfirmInput): boolean {
    return this.update({
      sql: `UPDATE return_journal SET state = 'confirmed', return_ref = ?, return_total_minor = ?,
         confirmed_at = ?, updated_at = ? WHERE return_id = ? AND ${OPEN}`,
      params: [input.returnRef, input.returnTotalMinor, input.now, input.now, input.returnId],
    });
  }

  markRefused(input: RefuseInput): boolean {
    return this.update({
      sql: `UPDATE return_journal SET state = 'refused', refusal_reason = ?, updated_at = ?
       WHERE return_id = ? AND ${OPEN}`,
      params: [input.reason, input.now, input.returnId],
    });
  }
}

export function createReturnsRepository(db: DatabaseHandle): ReturnsRepository {
  return new SqlReturnsRepository(db);
}
