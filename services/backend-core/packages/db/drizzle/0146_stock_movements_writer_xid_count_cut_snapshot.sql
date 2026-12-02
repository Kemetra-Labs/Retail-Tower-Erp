-- 0146_stock_movements_writer_xid_count_cut_snapshot.sql
--
-- Jira RT-1634 (RT-1491 slice A, Gap 4; decision record RT-1491 c19461, owner-approved 2026-12-02 c19465).
-- `[GATED: migration]`. Applying it to a lab or live database is NOT authorized by that approval.
--
-- PROBLEM. `stock_movements.received_at` is `DEFAULT now()` (0014): the writer's TRANSACTION START. A movement
-- whose writer starts before a Count Cut and commits after it carries `received_at < cut_at`. It is not
-- visible to the cut's expected-at-cut query (uncommitted then), and the late-event scan skips it
-- (`received_at > cut_at` is false), so the expected quantity is silently wrong and no finding is raised.
--
-- FIX (official PostgreSQL facility, PG 13+, the RT-1625 / 0144 pattern): each movement records the top-level
-- transaction id of its writer, and the cut records its snapshot. "Counted at the cut" then means exactly
-- "visible in the cut snapshot" (`pg_visible_in_snapshot(writer_xid, cut_snapshot)`), and "late" means "not
-- visible in it". No lock is added on the sale path.
--
--   stock_movements.writer_xid xid8 NOT NULL: existing rows get '0' through a constant default, which
--     PostgreSQL stores in the catalog without rewriting the table; every one of them committed before this
--     migration and `pg_visible_in_snapshot('0', s)` is true for any snapshot, so they stay counted exactly as
--     today. The default then switches to pg_current_xact_id(), so every insert path records its writer.
--   count_sessions.cut_snapshot pg_snapshot NULL: set by the cut. NULL for a session cut before this
--     migration; such a session keeps the previous `received_at` rule.
--
-- Lock discipline: catalog-only ALTERs that need ACCESS EXCLUSIVE briefly; lock_timeout 2s keeps a queued
-- ALTER from stalling sale writes behind it. No index: the late-event scan already reads by
-- (tenant, store, product) (0014 idx_stock_movements_tenant_store_product), which is unchanged.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): a transaction id per movement and a snapshot per count session. No
-- PII, no money, no secret. Each lives and dies with its row.
--
-- Re-runnable: ADD COLUMN IF NOT EXISTS; SET DEFAULT is idempotent.
-- Reversible via 0146_stock_movements_writer_xid_count_cut_snapshot.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS writer_xid xid8 NOT NULL DEFAULT '0'::xid8;

ALTER TABLE stock_movements
  ALTER COLUMN writer_xid SET DEFAULT pg_current_xact_id();

COMMENT ON COLUMN stock_movements.writer_xid IS
  'RT-1634: top-level transaction id of the writer of this movement (0 = written before 0146). '
  'A Count Cut counts a movement only when it is visible in the cut snapshot.';

ALTER TABLE count_sessions
  ADD COLUMN IF NOT EXISTS cut_snapshot pg_snapshot;

COMMENT ON COLUMN count_sessions.cut_snapshot IS
  'RT-1634: pg_current_snapshot() of the Count Cut. Expected-at-cut is the movements visible in it; '
  'a pre-cut movement not visible in it is a late event. NULL = cut before 0146 (received_at rule).';

COMMIT;
