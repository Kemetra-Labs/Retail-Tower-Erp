-- @no-wrap-transaction
-- RTV-152 — a return of a sale made on ANOTHER till of the store.
--
-- [GATED] till migration: RTV-152 (the ticket names it; the owner delegated migration choices,
-- 2026-12-24). Forward-only.
--
-- ## What changes
--
-- `return_journal.sale_id` had a foreign key to this till's `sales` table, so a sale made elsewhere
-- could not be written down. The key is removed. A sale that has no local row is journaled with
-- `sale_id = server_sale_ref` (Backend-Core's sale id), and the new trigger
-- `trg_return_journal_sale_known` keeps the old rule for every other row: a `sale_id` that is not the
-- server reference must be a local sale.
--
-- Columns, CHECKs, indexes and triggers are otherwise exactly those of 0039, 0040/0053, 0070 and
-- 0074; every row is copied. The child tables (lines, payouts, line details, executions,
-- dispositions, origin) are not touched: they name `return_journal`, which keeps its name.
--
-- ## Mechanics
--
-- SQLite cannot drop a constraint in place, so this is the canonical rebuild (as 0019):
--   * `foreign_keys = OFF`, or DROP TABLE would fail on the child rows;
--   * `legacy_alter_table = ON`, so the RENAME does not re-parse the child tables' triggers
--     (they name `return_journal`) while it is briefly absent; set back to OFF at the end;
--   * one transaction of its own (the runner does not wrap a `@no-wrap-transaction` file).
-- Running it again (a crash before the bookkeeping row) rebuilds the same table: idempotent.
--
-- ## Rollback
--
-- Rebuild with the 0039 foreign key. That is only possible while no return of another till's sale
-- has been journaled.

PRAGMA foreign_keys = OFF;
PRAGMA legacy_alter_table = ON;

BEGIN;

DROP TABLE IF EXISTS return_journal_new;

CREATE TABLE return_journal_new (
  return_id            TEXT     NOT NULL PRIMARY KEY,
  tenant_id            TEXT     NOT NULL,
  branch_id            TEXT     NOT NULL,
  terminal_id          TEXT     NOT NULL,
  sale_id              TEXT     NOT NULL,
  sale_number          TEXT     NOT NULL,
  server_sale_ref      TEXT     NOT NULL CHECK (
    length(server_sale_ref) = 36
    AND server_sale_ref NOT GLOB '*[^0-9A-Fa-f-]*'
    AND length(replace(server_sale_ref, '-', '')) = 32
  ),
  external_id          TEXT     NOT NULL UNIQUE CHECK (
    external_id GLOB 'pos-pulse-return:*' AND length(external_id) = 53
  ),
  operator_id          TEXT     NOT NULL,
  operator_session_id  TEXT     NOT NULL,
  currency_code        TEXT     NOT NULL CHECK (
    length(currency_code) = 3 AND currency_code NOT GLOB '*[^A-Z]*'
  ),
  quoted_total_minor   INTEGER  NOT NULL CHECK (quoted_total_minor >= 0),
  request_body_json    TEXT     NOT NULL CHECK (length(request_body_json) > 0),
  state                TEXT     NOT NULL CHECK (
    state IN ('pending', 'unknown', 'confirmed', 'paid_out', 'refused')
  ),
  return_ref           TEXT,
  return_total_minor   INTEGER  CHECK (return_total_minor IS NULL OR return_total_minor >= 0),
  refusal_reason       TEXT,
  attempt_count        INTEGER  NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_attempt_at      TEXT,
  confirmed_at         TEXT,
  paid_out_at          TEXT,
  created_at           TEXT     NOT NULL,
  updated_at           TEXT     NOT NULL,

  -- Confirmed facts exist exactly when the server confirmed the return.
  CHECK (
    (state IN ('confirmed', 'paid_out')
      AND return_ref IS NOT NULL AND return_total_minor IS NOT NULL AND confirmed_at IS NOT NULL)
    OR (state NOT IN ('confirmed', 'paid_out')
      AND return_ref IS NULL AND return_total_minor IS NULL AND confirmed_at IS NULL)
  ),
  CHECK ((state = 'refused') = (refusal_reason IS NOT NULL)),
  CHECK ((state = 'paid_out') = (paid_out_at IS NOT NULL))
);

-- Explicit column list: a column not mirrored here fails loud instead of being dropped.
INSERT INTO return_journal_new (
  return_id,
  tenant_id,
  branch_id,
  terminal_id,
  sale_id,
  sale_number,
  server_sale_ref,
  external_id,
  operator_id,
  operator_session_id,
  currency_code,
  quoted_total_minor,
  request_body_json,
  state,
  return_ref,
  return_total_minor,
  refusal_reason,
  attempt_count,
  last_attempt_at,
  confirmed_at,
  paid_out_at,
  created_at,
  updated_at
)
SELECT
  return_id,
  tenant_id,
  branch_id,
  terminal_id,
  sale_id,
  sale_number,
  server_sale_ref,
  external_id,
  operator_id,
  operator_session_id,
  currency_code,
  quoted_total_minor,
  request_body_json,
  state,
  return_ref,
  return_total_minor,
  refusal_reason,
  attempt_count,
  last_attempt_at,
  confirmed_at,
  paid_out_at,
  created_at,
  updated_at
FROM return_journal;

DROP TABLE return_journal;

ALTER TABLE return_journal_new RENAME TO return_journal;

-- ── The indexes and triggers of the old table, re-created verbatim ──────────

CREATE INDEX idx_return_journal_scope_state
  ON return_journal (tenant_id, branch_id, terminal_id, state);

CREATE INDEX idx_return_journal_sale
  ON return_journal (sale_id, state);

CREATE TRIGGER trg_return_journal_no_delete
BEFORE DELETE ON return_journal
BEGIN
  SELECT RAISE(ABORT, 'return_journal: DELETE is denied (RT-15)');
END;

CREATE TRIGGER trg_return_journal_identity_immutable
BEFORE UPDATE OF return_id, tenant_id, branch_id, terminal_id, sale_id, sale_number,
  server_sale_ref, external_id, operator_id, operator_session_id, currency_code,
  quoted_total_minor, request_body_json, created_at
ON return_journal
BEGIN
  SELECT RAISE(ABORT, 'return_journal: identity and request are immutable (RT-15)');
END;

CREATE TRIGGER trg_return_journal_state_guard
BEFORE UPDATE ON return_journal
WHEN NOT (
  (OLD.state = 'pending' AND NEW.state IN ('pending', 'unknown', 'confirmed', 'refused'))
  OR (OLD.state = 'unknown' AND NEW.state IN ('unknown', 'confirmed', 'refused'))
  OR (OLD.state = 'confirmed' AND NEW.state = 'paid_out')
)
BEGIN
  SELECT RAISE(ABORT, 'return_journal: illegal state transition (RT-15)');
END;

CREATE TRIGGER trg_return_journal_confirmation_immutable
BEFORE UPDATE ON return_journal
WHEN OLD.confirmed_at IS NOT NULL AND (
  NEW.return_ref IS NOT OLD.return_ref
  OR NEW.return_total_minor IS NOT OLD.return_total_minor
  OR NEW.confirmed_at IS NOT OLD.confirmed_at
)
BEGIN
  SELECT RAISE(ABORT, 'return_journal: a confirmation is immutable (RT-15)');
END;

CREATE TRIGGER trg_return_journal_paid_out_needs_payout
BEFORE UPDATE OF state ON return_journal
WHEN NEW.state = 'paid_out' AND OLD.state IS NOT 'paid_out' AND NOT EXISTS (
  SELECT 1 FROM return_payouts WHERE return_id = NEW.return_id AND paid_at IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'return_journal: paid_out needs a completed payout (RT-15)');
END;

CREATE TRIGGER trg_return_journal_closed_frozen
BEFORE UPDATE ON return_journal
WHEN (
    NEW.state IS NOT OLD.state
    OR NEW.attempt_count IS NOT OLD.attempt_count
    OR NEW.last_attempt_at IS NOT OLD.last_attempt_at
  )
  AND EXISTS (
    SELECT 1 FROM return_journal_dispositions d
     WHERE d.return_id = OLD.return_id AND d.kind = 'not_recorded_closed'
  )
BEGIN
  SELECT RAISE(ABORT, 'return_journal: the return is closed and can no longer change (RT-1498)');
END;

CREATE TRIGGER trg_return_journal_device_seq
AFTER INSERT ON return_journal
BEGIN
  INSERT INTO device_event_seqs (event_kind, event_id, terminal_id, issued_at)
  VALUES ('return', NEW.return_id, NEW.terminal_id, NEW.created_at);
END;

-- What the foreign key proved, for a sale this till made.
CREATE TRIGGER trg_return_journal_sale_known
BEFORE INSERT ON return_journal
WHEN NEW.sale_id IS NOT NEW.server_sale_ref
  AND NOT EXISTS (SELECT 1 FROM sales WHERE sale_id = NEW.sale_id)
BEGIN
  SELECT RAISE(ABORT, 'return_journal: sale_id is neither a local sale nor the server sale (RTV-152)');
END;

COMMIT;

PRAGMA legacy_alter_table = OFF;
PRAGMA foreign_keys = ON;
