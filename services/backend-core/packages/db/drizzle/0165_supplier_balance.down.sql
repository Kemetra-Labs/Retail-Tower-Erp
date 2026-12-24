-- 0165_supplier_balance.down.sql -- reverses 0165_supplier_balance.sql (RTV-42).
--
-- REFUSES while a payment used supplier credit (the record of what was paid) or an open posting waits for another one
-- (dropping the wait would let ERPNext get them in the wrong order). Requests and readings are dropped: ERPNext holds
-- the figures and a new reading brings them back. Roll the runtime back first.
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
  IF to_regclass('public.supplier_payment_credits') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE supplier_payment_credits, erpnext_posting_waits IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    SELECT (SELECT count(*) FROM supplier_payment_credits WHERE tenant_id = t)
         + (SELECT count(*) FROM erpnext_posting_waits w JOIN erpnext_posting_status s ON s.id = w.intent_id
             WHERE w.tenant_id = t AND s.status NOT IN ('posted', 'verified_noop', 'permanently_rejected'))
      INTO m;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0165 down refused: % payment credit(s) or waiting posting(s) exist', n;
  END IF;
END
$$;

DROP INDEX IF EXISTS idx_supplier_returns_invoice;
DROP TABLE IF EXISTS supplier_payment_credits;
DROP TABLE IF EXISTS erpnext_posting_waits;
DROP TABLE IF EXISTS erpnext_supplier_balance_totals;
DROP TABLE IF EXISTS erpnext_supplier_balance_documents;
DROP TABLE IF EXISTS erpnext_supplier_balance_requests;

COMMIT;
