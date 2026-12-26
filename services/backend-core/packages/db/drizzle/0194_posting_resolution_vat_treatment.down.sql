-- 0194_posting_resolution_vat_treatment.down.sql
--
-- RTV-133: rollback for 0194_posting_resolution_vat_treatment.sql. Drops the
-- CHECK and the column. Roll the api and the worker back first: they
-- write it, and the posting feed fails without it, whatever the switch says.
--
-- It does not refuse while categories are recorded: the code before 0194 posts
-- without them. They are lost, though, and a later UP reads every sale made
-- before it as `unclassified`. So do not run it once
-- RT_VAT_LINE_TREATMENT_ENABLED has been turned on without a backup.
--
-- Rerunnable. Supports the UP -> DOWN -> UP round-trip of
-- packages/db/__tests__/migration/0194-posting-resolution-vat-treatment.spec.ts.
BEGIN;
ALTER TABLE erpnext_posting_resolution
  DROP CONSTRAINT IF EXISTS erpnext_posting_resolution_vat_treatment_valid,
  DROP COLUMN IF EXISTS vat_treatment;
COMMIT;
