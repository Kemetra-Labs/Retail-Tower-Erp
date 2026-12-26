-- RTV-154 / RTV-155 — this till's cash drawer setting, and the names printed on a shift slip.
--
-- ## Why
--
-- The cash drawer is optional (RT-531), so a till only sends the open command when a manager has
-- said it has one. No row means no drawer: the till behaves exactly as before.
--
-- The shift slip names the cashier and the approving manager. The shift facts store `users.id`
-- only, and a later reprint may run under another operator, so the names are kept once, when the
-- slip is first asked for. Local only; nothing here is sent to Backend-Core.
--
-- ## Migration safety
--
--   • Additive only: two new tables, IF NOT EXISTS, shipped empty. Nothing existing is touched.
--
-- ## Rollback
--
-- Downgrades are unsupported (a pre-0086 build refuses a database that lists 0086, RT-320).

CREATE TABLE IF NOT EXISTS terminal_drawer_setting (
  id                      INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  has_drawer              INTEGER NOT NULL CHECK (has_drawer IN (0, 1)),
  updated_at              TEXT    NOT NULL,
  updated_by_operator_id  TEXT    NOT NULL CHECK (length(updated_by_operator_id) > 0)
);

CREATE TABLE IF NOT EXISTS shift_slip_names (
  shift_id       TEXT NOT NULL PRIMARY KEY,
  cashier_name   TEXT,
  approver_name  TEXT,
  recorded_at    TEXT NOT NULL
);
