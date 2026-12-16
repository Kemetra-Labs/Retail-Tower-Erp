-- RT-1845 (slice 2 of RT-1843) — who recorded a lost-demand event, when that
-- was an admitted cashier.
--
-- [GATED: migration] approval: RT-1845 (owner-delegated 2026-12-16, coordinator
-- as product manager; authorization record on RT-1844 comment 20507). It
-- approves this POS SQLite migration: one additive, nullable column on
-- `lost_demand_events`. No data is rewritten.
--
-- ## Why
--
-- A cashier who signed in with a PIN holds no operator envelope, so the queue
-- could send their events only once a manager signed in. Backend-Core
-- `posCaptureLostDemand` 1.1.0-draft (RT-1844) also accepts the paired device
-- token with the cashier claim `operator_user_id`, verified against a cashier
-- admission of this device covering the event's `captured_at`. The till must
-- therefore remember, per event, the cashier who recorded it: never whoever
-- is signed in at send time.
--
-- ## Shape
--
--   cashier_user_id   the admitted cashier's `users.id` (lower-case UUID),
--                     set only when the recording session was a cashier
--                     session holding a server admission; NULL otherwise
--                     (a manager or admin session, an offline cashier sign-in
--                     without an admission, and every row queued before this
--                     migration). NULL rows keep the envelope path unchanged.
ALTER TABLE lost_demand_events
  ADD COLUMN cashier_user_id TEXT
  CHECK (cashier_user_id IS NULL OR length(cashier_user_id) = 36);

-- ## Rollback
--
-- Manual and only before a release that wrote the column ships: ship a later
-- migration with `ALTER TABLE lost_demand_events DROP COLUMN cashier_user_id;`
-- (SQLite 3.35+). Rows then fall back to the envelope path; nothing else reads
-- the column.
