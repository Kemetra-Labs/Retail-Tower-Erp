-- 0187_drawer_cash_posting — Jira RTV-111 slice A4 (`[GATED: migration]`). Posting kind `drawer_cash` of
-- posting-feed.yaml 1.24.0-draft: each cash movement of a shift, and the difference found when its drawer is counted,
-- becomes one ERPNext Journal Entry.
--
-- Everything is additive and dark. No tenant has a settings row, and the code refuses to turn the setting on
-- (`DRAWER_CASH_POSTING_DEFAULT`), so every shift is recorded as "does not post" and no posting row is written.
--
-- Changes:
--   1. tenant_drawer_cash_settings: the per-tenant switch (+ who/when); no row reads off.
--   2. shifts.posts_drawer_cash: whether the shift sends its drawer facts, decided once when its open is recorded (or
--      an audit-ingest row is adopted) and never changed. NULL is a no: a legacy row, and every shift recorded before
--      this migration. `shifts_cash_up_guard` (the 0070 body) lets an adoption set the column; on a recorded cash-up
--      shift its row comparison already refuses any change.
--   3. shift_cash_movements.posting_date, shift_closes.posting_date: the store-local day the fact posts on, stored with
--      it so that a later time zone change cannot move it. NULL when the fact does not post. Both tables are append-only.
--      posting_date_corrected beside it: true when that is not the local day of the till's time (its clock was wrong).
--   4. erpnext_posting_status: `kind` gains `drawer_cash`, in the "no sale, no count columns" arm of the shape CHECK. Its
--      store is always present (`erpnext_posting_status_store_required` is unchanged). The unique (tenant, external_id)
--      key is migration 0188 (built CONCURRENTLY).
--
--   5. shift_cash_movements, shift_closes: a trigger that refuses a fact without its posting day on a shift that posts,
--      and one with a day on a shift that does not. An API older than 0187 would otherwise record it and never send it.
--
-- Locking: each till table is changed in a short transaction of its own, for metadata only (nullable columns, no scan, the
-- new CHECK NOT VALID), so no two of them are locked at once. While a change waits for its ACCESS EXCLUSIVE lock,
-- new reads and writes of that table queue behind it, for lock_timeout at most (2s, 5s for posting). Then it fails; what was applied stays, and
-- the file is run again. The posting CHECKs are swapped NOT VALID, and all are validated in the last transaction under
-- SHARE UPDATE EXCLUSIVE. Every existing row already satisfies them.
-- Re-runnable. Rollback: 0187_drawer_cash_posting.down.sql, after 0188 down.

BEGIN;

SET LOCAL lock_timeout = '2s';

-- ---------------------------------------------------------------------------
-- 1. Per-tenant switch
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_drawer_cash_settings (
  tenant_id           UUID        PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  posting_enabled     BOOLEAN     NOT NULL,
  posting_changed_at  TIMESTAMPTZ NOT NULL,
  posting_changed_by  UUID        NOT NULL
);

ALTER TABLE tenant_drawer_cash_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_drawer_cash_settings FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_drawer_cash_settings_tenant_read ON tenant_drawer_cash_settings;
DROP POLICY IF EXISTS tenant_drawer_cash_settings_tenant_insert ON tenant_drawer_cash_settings;
DROP POLICY IF EXISTS tenant_drawer_cash_settings_tenant_update ON tenant_drawer_cash_settings;

CREATE POLICY tenant_drawer_cash_settings_tenant_read ON tenant_drawer_cash_settings
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY tenant_drawer_cash_settings_tenant_insert ON tenant_drawer_cash_settings
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY tenant_drawer_cash_settings_tenant_update ON tenant_drawer_cash_settings
  FOR UPDATE USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END)
  WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

COMMIT;

-- ---------------------------------------------------------------------------
-- 2. The day each fact posts on
-- ---------------------------------------------------------------------------
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE shift_cash_movements ADD COLUMN IF NOT EXISTS posting_date DATE,
  ADD COLUMN IF NOT EXISTS posting_date_corrected BOOLEAN;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE shift_closes ADD COLUMN IF NOT EXISTS posting_date DATE,
  ADD COLUMN IF NOT EXISTS posting_date_corrected BOOLEAN;
COMMIT;

-- ---------------------------------------------------------------------------
-- 3. The yes or no stored on the shift
-- ---------------------------------------------------------------------------
BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE shifts ADD COLUMN IF NOT EXISTS posts_drawer_cash BOOLEAN;
ALTER TABLE shifts DROP CONSTRAINT IF EXISTS shifts_posts_drawer_cash_cash_up_only;
ALTER TABLE shifts
  ADD CONSTRAINT shifts_posts_drawer_cash_cash_up_only
    CHECK (source = 'cash_up' OR posts_drawer_cash IS NULL) NOT VALID;

-- The 0070 body; the only change is `posts_drawer_cash` in the columns an adoption may set.
CREATE OR REPLACE FUNCTION shifts_cash_up_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
DECLARE
  cash_up_columns CONSTANT text[] := ARRAY['source', 'currency_code', 'opening_float',
    'business_date', 'received_at', 'recorded_by_user_id', 'payload_hash', 'updated_at',
    'frozen_policy_source', 'frozen_policy_revision_id', 'frozen_policy_mode',
    'frozen_policy_limit_amount', 'frozen_policy_currency_code', 'frozen_policy_flags',
    'posts_drawer_cash'];
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'shifts holds cash-up facts: TRUNCATE is not permitted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.source = 'cash_up' AND NEW.lifecycle_state <> 'open' THEN
      RAISE EXCEPTION 'a cash-up shift is recorded open; it closes with its close'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.source = 'cash_up' THEN
      RAISE EXCEPTION 'a cash-up shift is never deleted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE of a legacy row.
  IF OLD.source = 'legacy' THEN
    IF NEW.source = 'legacy' THEN
      RETURN NEW;
    END IF;
    -- Adoption: open legacy → open cash_up, every cash-up column set, and
    -- nothing else changed (id, tenant, store, device, opened_at, opening
    -- user, lifecycle, created_at).
    IF OLD.lifecycle_state = 'open'
       AND NEW.lifecycle_state = 'open'
       AND NEW.currency_code IS NOT NULL AND NEW.opening_float IS NOT NULL
       AND NEW.business_date IS NOT NULL AND NEW.received_at IS NOT NULL
       AND NEW.recorded_by_user_id IS NOT NULL AND NEW.payload_hash IS NOT NULL
       AND (to_jsonb(NEW) - cash_up_columns) = (to_jsonb(OLD) - cash_up_columns) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a legacy shift is adopted only while open, setting the cash-up columns only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- UPDATE of a cash_up row.
  IF NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'a cash-up shift never becomes legacy'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.lifecycle_state = 'open'
     AND NEW.lifecycle_state IN ('closed', 'closed_forced')
     AND (to_jsonb(NEW) - 'lifecycle_state' - 'updated_at')
         = (to_jsonb(OLD) - 'lifecycle_state' - 'updated_at')
     AND (EXISTS (
           SELECT 1 FROM public.shift_closes c
            WHERE c.shift_id = NEW.shift_id
              AND c.tenant_id = NEW.tenant_id
              AND c.close_kind = CASE NEW.lifecycle_state
                                   WHEN 'closed' THEN 'normal'
                                   ELSE 'forced' END)
          OR (NEW.lifecycle_state = 'closed_forced'
              AND EXISTS (
                SELECT 1 FROM public.shift_forced_closes f
                 WHERE f.shift_id = NEW.shift_id
                   AND f.tenant_id = NEW.tenant_id))) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'a cash-up shift only moves open → closed once, with its close recorded'
    USING ERRCODE = 'insufficient_privilege';
END
$$;

COMMIT;

-- ---------------------------------------------------------------------------
-- 4. No fact of a shift that posts is recorded without its day (55000)
-- ---------------------------------------------------------------------------
-- AFTER INSERT: the shift row is locked by the *_require_open_shift triggers, and a foreign shift is left to the FK / RLS.
CREATE OR REPLACE FUNCTION drawer_cash_posting_day_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_posts boolean;
BEGIN
  SELECT s.posts_drawer_cash IS TRUE INTO v_posts
    FROM public.shifts s
   WHERE s.shift_id = NEW.shift_id
     AND s.tenant_id = NEW.tenant_id;
  -- A close whose drawer agreed has nothing to post.
  IF TG_TABLE_NAME = 'shift_closes' THEN
    v_posts := v_posts AND NEW.variance <> 0;
  END IF;
  IF v_posts IS DISTINCT FROM (NEW.posting_date IS NOT NULL)
     OR (NEW.posting_date IS NULL) <> (NEW.posting_date_corrected IS NULL) THEN
    RAISE EXCEPTION 'shift %: posting_date does not follow posts_drawer_cash', NEW.shift_id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NULL;
END
$$;

BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE TRIGGER shift_cash_movements_posting_day
  AFTER INSERT ON shift_cash_movements
  FOR EACH ROW EXECUTE FUNCTION drawer_cash_posting_day_guard();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE TRIGGER shift_closes_posting_day
  AFTER INSERT ON shift_closes
  FOR EACH ROW EXECUTE FUNCTION drawer_cash_posting_day_guard();
COMMIT;

-- ---------------------------------------------------------------------------
-- 5. erpnext_posting_status: the kind
-- ---------------------------------------------------------------------------
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape;

ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive',
                    'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                    'opening_stock', 'opening_ledger', 'drawer_cash')) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive',
                     'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                     'opening_stock', 'opening_ledger', 'drawer_cash')
            AND sale_id IS NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)
        OR (kind IN ('sale_post', 'reversal')
            AND sale_id IS NOT NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)) NOT VALID;

COMMIT;

-- Validation under SHARE UPDATE EXCLUSIVE (reads and writes continue).
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_count_shape;
ALTER TABLE shifts VALIDATE CONSTRAINT shifts_posts_drawer_cash_cash_up_only;

COMMIT;
