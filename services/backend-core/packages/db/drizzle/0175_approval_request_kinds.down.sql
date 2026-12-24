-- Down of 0175_approval_request_kinds (RTV-46). Refused while a request of a new kind, or an overlap with one, is stored:
-- 0167 cannot hold it. Safe to run twice.

BEGIN;

SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
BEGIN
  IF to_regclass('public.supplier_return_requests') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE write_off_requests, write_off_request_lines, write_off_request_overlaps, write_off_records,
             supplier_return_requests, supplier_return_request_lines, transfer_short_close_requests IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    SELECT (SELECT count(*) FROM write_off_requests WHERE tenant_id = t AND kind <> 'write_off')
         + (SELECT count(*) FROM write_off_request_overlaps WHERE tenant_id = t AND kind = 'supplier_return')
      INTO m;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0175 down refused: % row(s) of supplier return or short close requests are stored', n
      USING HINT = 'Requests and their evidence are kept.';
  END IF;
END
$$;

DROP TABLE IF EXISTS transfer_short_close_requests;
DROP TABLE IF EXISTS supplier_return_request_lines;
DROP TABLE IF EXISTS supplier_return_requests;
DROP TRIGGER IF EXISTS write_off_records_request_kind ON write_off_records;
DROP FUNCTION IF EXISTS write_off_records_request_kind();

ALTER TABLE write_off_request_overlaps
  DROP CONSTRAINT IF EXISTS write_off_request_overlaps_kind,
  DROP CONSTRAINT IF EXISTS write_off_request_overlaps_waiting,
  ADD CONSTRAINT write_off_request_overlaps_kind CHECK (kind IN ('write_off', 'move', 'count')),
  ADD CONSTRAINT write_off_request_overlaps_waiting CHECK (committed OR kind = 'write_off');

ALTER TABLE write_off_request_lines
  DROP CONSTRAINT IF EXISTS write_off_request_lines_no,
  DROP CONSTRAINT IF EXISTS write_off_request_lines_kind,
  DROP CONSTRAINT IF EXISTS write_off_request_lines_shortage_product,
  ADD CONSTRAINT write_off_request_lines_no CHECK (line_no BETWEEN 1 AND 100),
  ADD CONSTRAINT write_off_request_lines_kind CHECK (kind IN ('event', 'counted_shortage')),
  ADD CONSTRAINT write_off_request_lines_shortage_product
    CHECK (kind <> 'counted_shortage' OR tenant_product_ref IS NOT NULL);

ALTER TABLE write_off_requests
  DROP CONSTRAINT IF EXISTS write_off_requests_kind,
  DROP CONSTRAINT IF EXISTS write_off_requests_barred,
  DROP CONSTRAINT IF EXISTS write_off_requests_barred_never_approves,
  DROP CONSTRAINT IF EXISTS write_off_requests_replaces_kind,
  DROP CONSTRAINT IF EXISTS write_off_requests_cause,
  DROP COLUMN IF EXISTS kind,
  DROP COLUMN IF EXISTS barred_approver_id,
  ADD CONSTRAINT write_off_requests_cause CHECK (
    (state = 'recorded' AND approval_cause IS NULL)
    OR (state <> 'recorded' AND approval_cause IS NOT NULL
        AND approval_cause IN ('always', 'unknown_value', 'over_limit', 'held_stock')));

COMMIT;
