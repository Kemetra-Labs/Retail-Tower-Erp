-- 0158_books_cutover — Jira RT-1702 (W10 RT-1684 slice II, `[GATED: migration]`). Owner decision of 2026-12-04 on
-- RT-1684 (comment 19798): the opening write family is approved for LAB AND SYNTHETIC TENANTS ONLY. Plan Confluence
-- 105742337; contract console-books-cutover.openapi.yaml 1.1.0-draft, posting kinds posting-feed.yaml 1.21.0-draft.
--
-- A tenant's previous books enter ERPNext once, on one cutover date: counted opening stock per store, open customer
-- and supplier invoices, and the residual balances, signed by the tenant's accountant.
--
-- Changes:
--   1. books_cutover_batches: one row per submitted opening balance batch (append-only: SELECT and INSERT policies
--      only). A batch that ended failed before any document posted may be replaced by a new batch naming it in
--      `replaces_batch_id`; the two partial unique indexes keep the chain linear (one first batch per tenant, at most
--      one replacement per batch), the database backstop of the 409 `books_cutover_changed_concurrently`.
--   2. books_cutover_parts: the frozen posting body of each work item of a batch (one `opening_stock` part per 500
--      lines of a store, one `opening_ledger` per batch) and the posting row it feeds. Append-only too.
--   3. erpnext_posting_status: `kind` gains `opening_stock` and `opening_ledger` (RT-1703); both join the "no sale, no
--      count columns" arm of the shape CHECK; `opening_ledger` has no store. The unique (tenant, external_id) key of
--      the opening kinds is migration 0159 (built CONCURRENTLY).
--
-- Money and quantities live only in the frozen JSONB bodies (exact decimal strings, as the contract carries them);
-- Backend-Core never derives a ledger amount from them after the submit.
--
-- Locking (the 0154 pattern): the first transaction creates the two empty tables and swaps the posting CHECKs NOT
-- VALID (metadata only, no scan); the second validates them under SHARE UPDATE EXCLUSIVE. Every existing posting row
-- has an existing kind and the shape it already had, so validation always passes.
-- Re-runnable: every CREATE is IF NOT EXISTS and every constraint or policy is dropped IF EXISTS first.
-- Rollback: 0158_books_cutover.down.sql, after 0159 down. It refuses while any batch or opening posting row exists.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. books_cutover_batches
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS books_cutover_batches (
  id                      UUID        PRIMARY KEY,
  tenant_id               UUID        NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  cutover_date            DATE        NOT NULL,
  currency_code           CHAR(3)     NOT NULL,
  -- The failed batch this one replaces; NULL for the tenant's first batch.
  replaces_batch_id       UUID,
  stock_part_count        INTEGER     NOT NULL,
  receivable_count        INTEGER     NOT NULL,
  payable_count           INTEGER     NOT NULL,
  journal_line_count      INTEGER     NOT NULL,
  accountant_name         TEXT        NOT NULL,
  accountant_signed_on    DATE        NOT NULL,
  accountant_file_sha256  TEXT        NOT NULL,
  submitted_by_user_id    UUID        NOT NULL,
  submitted_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_books_cutover_batches_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_books_cutover_batches_replaces
    FOREIGN KEY (replaces_batch_id, tenant_id) REFERENCES books_cutover_batches (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT books_cutover_batches_currency_format CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT books_cutover_batches_counts
    CHECK (stock_part_count BETWEEN 0 AND 2000 AND receivable_count BETWEEN 0 AND 1000
       AND payable_count BETWEEN 0 AND 1000 AND journal_line_count BETWEEN 0 AND 500),
  CONSTRAINT books_cutover_batches_accountant
    CHECK (char_length(accountant_name) BETWEEN 1 AND 140 AND accountant_file_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT books_cutover_batches_not_self CHECK (replaces_batch_id IS NULL OR replaces_batch_id <> id)
);

-- One first batch per tenant, and at most one replacement of any batch: the chain stays linear, so its one head is the
-- tenant's latest batch. The table is new and empty, so building these here holds no lock on live data.
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_books_cutover_batches_first"
  ON books_cutover_batches (tenant_id) WHERE replaces_batch_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_books_cutover_batches_replaces"
  ON books_cutover_batches (replaces_batch_id) WHERE replaces_batch_id IS NOT NULL;

ALTER TABLE books_cutover_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE books_cutover_batches FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS books_cutover_batches_tenant_read ON books_cutover_batches;
DROP POLICY IF EXISTS books_cutover_batches_tenant_insert ON books_cutover_batches;
DROP POLICY IF EXISTS books_cutover_batches_platform_read ON books_cutover_batches;

CREATE POLICY books_cutover_batches_tenant_read ON books_cutover_batches
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY books_cutover_batches_tenant_insert ON books_cutover_batches
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

-- A platform admin reads (the rollback guard, support); nobody but the tenant's owner writes.
CREATE POLICY books_cutover_batches_platform_read ON books_cutover_batches
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');

-- ---------------------------------------------------------------------------
-- 2. books_cutover_parts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS books_cutover_parts (
  -- The partRef of an `opening_stock` part; a fresh id for the `opening_ledger` (its wire key is the batch id).
  id                 UUID        PRIMARY KEY,
  tenant_id          UUID        NOT NULL,
  batch_id           UUID        NOT NULL,
  kind               TEXT        NOT NULL,
  store_id           UUID,
  part_index         INTEGER,
  body               JSONB       NOT NULL,
  payload_hash       CHAR(64)    NOT NULL,
  posting_status_id  UUID        NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_books_cutover_parts_batch
    FOREIGN KEY (batch_id, tenant_id) REFERENCES books_cutover_batches (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_books_cutover_parts_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_books_cutover_parts_posting
    FOREIGN KEY (posting_status_id, tenant_id) REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT uq_books_cutover_parts_posting UNIQUE (posting_status_id),
  CONSTRAINT books_cutover_parts_shape
    CHECK ((kind = 'opening_stock' AND store_id IS NOT NULL AND part_index IS NOT NULL AND part_index >= 1)
        OR (kind = 'opening_ledger' AND store_id IS NULL AND part_index IS NULL)),
  CONSTRAINT books_cutover_parts_hash_format CHECK (payload_hash ~ '^[0-9a-f]{64}$')
);

-- The feed's holds and the status read: a batch's parts, and a store's parts.
CREATE INDEX IF NOT EXISTS idx_books_cutover_parts_batch ON books_cutover_parts (batch_id, kind, part_index);
CREATE INDEX IF NOT EXISTS idx_books_cutover_parts_store ON books_cutover_parts (tenant_id, store_id)
  WHERE store_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_books_cutover_parts_ledger"
  ON books_cutover_parts (batch_id) WHERE kind = 'opening_ledger';

ALTER TABLE books_cutover_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE books_cutover_parts FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS books_cutover_parts_tenant_read ON books_cutover_parts;
DROP POLICY IF EXISTS books_cutover_parts_tenant_insert ON books_cutover_parts;
DROP POLICY IF EXISTS books_cutover_parts_platform_read ON books_cutover_parts;

CREATE POLICY books_cutover_parts_tenant_read ON books_cutover_parts
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY books_cutover_parts_tenant_insert ON books_cutover_parts
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY books_cutover_parts_platform_read ON books_cutover_parts
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');

-- ---------------------------------------------------------------------------
-- 3. erpnext_posting_status: the two opening kinds
-- ---------------------------------------------------------------------------
ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_store_required;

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
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)) NOT VALID,
  -- An opening ledger posts the whole Company's balances: it has no store.
  ADD CONSTRAINT erpnext_posting_status_store_required
    CHECK (store_id IS NOT NULL OR kind IN ('purchase_invoice', 'supplier_payment', 'opening_ledger')) NOT VALID;

COMMIT;

-- Second transaction: validation under SHARE UPDATE EXCLUSIVE (reads and writes continue).
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_count_shape;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_store_required;

COMMIT;
