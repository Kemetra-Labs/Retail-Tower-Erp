-- RT-1836 — the queue of lost-demand events reported to Backend-Core.
--
-- [GATED: migration] approval: RT-1836 comment (owner-delegated 2026-12-15).
-- It approves this POS SQLite migration: one additive `lost_demand_events`
-- table and its due-row index. No Backend-Core change, no contract change
-- (the contract `catalog/lost-demand.yaml` is RT-1695's, already on main).
--
-- ## Why
--
-- The cashier records, by an explicit action, that a customer asked for an
-- item the store could not sell (out of stock, or not carried). The POS
-- reports it to Backend-Core `posCaptureLostDemand`
-- (`POST /api/pos/v1/catalog/lost-demand`). The record never blocks or delays
-- a sale and must survive being offline and a restart. No existing outbox can
-- carry it (each one belongs to one domain; the RT-1490 unknown-item queue is
-- a different record and keeps one row per barcode per day), hence this table.
--
-- ## Shape
--
--   client_event_id   UUIDv7 minted at enqueue; also the `Idempotency-Key`, so
--                     every resend of a row is the same logical request
--   tenant_id, branch_id, terminal_id
--                     the pairing the action happened under; only the current
--                     pairing's rows are sent (as the audit and sale outboxes)
--   reason            'out_of_stock' | 'not_carried' (the contract's enum)
--   item_kind         'product' | 'barcode' | 'text'; exactly one of
--   product_id        (36 characters), barcode (1..200) or description
--                     (2..240, already screened and normalised) is set, the
--                     one item_kind names (CHECK)
--   quantity          1..99 (`quantity_requested`)
--   business_day      the store business day (YYYY-MM-DD) of the action
--   captured_at       the terminal's instant of the action
--   state             'pending' → 'sent' (2xx) or 'refused' (a final answer)
--   attempts, next_attempt_at, last_status
--                     the per-row retry state (bounded exponential backoff)
--   enqueued_at, settled_at
--
-- No customer name, phone, loyalty or card id, receipt id, price or money is
-- stored. Every cashier action is its own row: there is no client cap (the
-- server's daily cap answers 429 `daily_cap_reached`, refused for good).
--
-- ## §A2 migration safety
--
--   • Additive only: one new table and one index, IF NOT EXISTS, shipped empty.
--     No existing table, column, index or trigger is touched; no backfill.
--   • The runner applies it in its per-file transaction, after the RT-320
--     pre-migration snapshot of the live database.
--
-- ## Rollback (manual, not run by the app)
--
-- Downgrades are unsupported: a pre-0076 build refuses a database that lists
-- 0076 as applied (`SchemaAheadError`, RT-320). The queue is disposable: at
-- worst unsent events are lost, and no sale is ever affected.
--
--   DROP INDEX idx_lost_demand_events_due;
--   DROP TABLE lost_demand_events;

CREATE TABLE IF NOT EXISTS lost_demand_events (
  client_event_id  TEXT    NOT NULL PRIMARY KEY CHECK (length(client_event_id) = 36),
  tenant_id        TEXT    NOT NULL CHECK (length(tenant_id) > 0),
  branch_id        TEXT    NOT NULL CHECK (length(branch_id) > 0),
  terminal_id      TEXT    NOT NULL CHECK (length(terminal_id) > 0),
  reason           TEXT    NOT NULL CHECK (reason IN ('out_of_stock', 'not_carried')),
  item_kind        TEXT    NOT NULL CHECK (item_kind IN ('product', 'barcode', 'text')),
  product_id       TEXT    CHECK (product_id IS NULL OR length(product_id) = 36),
  barcode          TEXT    CHECK (barcode IS NULL OR length(barcode) BETWEEN 1 AND 200),
  description      TEXT    CHECK (description IS NULL OR length(description) BETWEEN 2 AND 240),
  quantity         INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
  business_day     TEXT    NOT NULL CHECK (
    business_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
  ),
  captured_at      TEXT    NOT NULL,
  state            TEXT    NOT NULL DEFAULT 'pending'
                           CHECK (state IN ('pending', 'sent', 'refused')),
  attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at  TEXT    NOT NULL,
  last_status      INTEGER,
  enqueued_at      TEXT    NOT NULL,
  settled_at       TEXT,
  CHECK (
    (item_kind = 'product' AND product_id IS NOT NULL AND barcode IS NULL AND description IS NULL)
    OR (item_kind = 'barcode' AND barcode IS NOT NULL AND product_id IS NULL AND description IS NULL)
    OR (item_kind = 'text' AND description IS NOT NULL AND product_id IS NULL AND barcode IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_lost_demand_events_due
  ON lost_demand_events (tenant_id, branch_id, terminal_id, state, next_attempt_at);
