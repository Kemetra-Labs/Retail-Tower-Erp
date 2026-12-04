-- 0156_tenant_vat_setting.down.sql — reverses 0156_tenant_vat_setting.sql (RT-1694 slice 2).
--
-- Run 0157 down first (the runner does, in reverse order).
--
-- ONE transaction. It first takes ACCESS EXCLUSIVE on both tables (lock_timeout 2s), so no writer can add a revision
-- or a VAT-carrying request between the check and the drop, then REFUSES (SQLSTATE P0001) while any VAT setting
-- revision or any provisioning request carrying a VAT value (or of kind `tenant.vat.apply`) exists: a revision is the
-- audited record of what the owner chose for the tenant's books. Roll the runtime back first, then remove those rows
-- by hand with the owner's approval.
--
-- Both tables are FORCE RLS and the migration owner is NOSUPERUSER; each has a platform-admin SELECT policy (0109 for
-- the requests, 0156 for the revisions), so the transaction-local platform-admin flag admits every row.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE erp_provisioning_request IN ACCESS EXCLUSIVE MODE;

-- Re-runnable: a second run (the table and columns already gone) only re-asserts the old CHECKs. PL/pgSQL plans a
-- statement when it first runs, so a branch that names the dropped table or columns is never planned then.
DO $$
DECLARE
  n bigint;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  IF to_regclass('tenant_vat_setting_revisions') IS NOT NULL THEN
    LOCK TABLE tenant_vat_setting_revisions IN ACCESS EXCLUSIVE MODE;
    SELECT count(*) INTO n FROM tenant_vat_setting_revisions;
    IF n > 0 THEN
      RAISE EXCEPTION '0156 down refused: % VAT setting revision(s) exist', n;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'erp_provisioning_request' AND column_name = 'vat_registered') THEN
    EXECUTE 'SELECT count(*) FROM erp_provisioning_request
              WHERE kind = ''tenant.vat.apply'' OR vat_registered IS NOT NULL OR vat_revision_id IS NOT NULL'
       INTO n;
  ELSE
    SELECT count(*) INTO n FROM erp_provisioning_request WHERE kind = 'tenant.vat.apply';
  END IF;
  IF n > 0 THEN
    RAISE EXCEPTION '0156 down refused: % provisioning request(s) carry a VAT value', n;
  END IF;
  PERFORM set_config('app.is_platform_admin', 'false', true);
END
$$;

ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS erp_provisioning_request_vat_shape;
ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS fk_erp_provisioning_request_vat_revision;
ALTER TABLE erp_provisioning_request DROP COLUMN IF EXISTS vat_revision_id;
ALTER TABLE erp_provisioning_request DROP COLUMN IF EXISTS vat_registered;

-- The 0109 kind CHECK and the 0136 routing CHECK, as they were. No row has the new kind (checked above), so both
-- hold at once and are added valid.
ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS erp_provisioning_request_kind_valid;
ALTER TABLE erp_provisioning_request
  ADD CONSTRAINT erp_provisioning_request_kind_valid
    CHECK (kind IN ('tenant.provision', 'store.provision', 'credential.rotate'));

ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS erp_provisioning_request_rotation_shape;
ALTER TABLE erp_provisioning_request
  ADD CONSTRAINT erp_provisioning_request_rotation_shape
    CHECK ((kind = 'credential.rotate') = (routed_host_label IS NOT NULL)
           AND (kind = 'credential.rotate') = (rotation_trigger IS NOT NULL)
           AND (kind <> 'credential.rotate' OR connector_registration_id IS NOT NULL)
           AND (routed_host_label IS NULL
                OR (routed_host_label ~ '^[a-z0-9][a-z0-9-]*$' AND length(routed_host_label) <= 64))
           AND (rotation_trigger IS NULL OR rotation_trigger IN ('forced', 'scheduled')));

DROP TABLE IF EXISTS tenant_vat_setting_revisions;

COMMIT;
