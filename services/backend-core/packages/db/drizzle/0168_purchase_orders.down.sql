-- 0168_purchase_orders.down.sql -- reverses 0168_purchase_orders.sql (RTV-59).
--
-- REFUSES while an order exists: it is the only record of what was ordered. Roll the runtime back first.
--
-- The tables are FORCE RLS and the production migration owner is not a superuser, so the guard reads under each
-- tenant's app.current_tenant (the 0154 pattern). Rerunnable: a second run finds nothing.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
BEGIN
  IF to_regclass('public.purchase_orders') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE purchase_orders IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    SELECT count(*) INTO m FROM purchase_orders WHERE tenant_id = t;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0168 down refused: % purchase order(s) exist', n;
  END IF;
END
$$;

ALTER TABLE IF EXISTS goods_receipt_lines
  DROP COLUMN IF EXISTS order_counted_quantity,
  DROP COLUMN IF EXISTS purchase_order_line_id;
ALTER TABLE IF EXISTS goods_receipts DROP COLUMN IF EXISTS purchase_order_id;
DROP TABLE IF EXISTS purchase_order_lines;
DROP TABLE IF EXISTS purchase_orders;
ALTER TABLE IF EXISTS tenant_purchasing_settings
  DROP COLUMN IF EXISTS orders_changed_by,
  DROP COLUMN IF EXISTS orders_changed_at,
  DROP COLUMN IF EXISTS orders_enabled;

COMMIT;
