-- 0147_device_event_seq.sql
--
-- RT-1636 (RT-1491 slice C, Gaps 1 and 3): a per-device monotonic sequence on
-- every stock-affecting POS event (sale, void, return), so the Count Cut
-- barrier can prove from the SERVER side that a till's events all arrived,
-- instead of trusting only the till's own queue counts.
-- [GATED] migration, owner-authorized 2026-12-02 (RT-1491 decision record
-- c19461, approval c19465; issue RT-1636). Applying it to a lab or live
-- database is a separate step.
--
-- Source-of-truth artifacts:
--   - packages/contracts/openapi/pos-sales/sales.yaml (`deviceSeq` on capture,
--     void, cashier void and return)
--   - packages/contracts/openapi/pos-device-health.openapi.yaml (`device_seq`
--     on the heartbeat, 1.3.0-draft)
--   - packages/db/__tests__/migration/0147-device-event-seq.spec.ts
--
-- 1. `device_event_seqs`: one row per sequence number a device's event carried
--    once Backend-Core settled that event (stored, replayed, or refused with a
--    final business answer). The primary key (device_id, device_seq) makes a
--    replay or a duplicate a no-op: it never advances or corrupts coverage.
--    Rows are never updated or deleted.
-- 2. `device_health` gains, as the last stored beat reported them:
--      device_seq_floor        the till's counter when this pairing began:
--                              every event of this pairing carries a larger seq
--      device_seq_last_issued  the highest seq the till has issued
--    Both NULL means unknown (a beat without `device_seq`, or an older till):
--    never 0. The barrier requires every seq in (floor, last_issued] to be in
--    `device_event_seqs` for that device: a missing one is a gap.
--
-- RLS: ENABLE + FORCE, the 0036 CASE-GUC form (a bare ::uuid cast throws 22P02
-- on an unset GUC). SELECT and INSERT only, limited to the caller's tenant; no
-- UPDATE and no DELETE policy.
--
-- ---------------------------------------------------------------------------
-- DATA-LIFECYCLE CLASSIFICATION + RETENTION (§XIV)
-- ---------------------------------------------------------------------------
-- OPERATIONAL record: two ids, a number, an enum kind and an instant. NO PII,
-- NO free text, NO money, NO sale id. Retained for the life of the tenant; a
-- gate reads it.
-- ---------------------------------------------------------------------------
--
-- Reversal: 0147_device_event_seq.down.sql drops the table and the two
-- columns. Dropping the table only weakens a gate that fails closed (every
-- device then shows a gap or an unknown sequence), so the down does not refuse.
--
-- Runtime grants are provisioned outside migrations:
-- docs/operations/sql/pos-device-health-domain-grants.sql (step 2 of
-- deploy/README.md, every release), BEFORE the API that needs it starts.

BEGIN;

-- The foreign keys take SHARE ROW EXCLUSIVE locks on `tenants` and `devices`,
-- and the ALTER takes an ACCESS EXCLUSIVE lock on `device_health`: bounded, so
-- a busy heartbeat path cannot hold the migration (or be held by it) for long.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS device_event_seqs (
  tenant_id    UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_id    UUID         NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  device_seq   BIGINT       NOT NULL,
  event_kind   TEXT         NOT NULL,
  recorded_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- One row per (device, seq): a replay is ON CONFLICT DO NOTHING. The key
  -- also serves the barrier's range count (device_id, device_seq BETWEEN ...).
  CONSTRAINT device_event_seqs_pkey PRIMARY KEY (device_id, device_seq),
  -- Bounded to the JSON safe-integer range the contract allows.
  CONSTRAINT device_event_seqs_seq_bounds CHECK (device_seq BETWEEN 1 AND 9007199254740991),
  CONSTRAINT device_event_seqs_kind_valid CHECK (event_kind IN ('sale', 'void', 'return'))
);

ALTER TABLE device_event_seqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_event_seqs FORCE  ROW LEVEL SECURITY;

CREATE POLICY device_event_seqs_tenant_select ON device_event_seqs
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY device_event_seqs_tenant_insert ON device_event_seqs
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

ALTER TABLE device_health
  ADD COLUMN IF NOT EXISTS device_seq_floor       BIGINT,
  ADD COLUMN IF NOT EXISTS device_seq_last_issued BIGINT;

ALTER TABLE device_health
  ADD CONSTRAINT device_health_device_seq_consistent
    CHECK ((device_seq_floor IS NULL) = (device_seq_last_issued IS NULL)),
  ADD CONSTRAINT device_health_device_seq_bounds
    CHECK (
      device_seq_floor IS NULL
      OR (device_seq_floor BETWEEN 0 AND 9007199254740991
          AND device_seq_last_issued BETWEEN device_seq_floor AND 9007199254740991)
    );

COMMIT;
