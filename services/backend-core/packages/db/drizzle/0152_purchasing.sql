-- 0152_purchasing — Jira RT-1691 (W10 I-10b, Epic RT-1653; [GATED: migration] under the owner decision on RT-1686,
-- 2026-12-03, comment 19679, Mediate; plan Confluence 105381890 sections 4 and 6; contract RT-1690,
-- console-purchasing.openapi.yaml 1.0.0-draft; posting kinds RT-1692, posting-feed.yaml 1.19.0-draft).
--
-- The cost side of the tenant books: suppliers, goods received, supplier invoices, supplier payments and returns to a
-- supplier. Backend-Core is the record of these events and of the operational stock they move; ERPNext (through the
-- Connector) is the accounting engine. Every document is an append-only fact: the only columns that ever change after
-- the insert are the derived ones (a receipt's billing link and a line's returned quantity, an invoice's paid amount,
-- the frozen ERP references and the posting link written when the posting intent is created).
--
-- Everything is additive and dark: `tenant_purchasing_settings.posting_enabled` defaults to false, so no posting
-- intent is written for any tenant until it is activated (the Console answers `posting: not_enabled`).
--
-- Changes:
--   1. tenant_purchasing_settings: the per-tenant purchase posting switch (+ who/when).
--   2. suppliers: the tenant's suppliers (a Tenant Catalog entity mirrored to the ERPNext Supplier by the Connector).
--   3. goods_receipts, goods_receipt_lines: goods received at a store, at their cost excluding VAT.
--   4. supplier_invoices, supplier_invoice_lines: a supplier invoice that bills receipts or receives and bills in one.
--   5. supplier_payments, supplier_payment_allocations: a payment that settles posted invoices.
--   6. supplier_returns, supplier_return_lines: goods returned to their supplier against one receipt.
--   7. erpnext_posting_status: `kind` gains the four purchase kinds (RT-1692); the shape CHECK becomes four-way (a
--      purchase row carries neither a sale nor the count columns); `store_id` becomes nullable for the two kinds that
--      have no store (an invoice that bills receipts and a bank-transfer payment). The unique (tenant, external_id) key
--      of the purchase kinds is migration 0153 (built CONCURRENTLY).
--   8. stock_movements: two Retail-origin Business Event types, `purchase_receipt` and `purchase_return`.
--
-- Money: unit costs, line costs and invoice amounts are NUMERIC(19,6) exact decimals (the contract's money pattern);
-- quantities are NUMERIC(19,4) (the stock ledger's scale).
--
-- Locking: a first transaction creates the new (empty) tables and holds ACCESS EXCLUSIVE on erpnext_posting_status
-- and stock_movements only for metadata changes and the constraint swaps (every new CHECK is NOT VALID: no scan). A
-- SECOND transaction validates them (SHARE UPDATE EXCLUSIVE). Every existing row is a sale, reversal, count or
-- transfer row with a store, and every existing movement has an existing event type, so validation always passes.
-- Rollback: 0152_purchasing.down.sql (refuses while any purchasing document or purchase posting row exists).

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Per-tenant purchase posting switch
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_purchasing_settings (
  tenant_id           UUID        PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  posting_enabled     BOOLEAN     NOT NULL DEFAULT false,
  posting_changed_at  TIMESTAMPTZ,
  posting_changed_by  UUID,
  CONSTRAINT tenant_purchasing_settings_change_pair
    CHECK ((posting_changed_at IS NULL) = (posting_changed_by IS NULL))
);

-- ---------------------------------------------------------------------------
-- 2. Suppliers
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS suppliers (
  id                          UUID        PRIMARY KEY,
  tenant_id                   UUID        NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name                        TEXT        NOT NULL,
  tax_registration_number     TEXT,
  phone                       TEXT,
  default_payment_terms_days  INTEGER,
  note                        TEXT,
  active                      BOOLEAN     NOT NULL DEFAULT true,
  version                     INTEGER     NOT NULL DEFAULT 1,
  created_by                  UUID        NOT NULL,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_suppliers_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT suppliers_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 140 AND name = btrim(name)),
  CONSTRAINT suppliers_tax_registration_number_format
    CHECK (tax_registration_number IS NULL OR tax_registration_number ~ '^[0-9]{9}$'),
  CONSTRAINT suppliers_phone_length CHECK (phone IS NULL OR char_length(phone) BETWEEN 1 AND 32),
  CONSTRAINT suppliers_payment_terms_range
    CHECK (default_payment_terms_days IS NULL OR default_payment_terms_days BETWEEN 0 AND 365),
  CONSTRAINT suppliers_note_length CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT suppliers_version_positive CHECK (version >= 1)
);

-- A name is unique among the tenant's ACTIVE suppliers, ignoring case (409 `supplier_name_taken`).
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_suppliers_active_name"
  ON suppliers (tenant_id, lower(name))
  WHERE active;
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant_name ON suppliers (tenant_id, name, id);

-- ---------------------------------------------------------------------------
-- 3. Goods receipts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS goods_receipts (
  id                        UUID          PRIMARY KEY,
  tenant_id                 UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id                  UUID          NOT NULL,
  supplier_id               UUID          NOT NULL,
  -- The supplier as it was at the receipt (the posting body's frozen PurchaseSupplier).
  supplier_name             TEXT          NOT NULL,
  supplier_tax_registration_number TEXT,
  business_date             DATE          NOT NULL,
  recorded_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  supplier_delivery_note    TEXT,
  note                      TEXT,
  currency_code             CHAR(3)       NOT NULL,
  total_cost                NUMERIC(19,6) NOT NULL,
  -- The supplier invoice that bills this receipt (always in full), once billed.
  invoice_id                UUID,
  -- The ERP stock warehouse of the store, frozen when the posting intent is written.
  erpnext_warehouse_ref     TEXT,
  posting_status_id         UUID,
  created_by                UUID          NOT NULL,
  CONSTRAINT uq_goods_receipts_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_goods_receipts_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_goods_receipts_supplier
    FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_goods_receipts_posting
    FOREIGN KEY (posting_status_id, tenant_id) REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT goods_receipts_text_lengths
    CHECK (char_length(supplier_name) BETWEEN 1 AND 140
       AND (supplier_delivery_note IS NULL OR char_length(supplier_delivery_note) <= 140)
       AND (note IS NULL OR char_length(note) <= 500)
       AND (erpnext_warehouse_ref IS NULL OR char_length(erpnext_warehouse_ref) BETWEEN 1 AND 180)),
  CONSTRAINT goods_receipts_tax_id_format
    CHECK (supplier_tax_registration_number IS NULL OR supplier_tax_registration_number ~ '^[0-9]{9}$'),
  CONSTRAINT goods_receipts_currency_format CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT goods_receipts_total_non_negative CHECK (total_cost >= 0),
  -- A posting intent names the warehouse it was written for.
  CONSTRAINT goods_receipts_posting_has_warehouse
    CHECK (posting_status_id IS NULL OR erpnext_warehouse_ref IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_goods_receipts_store_recorded
  ON goods_receipts (tenant_id, store_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_goods_receipts_supplier
  ON goods_receipts (tenant_id, supplier_id, recorded_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_goods_receipts_posting"
  ON goods_receipts (posting_status_id) WHERE posting_status_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS goods_receipt_lines (
  id                  UUID          PRIMARY KEY,
  tenant_id           UUID          NOT NULL,
  receipt_id          UUID          NOT NULL,
  line_seq            INTEGER       NOT NULL,
  tenant_product_ref  UUID          NOT NULL,
  product_name        TEXT          NOT NULL,
  quantity            NUMERIC(19,4) NOT NULL,
  stocking_unit       TEXT          NOT NULL,
  unit_cost           NUMERIC(19,6) NOT NULL,
  line_cost           NUMERIC(19,6) NOT NULL,
  returned_quantity   NUMERIC(19,4) NOT NULL DEFAULT 0,
  -- The ERPNext Item, frozen when the posting intent is written.
  erpnext_item_ref    TEXT,
  movement_id         UUID          NOT NULL,
  CONSTRAINT uq_goods_receipt_lines_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT uq_goods_receipt_lines_seq UNIQUE (receipt_id, line_seq),
  CONSTRAINT uq_goods_receipt_lines_movement UNIQUE (movement_id),
  CONSTRAINT fk_goods_receipt_lines_receipt
    FOREIGN KEY (receipt_id, tenant_id) REFERENCES goods_receipts (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_goods_receipt_lines_product
    FOREIGN KEY (tenant_product_ref, tenant_id) REFERENCES tenant_products (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_goods_receipt_lines_movement
    FOREIGN KEY (movement_id, tenant_id) REFERENCES stock_movements (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT goods_receipt_lines_seq_range CHECK (line_seq BETWEEN 1 AND 200),
  CONSTRAINT goods_receipt_lines_quantity_positive CHECK (quantity > 0),
  CONSTRAINT goods_receipt_lines_costs_non_negative CHECK (unit_cost >= 0 AND line_cost >= 0),
  -- Returns can never take back more than was received (422 `return_exceeds_received`).
  CONSTRAINT goods_receipt_lines_returned_range CHECK (returned_quantity >= 0 AND returned_quantity <= quantity),
  CONSTRAINT goods_receipt_lines_text_lengths
    CHECK (char_length(product_name) BETWEEN 1 AND 500
       AND char_length(stocking_unit) BETWEEN 1 AND 32
       AND (erpnext_item_ref IS NULL OR char_length(erpnext_item_ref) BETWEEN 1 AND 140))
);

-- ---------------------------------------------------------------------------
-- 4. Supplier invoices
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS supplier_invoices (
  id                        UUID          PRIMARY KEY,
  tenant_id                 UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  basis                     TEXT          NOT NULL,
  supplier_id               UUID          NOT NULL,
  supplier_name             TEXT          NOT NULL,
  supplier_tax_registration_number TEXT,
  supplier_invoice_number   TEXT          NOT NULL,
  invoice_date              DATE          NOT NULL,
  due_date                  DATE          NOT NULL,
  recorded_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  -- The receiving store of a `direct` invoice; none for `receipts`.
  store_id                  UUID,
  currency_code             CHAR(3)       NOT NULL,
  vat_applies               BOOLEAN       NOT NULL,
  net_amount                NUMERIC(19,6) NOT NULL,
  -- The Input VAT ERPNext computed, once posted.
  vat_amount                NUMERIC(19,6),
  supplier_total            NUMERIC(19,6) NOT NULL,
  -- The sum of the recorded payments allocated to this invoice.
  paid_amount               NUMERIC(19,6) NOT NULL DEFAULT 0,
  note                      TEXT,
  erpnext_warehouse_ref     TEXT,
  posting_status_id         UUID,
  created_by                UUID          NOT NULL,
  CONSTRAINT uq_supplier_invoices_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_supplier_invoices_supplier
    FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_invoices_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_invoices_posting
    FOREIGN KEY (posting_status_id, tenant_id) REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_invoices_basis_allowed CHECK (basis IN ('receipts', 'direct')),
  -- A `direct` invoice receives at one store; a `receipts` invoice names none (its receipts do).
  CONSTRAINT supplier_invoices_basis_store CHECK ((basis = 'direct') = (store_id IS NOT NULL)),
  CONSTRAINT supplier_invoices_dates CHECK (due_date >= invoice_date),
  CONSTRAINT supplier_invoices_text_lengths
    CHECK (char_length(supplier_name) BETWEEN 1 AND 140
       AND char_length(supplier_invoice_number) BETWEEN 1 AND 140
       AND (note IS NULL OR char_length(note) <= 500)
       AND (erpnext_warehouse_ref IS NULL OR char_length(erpnext_warehouse_ref) BETWEEN 1 AND 180)),
  CONSTRAINT supplier_invoices_tax_id_format
    CHECK (supplier_tax_registration_number IS NULL OR supplier_tax_registration_number ~ '^[0-9]{9}$'),
  CONSTRAINT supplier_invoices_currency_format CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT supplier_invoices_amounts
    CHECK (net_amount >= 0 AND supplier_total >= 0 AND (vat_amount IS NULL OR vat_amount >= 0)),
  -- Never paid beyond the supplier's total (422 `over_allocated` is the friendly refusal).
  CONSTRAINT supplier_invoices_paid_range CHECK (paid_amount >= 0 AND paid_amount <= supplier_total),
  CONSTRAINT supplier_invoices_direct_posting_has_warehouse
    CHECK (posting_status_id IS NULL OR basis <> 'direct' OR erpnext_warehouse_ref IS NOT NULL)
);

-- The supplier's own number is unique per supplier (409 `duplicate_supplier_invoice`).
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_supplier_invoices_number"
  ON supplier_invoices (tenant_id, supplier_id, supplier_invoice_number);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_recorded
  ON supplier_invoices (tenant_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_supplier
  ON supplier_invoices (tenant_id, supplier_id, recorded_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_supplier_invoices_posting"
  ON supplier_invoices (posting_status_id) WHERE posting_status_id IS NOT NULL;

ALTER TABLE goods_receipts
  DROP CONSTRAINT IF EXISTS fk_goods_receipts_invoice;
ALTER TABLE goods_receipts
  ADD CONSTRAINT fk_goods_receipts_invoice
    FOREIGN KEY (invoice_id, tenant_id) REFERENCES supplier_invoices (id, tenant_id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_goods_receipts_invoice
  ON goods_receipts (tenant_id, invoice_id) WHERE invoice_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS supplier_invoice_lines (
  id                  UUID          PRIMARY KEY,
  tenant_id           UUID          NOT NULL,
  invoice_id          UUID          NOT NULL,
  line_seq            INTEGER       NOT NULL,
  -- The billed receipt line (`receipts`); none for `direct`.
  receipt_id          UUID,
  receipt_line_id     UUID,
  tenant_product_ref  UUID          NOT NULL,
  product_name        TEXT          NOT NULL,
  quantity            NUMERIC(19,4) NOT NULL,
  stocking_unit       TEXT          NOT NULL,
  unit_cost           NUMERIC(19,6) NOT NULL,
  line_cost           NUMERIC(19,6) NOT NULL,
  erpnext_item_ref    TEXT,
  -- The inbound stock movement of a `direct` line (it receives too); none for `receipts`.
  movement_id         UUID,
  CONSTRAINT uq_supplier_invoice_lines_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT uq_supplier_invoice_lines_seq UNIQUE (invoice_id, line_seq),
  CONSTRAINT fk_supplier_invoice_lines_invoice
    FOREIGN KEY (invoice_id, tenant_id) REFERENCES supplier_invoices (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_invoice_lines_receipt
    FOREIGN KEY (receipt_id, tenant_id) REFERENCES goods_receipts (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_invoice_lines_receipt_line
    FOREIGN KEY (receipt_line_id, tenant_id) REFERENCES goods_receipt_lines (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_invoice_lines_product
    FOREIGN KEY (tenant_product_ref, tenant_id) REFERENCES tenant_products (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_invoice_lines_movement
    FOREIGN KEY (movement_id, tenant_id) REFERENCES stock_movements (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_invoice_lines_seq_range CHECK (line_seq BETWEEN 1 AND 200),
  CONSTRAINT supplier_invoice_lines_quantity_positive CHECK (quantity > 0),
  CONSTRAINT supplier_invoice_lines_costs_non_negative CHECK (unit_cost >= 0 AND line_cost >= 0),
  -- A line either bills a receipt line or receives its own goods, never both.
  CONSTRAINT supplier_invoice_lines_source
    CHECK ((receipt_id IS NULL) = (receipt_line_id IS NULL)
       AND (receipt_line_id IS NULL) <> (movement_id IS NULL)),
  CONSTRAINT supplier_invoice_lines_text_lengths
    CHECK (char_length(product_name) BETWEEN 1 AND 500
       AND char_length(stocking_unit) BETWEEN 1 AND 32
       AND (erpnext_item_ref IS NULL OR char_length(erpnext_item_ref) BETWEEN 1 AND 140))
);

-- A receipt line is billed at most once (422 `receipt_not_billable` is the friendly refusal).
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_supplier_invoice_lines_receipt_line"
  ON supplier_invoice_lines (receipt_line_id) WHERE receipt_line_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_supplier_invoice_lines_movement"
  ON supplier_invoice_lines (movement_id) WHERE movement_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Supplier payments
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS supplier_payments (
  id                        UUID          PRIMARY KEY,
  tenant_id                 UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  supplier_id               UUID          NOT NULL,
  supplier_name             TEXT          NOT NULL,
  supplier_tax_registration_number TEXT,
  business_date             DATE          NOT NULL,
  recorded_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  method                    TEXT          NOT NULL,
  -- The paying store of a `cash` payment; none for `bank_transfer`.
  store_id                  UUID,
  currency_code             CHAR(3)       NOT NULL,
  amount                    NUMERIC(19,6) NOT NULL,
  reference                 TEXT,
  note                      TEXT,
  posting_status_id         UUID,
  created_by                UUID          NOT NULL,
  CONSTRAINT uq_supplier_payments_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_supplier_payments_supplier
    FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_payments_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_payments_posting
    FOREIGN KEY (posting_status_id, tenant_id) REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_payments_method_allowed CHECK (method IN ('cash', 'bank_transfer')),
  CONSTRAINT supplier_payments_method_store CHECK ((method = 'cash') = (store_id IS NOT NULL)),
  CONSTRAINT supplier_payments_amount_positive CHECK (amount > 0),
  CONSTRAINT supplier_payments_text_lengths
    CHECK (char_length(supplier_name) BETWEEN 1 AND 140
       AND (reference IS NULL OR char_length(reference) <= 140)
       AND (note IS NULL OR char_length(note) <= 500)),
  CONSTRAINT supplier_payments_tax_id_format
    CHECK (supplier_tax_registration_number IS NULL OR supplier_tax_registration_number ~ '^[0-9]{9}$'),
  CONSTRAINT supplier_payments_currency_format CHECK (currency_code ~ '^[A-Z]{3}$')
);

CREATE INDEX IF NOT EXISTS idx_supplier_payments_recorded
  ON supplier_payments (tenant_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_supplier
  ON supplier_payments (tenant_id, supplier_id, recorded_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_supplier_payments_posting"
  ON supplier_payments (posting_status_id) WHERE posting_status_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS supplier_payment_allocations (
  payment_id   UUID          NOT NULL,
  tenant_id    UUID          NOT NULL,
  invoice_id   UUID          NOT NULL,
  alloc_seq    INTEGER       NOT NULL,
  amount       NUMERIC(19,6) NOT NULL,
  PRIMARY KEY (payment_id, invoice_id),
  CONSTRAINT uq_supplier_payment_allocations_seq UNIQUE (payment_id, alloc_seq),
  CONSTRAINT fk_supplier_payment_allocations_payment
    FOREIGN KEY (payment_id, tenant_id) REFERENCES supplier_payments (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_payment_allocations_invoice
    FOREIGN KEY (invoice_id, tenant_id) REFERENCES supplier_invoices (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_payment_allocations_seq_range CHECK (alloc_seq BETWEEN 1 AND 50),
  CONSTRAINT supplier_payment_allocations_amount_positive CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_supplier_payment_allocations_invoice
  ON supplier_payment_allocations (tenant_id, invoice_id);

-- ---------------------------------------------------------------------------
-- 6. Returns to a supplier
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS supplier_returns (
  id                        UUID          PRIMARY KEY,
  tenant_id                 UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id                  UUID          NOT NULL,
  receipt_id                UUID          NOT NULL,
  -- The invoice that billed the receipt when the return was recorded (the debit note goes against it).
  invoice_id                UUID,
  supplier_id               UUID          NOT NULL,
  supplier_name             TEXT          NOT NULL,
  supplier_tax_registration_number TEXT,
  business_date             DATE          NOT NULL,
  recorded_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  reason                    TEXT          NOT NULL,
  note                      TEXT,
  currency_code             CHAR(3)       NOT NULL,
  total_cost                NUMERIC(19,6) NOT NULL,
  erpnext_warehouse_ref     TEXT,
  posting_status_id         UUID,
  created_by                UUID          NOT NULL,
  CONSTRAINT uq_supplier_returns_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_supplier_returns_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_returns_receipt
    FOREIGN KEY (receipt_id, tenant_id) REFERENCES goods_receipts (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_returns_invoice
    FOREIGN KEY (invoice_id, tenant_id) REFERENCES supplier_invoices (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_returns_supplier
    FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_returns_posting
    FOREIGN KEY (posting_status_id, tenant_id) REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_returns_reason_allowed
    CHECK (reason IN ('damaged', 'expired', 'wrong_item', 'excess', 'recall', 'other')),
  CONSTRAINT supplier_returns_text_lengths
    CHECK (char_length(supplier_name) BETWEEN 1 AND 140
       AND (note IS NULL OR char_length(note) <= 500)
       AND (erpnext_warehouse_ref IS NULL OR char_length(erpnext_warehouse_ref) BETWEEN 1 AND 180)),
  CONSTRAINT supplier_returns_tax_id_format
    CHECK (supplier_tax_registration_number IS NULL OR supplier_tax_registration_number ~ '^[0-9]{9}$'),
  CONSTRAINT supplier_returns_currency_format CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT supplier_returns_total_non_negative CHECK (total_cost >= 0),
  CONSTRAINT supplier_returns_posting_has_warehouse
    CHECK (posting_status_id IS NULL OR erpnext_warehouse_ref IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_supplier_returns_store_recorded
  ON supplier_returns (tenant_id, store_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_returns_receipt
  ON supplier_returns (tenant_id, receipt_id);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_supplier_returns_posting"
  ON supplier_returns (posting_status_id) WHERE posting_status_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS supplier_return_lines (
  id                  UUID          PRIMARY KEY,
  tenant_id           UUID          NOT NULL,
  return_id           UUID          NOT NULL,
  line_seq            INTEGER       NOT NULL,
  receipt_line_id     UUID          NOT NULL,
  tenant_product_ref  UUID          NOT NULL,
  product_name        TEXT          NOT NULL,
  quantity            NUMERIC(19,4) NOT NULL,
  stocking_unit       TEXT          NOT NULL,
  unit_cost           NUMERIC(19,6) NOT NULL,
  line_cost           NUMERIC(19,6) NOT NULL,
  erpnext_item_ref    TEXT,
  movement_id         UUID          NOT NULL,
  CONSTRAINT uq_supplier_return_lines_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT uq_supplier_return_lines_seq UNIQUE (return_id, line_seq),
  -- A return names each receipt line at most once.
  CONSTRAINT uq_supplier_return_lines_receipt_line UNIQUE (return_id, receipt_line_id),
  CONSTRAINT uq_supplier_return_lines_movement UNIQUE (movement_id),
  CONSTRAINT fk_supplier_return_lines_return
    FOREIGN KEY (return_id, tenant_id) REFERENCES supplier_returns (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_return_lines_receipt_line
    FOREIGN KEY (receipt_line_id, tenant_id) REFERENCES goods_receipt_lines (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_return_lines_product
    FOREIGN KEY (tenant_product_ref, tenant_id) REFERENCES tenant_products (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_return_lines_movement
    FOREIGN KEY (movement_id, tenant_id) REFERENCES stock_movements (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_return_lines_seq_range CHECK (line_seq BETWEEN 1 AND 200),
  CONSTRAINT supplier_return_lines_quantity_positive CHECK (quantity > 0),
  CONSTRAINT supplier_return_lines_costs_non_negative CHECK (unit_cost >= 0 AND line_cost >= 0),
  CONSTRAINT supplier_return_lines_text_lengths
    CHECK (char_length(product_name) BETWEEN 1 AND 500
       AND char_length(stocking_unit) BETWEEN 1 AND 32
       AND (erpnext_item_ref IS NULL OR char_length(erpnext_item_ref) BETWEEN 1 AND 140))
);

CREATE INDEX IF NOT EXISTS idx_supplier_return_lines_receipt_line
  ON supplier_return_lines (tenant_id, receipt_line_id);

-- ---------------------------------------------------------------------------
-- RLS: ENABLE + FORCE on every new table; SELECT / INSERT / UPDATE policies keyed on app.current_tenant (the empty
-- GUC resolves to NULL, so it sees nothing); NO DELETE policy (append-only facts).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tenant_purchasing_settings', 'suppliers', 'goods_receipts', 'goods_receipt_lines', 'supplier_invoices',
    'supplier_invoice_lines', 'supplier_payments', 'supplier_payment_allocations', 'supplier_returns',
    'supplier_return_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_read', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_insert', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_update', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (tenant_id = CASE WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL ELSE current_setting(''app.current_tenant'', true)::uuid END)',
      tbl || '_tenant_read', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (tenant_id = CASE WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL ELSE current_setting(''app.current_tenant'', true)::uuid END)',
      tbl || '_tenant_insert', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (tenant_id = CASE WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL ELSE current_setting(''app.current_tenant'', true)::uuid END) WITH CHECK (tenant_id = CASE WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL ELSE current_setting(''app.current_tenant'', true)::uuid END)',
      tbl || '_tenant_update', tbl);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 7. erpnext_posting_status: four purchase kinds, a four-way shape, a nullable store for two of them
-- ---------------------------------------------------------------------------
ALTER TABLE erpnext_posting_status
  ALTER COLUMN store_id DROP NOT NULL;

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_store_required;

ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive',
                    'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive',
                     'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')
            AND sale_id IS NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)
        OR (kind IN ('sale_post', 'reversal')
            AND sale_id IS NOT NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)) NOT VALID,
  -- Only an invoice (one that bills receipts has no store) and a payment (a bank transfer has none) may lack a store.
  ADD CONSTRAINT erpnext_posting_status_store_required
    CHECK (store_id IS NOT NULL OR kind IN ('purchase_invoice', 'supplier_payment')) NOT VALID;

-- ---------------------------------------------------------------------------
-- 8. stock_movements: the two Retail-origin purchase Business Events
-- ---------------------------------------------------------------------------
ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_event_type_allowed,
  DROP CONSTRAINT IF EXISTS stock_movements_event_origin_consistent;

ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_event_type_allowed
    CHECK (event_type IS NULL OR event_type IN (
      'sale', 'sale_void', 'sale_return', 'transfer', 'count', 'adjustment', 'purchase_receipt', 'purchase_return',
      'erp_procurement_receipt', 'erp_manufacturing', 'erp_opening_stock',
      'erp_correction')) NOT VALID,
  ADD CONSTRAINT stock_movements_event_origin_consistent
    CHECK (event_type IS NULL
        OR (origin = 'retail') = (event_type IN (
             'sale', 'sale_void', 'sale_return', 'transfer', 'count', 'adjustment',
             'purchase_receipt', 'purchase_return')))
    NOT VALID;

COMMIT;

-- Second transaction: validation, under SHARE UPDATE EXCLUSIVE only (the exclusive locks of the first are released at
-- its COMMIT). Every existing posting row has a store and an existing kind, and every existing movement an existing
-- event type, so validation always passes. A failed validation leaves the constraints NOT VALID and the migration
-- re-runnable (each ADD follows its own DROP IF EXISTS).
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_count_shape;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_store_required;
ALTER TABLE stock_movements VALIDATE CONSTRAINT stock_movements_event_type_allowed;
ALTER TABLE stock_movements VALIDATE CONSTRAINT stock_movements_event_origin_consistent;

COMMIT;
