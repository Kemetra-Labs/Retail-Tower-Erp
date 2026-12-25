-- 0193_erpnext_batch_reported_expiry — Jira RTV-131 (`[GATED: migration]`). The expiry date ERPNext last reported for a
-- batch, kept on its edge-map row.
--
--   erp_expiry_date      The Batch's expiry in ERPNext (NULL: it has none, or nothing was read yet).
--   erp_expiry_read_at   When the Connector read it. NULL: nothing was read yet. An older read never replaces a newer one.
--   erp_expiry_store_id  The store whose read it was. A store that left ERPNext no longer answers.
--
-- Written by the worker's stock run and by the birth of an identity from a stock import row. It replaces reading the
-- newest reports back (RTV-121), which forgot a sold-out batch after 100 runs: about four days with hourly runs.
--
-- Isolation: an UPDATE tenant policy (0045's empty-GUC CASE). The domain role is granted UPDATE on these three columns
-- only (docs/operations/sql/tracking-identity-birth-domain-grants.sql), so the edge itself stays immutable.
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. A date, an instant and a store id.
--
-- One backfill: each batch takes the newest date already stored in a complete stock-run report, so nothing ERPNext has
-- said is forgotten by the upgrade (RTV-121 reads these columns).
--
-- Locks: two transactions. The first adds three nullable columns (no rewrite) and one CHECK over rows that all hold NULL,
-- lock_timeout 5s. The second backfills without that table lock: per tenant under its GUC (FORCE row-level security
-- stays on), and only rows with no date yet, so it can run again.
--
-- Rollback: 0193_erpnext_batch_reported_expiry.down.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_tracking_map
  ADD COLUMN IF NOT EXISTS erp_expiry_date     DATE,
  ADD COLUMN IF NOT EXISTS erp_expiry_read_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS erp_expiry_store_id UUID;

ALTER TABLE erpnext_tracking_map DROP CONSTRAINT IF EXISTS erpnext_tracking_map_erp_expiry_shape;
ALTER TABLE erpnext_tracking_map
  ADD CONSTRAINT erpnext_tracking_map_erp_expiry_shape
    CHECK ((erp_expiry_read_at IS NULL) = (erp_expiry_store_id IS NULL)
           AND (erp_expiry_date IS NULL OR erp_expiry_read_at IS NOT NULL));

DROP POLICY IF EXISTS erpnext_tracking_map_tenant_update ON erpnext_tracking_map;
CREATE POLICY erpnext_tracking_map_tenant_update ON erpnext_tracking_map
  FOR UPDATE
  USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid
    END)
  WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid
    END);

COMMIT;

BEGIN;

DO $$
DECLARE
  t uuid;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    WITH listed AS (
      SELECT DISTINCT ON (b.value->'batchRef'->>'name')
             b.value->'batchRef'->>'name' AS batch,
             NULLIF(b.value->>'expiryDate', '')::date AS expiry_date,
             (run.summary->'bin_view_report'->>'readAt')::timestamptz AS read_at, run.store_id
        FROM erpnext_reconciliation_run run
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(run.summary->'bin_view_report'->'entries', '[]'::jsonb)) AS e(value)
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(e.value->'tracking'->'batches', '[]'::jsonb)) AS b(value)
       WHERE run.tenant_id = t AND run.kind = 'stock'
         AND jsonb_typeof(run.summary->'bin_view_report') = 'object'
         AND (run.summary->'bin_view_report'->'complete') IS DISTINCT FROM 'false'::jsonb
         AND run.summary->'bin_view_report'->>'readAt' IS NOT NULL
         AND b.value->'batchRef'->>'name' IS NOT NULL
       ORDER BY b.value->'batchRef'->>'name', read_at DESC
    )
    UPDATE erpnext_tracking_map m
       SET erp_expiry_date = listed.expiry_date, erp_expiry_read_at = listed.read_at,
           erp_expiry_store_id = listed.store_id
      FROM listed
     WHERE m.tenant_id = t AND m.kind = 'batch' AND m.erpnext_ref = listed.batch
       AND m.erp_expiry_read_at IS NULL;
  END LOOP;
END;
$$;

COMMIT;
