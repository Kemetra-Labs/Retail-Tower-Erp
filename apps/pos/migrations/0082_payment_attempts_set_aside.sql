-- RTV-116 — `payment_attempts.set_aside_at`: a sale whose card charge the till could not record is
-- set aside, so the till serves the next customer while the sale keeps its warning.
--
-- Design: `docs/design/vnext/32-card-charge-held.md` §3. The uncertain charge itself needs no new
-- column: it is a `payment_tender_lines` row in `applying`, a state 0014 already has.
--
-- ## What it changes (no rebuild)
--
--   • `payment_attempts.set_aside_at` — set by `payments.setAside`, or when another employee signs in
--     while the sale is open; cleared by `payments.resumeSetAside`. NULL on every existing row, so
--     nothing is set aside by the upgrade. Nullable, no default, no CHECK: `ADD COLUMN` is enough.
--   • `payment_attempts_one_started_per_terminal` (0013) is recreated so that a set-aside attempt no
--     longer takes the terminal's one open-payment slot. For rows that are not set aside it allows
--     exactly what it allowed before.
--
-- A later `payment_attempts` rebuild MUST carry this column in its explicit column list, and this
-- index predicate.
--
-- ## Rollback
--
-- Record or close every set-aside sale first, then recreate the index with 0013's predicate and
-- rebuild `payment_attempts` without the column (0019 is the rebuild template).

ALTER TABLE payment_attempts ADD COLUMN set_aside_at TEXT NULL;

DROP INDEX IF EXISTS payment_attempts_one_started_per_terminal;

CREATE UNIQUE INDEX payment_attempts_one_started_per_terminal
  ON payment_attempts (terminal_id)
  WHERE state = 'started' AND set_aside_at IS NULL;
