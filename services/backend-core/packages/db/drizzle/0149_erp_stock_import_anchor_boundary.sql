-- 0149_erp_stock_import_anchor_boundary.sql
--
-- RT-1630 (RT-1384 Option B, DC-8 settle margin). [GATED] migration, owner-authorized: the owner decision is
-- RT-1384 comment 17130 (2026-11-15); the implementation, PR and merge are authorized by the owner in the project
-- thread on 2026-12-03 ("pr and merge authorized"), recorded on RT-1630 and in the PR body.
--
-- Adds the finding kind `anchor_boundary` to `erp_stock_import_findings`. DC-8 (RT-1288) treats an ERP Stock Ledger
-- row as covered by the store anchor when its `creation` is at or before the anchor's `snapshot_read_at`. Commit
-- order is not creation order: a row created just before the Bin read and committed after it is not in the Bin.
-- Backend-Core now records a row whose `creation` is in (`snapshot_read_at` - the run's `settle_seconds`,
-- `snapshot_read_at`] as this finding for manual review. Such a finding creates no effect and never changes an
-- anchor.
--
-- Source-of-truth artifacts:
--   - services/backend-core/apps/api/src/catalog/erpnext-stock-import/stock-import.ingest.ts
--   - packages/db/__tests__/migration/0149-erp-stock-import-anchor-boundary.spec.ts
--
-- Widening a CHECK: every existing row stays valid, no data changes, no contract change (the kind is not in any
-- OpenAPI enum). Transaction 1 swaps the CHECK as NOT VALID (a short ACCESS EXCLUSIVE, metadata only);
-- transaction 2 validates it (SHARE UPDATE EXCLUSIVE; readers and writers go on). Re-runnable: each ADD follows its
-- own DROP. Reversal: 0149_erp_stock_import_anchor_boundary.down.sql refuses while an `anchor_boundary` finding
-- exists.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erp_stock_import_findings
  DROP CONSTRAINT IF EXISTS erp_stock_import_findings_kind_allowed;
ALTER TABLE erp_stock_import_findings
  ADD CONSTRAINT erp_stock_import_findings_kind_allowed
    CHECK (kind IN (
      'unattributed_erp_movement',  -- no Retail provenance and not an ERP-owned family (901)
      'unknown_item',               -- the ERPNext Item maps to no single confirmed product
      'uom_mismatch',               -- stock_uom differs from the product's established unit
      'unmapped_warehouse',         -- the Connector refused: ERPNext has no such warehouse
      'unkeyable_row',              -- no voucherDetailNo: no DC-4 key can be built
      'quantity_precision',         -- more fractional digits than the effect journal keeps
      'duplicate_effect_key',       -- a second row under an existing DC-4 key
      'tracking_mismatch',          -- the Batch belongs to another product, or a tracked row lacks one
      'anchor_boundary'             -- created within the settle margin before the anchor's Bin read (RT-1630)
    )) NOT VALID;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erp_stock_import_findings VALIDATE CONSTRAINT erp_stock_import_findings_kind_allowed;

COMMIT;
