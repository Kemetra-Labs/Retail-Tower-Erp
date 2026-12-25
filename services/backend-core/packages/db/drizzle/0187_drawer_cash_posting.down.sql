-- Rollback of 0187_drawer_cash_posting (RTV-111). Run 0188 down first (the runner does, in reverse order).
--
-- REFUSES (SQLSTATE P0001) while any shift is recorded as posting its drawer cash, or any drawer cash posting row
-- exists: the columns are the only record of which facts belong in ERPNext and on which day. Back them up and remove
-- them explicitly first, with the owner's approval. A settings row alone does not refuse: it holds only a switch.
--
-- The tables are FORCE ROW LEVEL SECURITY and the production migration owner is not a superuser, so the guard reads
-- under each tenant's app.current_tenant (the 0070 pattern); a bare SELECT would see no rows. `tenants` is FORCE RLS too:
-- app.is_platform_admin lists it, and the nil tenant keeps its policy's cast valid.
-- Re-runnable: a second run (the columns already gone) only re-asserts the 0070 guard and the 0158 CHECKs.
--
--   1. the full guard, under ordinary row locks only: posting keeps running;
--   2. under ACCESS EXCLUSIVE on shifts, the shift count again closes the race with a shift opened after step 1 (every
--      posting row belongs to such a shift); then the drops and the 0070 guard;
--   3. the 0158 posting CHECKs, NOT VALID, then validated: a posting row written by hand meanwhile fails here (23514).

BEGIN;

DO $$
DECLARE
  t uuid;
  n bigint;
  rows_found bigint := 0;
  has_column boolean := EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shifts' AND column_name = 'posts_drawer_cash');
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    IF has_column THEN
      EXECUTE 'SELECT count(*) FROM shifts WHERE tenant_id = $1 AND posts_drawer_cash' INTO n USING t;
      rows_found := rows_found + n;
    END IF;
    EXECUTE 'SELECT count(*) FROM erpnext_posting_status WHERE tenant_id = $1 AND kind = ''drawer_cash''' INTO n USING t;
    rows_found := rows_found + n;
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0187 down refused: % shift(s) that post drawer cash or drawer cash posting row(s) exist; back up and remove them explicitly first', rows_found;
  END IF;
END
$$;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE shifts IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  t uuid;
  n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'shifts' AND column_name = 'posts_drawer_cash') THEN
    PERFORM set_config('app.is_platform_admin', 'true', true);
    PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
    FOR t IN SELECT id FROM tenants LOOP
      PERFORM set_config('app.current_tenant', t::text, true);
      EXECUTE 'SELECT count(*) FROM shifts WHERE tenant_id = $1 AND posts_drawer_cash' INTO n USING t;
      IF n > 0 THEN
        RAISE EXCEPTION '0187 down refused: % shift(s) that post drawer cash were opened during the rollback', n;
      END IF;
    END LOOP;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS shift_closes_posting_day ON shift_closes;
DROP TRIGGER IF EXISTS shift_cash_movements_posting_day ON shift_cash_movements;
DROP FUNCTION IF EXISTS drawer_cash_posting_day_guard();
ALTER TABLE shift_closes DROP COLUMN IF EXISTS posting_date_corrected, DROP COLUMN IF EXISTS posting_date;
ALTER TABLE shift_cash_movements DROP COLUMN IF EXISTS posting_date_corrected, DROP COLUMN IF EXISTS posting_date;
ALTER TABLE shifts DROP CONSTRAINT IF EXISTS shifts_posts_drawer_cash_cash_up_only;
ALTER TABLE shifts DROP COLUMN IF EXISTS posts_drawer_cash;

-- The 0070 guard, verbatim.
CREATE OR REPLACE FUNCTION shifts_cash_up_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
DECLARE
  cash_up_columns CONSTANT text[] := ARRAY['source', 'currency_code', 'opening_float',
    'business_date', 'received_at', 'recorded_by_user_id', 'payload_hash', 'updated_at',
    'frozen_policy_source', 'frozen_policy_revision_id', 'frozen_policy_mode',
    'frozen_policy_limit_amount', 'frozen_policy_currency_code', 'frozen_policy_flags'];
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

DROP TABLE IF EXISTS tenant_drawer_cash_settings;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- The 0158 CHECKs, as they were.
ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape;

ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive',
                    'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                    'opening_stock', 'opening_ledger')) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive',
                     'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                     'opening_stock', 'opening_ledger')
            AND sale_id IS NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)
        OR (kind IN ('sale_post', 'reversal')
            AND sale_id IS NOT NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)) NOT VALID;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_count_shape;

COMMIT;
