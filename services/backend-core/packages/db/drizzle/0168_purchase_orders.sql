-- 0168_purchase_orders -- Jira RTV-59 (plan version 3, reviewed 2026-12-23), `[GATED: migration]`.
--
-- What a store ordered from a supplier, and what a goods receipt counted towards it. Contract:
-- console-purchasing.openapi.yaml 1.2.0-draft. An order moves no stock, makes no debt and is not sent to ERPNext.
--
--   tenant_purchasing_settings   gains the purchase orders switch (off by default) with who and when.
--   purchase_orders              One order. Only `status` and the `ended_*` columns change after the insert.
--   purchase_order_lines         Its lines, each product once. Only `received_quantity` changes: a receipt raises it in
--                                its own transaction, under the order's row lock, never above the ordered quantity.
--   goods_receipts               gains the order it was received against (null: none).
--   goods_receipt_lines          gains the order line and how much of the line counted towards it (both or neither).
--
-- `status` is written by the server from the lines and the end of the order. A line's quantities and the order's status
-- live in two tables, so the service keeps them in step under the order's lock; the tests prove it.
--
-- Isolation: ENABLE + FORCE RLS with the tenant policies of 0154 (SELECT, INSERT, UPDATE; no DELETE). Composite foreign
-- keys keep every reference inside its tenant, and a receipt's order inside its store.
--
-- Grants: none here. docs/operations/sql/purchase-orders-domain-grants.sql grants the domain role in deploy/README.md
-- step 2; the API refuses to boot without them (DOMAIN_REQUIRED_GRANTS).
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. Opaque ids, supplier and product names, quantities,
-- costs and dates. No secret and no personal data beyond the acting user's id.
--
-- Locks: ONE transaction, lock_timeout 5s. The new tables are empty. The added columns are nullable or have a constant
-- default (no rewrite); their checks and foreign keys scan goods_receipts and goods_receipt_lines, which hold only
-- documents recorded while purchase posting is off. On a timeout nothing is applied.
--
-- Rollback: 0168_purchase_orders.down.sql. It refuses while an order exists.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE tenant_purchasing_settings
  ADD COLUMN orders_enabled     BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN orders_changed_at  TIMESTAMPTZ,
  ADD COLUMN orders_changed_by  UUID,
  ADD CONSTRAINT tenant_purchasing_settings_orders_change_whole
    CHECK (num_nonnulls(orders_changed_at, orders_changed_by) IN (0, 2) AND (NOT orders_enabled OR orders_changed_at IS NOT NULL));

CREATE TABLE purchase_orders (
  id             UUID           PRIMARY KEY,
  tenant_id      UUID           NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id       UUID           NOT NULL,
  supplier_id    UUID           NOT NULL,
  -- The supplier's name at the order.
  supplier_name  TEXT           NOT NULL,
  order_date     DATE           NOT NULL,
  expected_date  DATE,
  recorded_at    TIMESTAMPTZ    NOT NULL DEFAULT now(),
  currency_code  CHAR(3)        NOT NULL,
  -- As agreed, excluding VAT. Not a debt.
  total_cost     NUMERIC(19,6)  NOT NULL,
  status         TEXT           NOT NULL DEFAULT 'open',
  -- When it was closed or cancelled, and by whom.
  ended_at       TIMESTAMPTZ,
  ended_by       UUID,
  created_by     UUID           NOT NULL,
  CONSTRAINT uq_purchase_orders_id_store_tenant UNIQUE (id, store_id, tenant_id),
  CONSTRAINT uq_purchase_orders_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_purchase_orders_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_purchase_orders_supplier
    FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT purchase_orders_supplier_name_length CHECK (char_length(supplier_name) BETWEEN 1 AND 140),
  CONSTRAINT purchase_orders_expected_not_before_order CHECK (expected_date IS NULL OR expected_date >= order_date),
  CONSTRAINT purchase_orders_currency_format CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT purchase_orders_total_non_negative CHECK (total_cost >= 0),
  CONSTRAINT purchase_orders_status_allowed
    CHECK (status IN ('open', 'partly_received', 'received', 'closed', 'cancelled')),
  CONSTRAINT purchase_orders_end_whole
    CHECK (num_nonnulls(ended_at, ended_by) = CASE WHEN status IN ('closed', 'cancelled') THEN 2 ELSE 0 END)
);

CREATE INDEX idx_purchase_orders_store_recorded
  ON purchase_orders (tenant_id, store_id, recorded_at DESC, id DESC);
-- What is on the way: a store's list, and the switch-off check.
CREATE INDEX idx_purchase_orders_on_the_way
  ON purchase_orders (tenant_id, store_id, recorded_at DESC, id DESC) WHERE status IN ('open', 'partly_received');

CREATE TABLE purchase_order_lines (
  id                  UUID           PRIMARY KEY,
  tenant_id           UUID           NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  order_id            UUID           NOT NULL,
  line_seq            INTEGER        NOT NULL,
  tenant_product_ref  UUID           NOT NULL,
  -- The product's name at the order.
  product_name        TEXT           NOT NULL,
  quantity            NUMERIC(19,4)  NOT NULL,
  stocking_unit       TEXT           NOT NULL,
  unit_cost           NUMERIC(19,6)  NOT NULL,
  line_cost           NUMERIC(19,6)  NOT NULL,
  received_quantity   NUMERIC(19,4)  NOT NULL DEFAULT 0,
  CONSTRAINT uq_purchase_order_lines_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT uq_purchase_order_lines_seq UNIQUE (order_id, line_seq),
  CONSTRAINT uq_purchase_order_lines_product UNIQUE (order_id, tenant_product_ref),
  CONSTRAINT fk_purchase_order_lines_order
    FOREIGN KEY (order_id, tenant_id) REFERENCES purchase_orders (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_purchase_order_lines_product
    FOREIGN KEY (tenant_product_ref, tenant_id) REFERENCES tenant_products (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT purchase_order_lines_seq_range CHECK (line_seq BETWEEN 1 AND 200),
  CONSTRAINT purchase_order_lines_quantity_positive CHECK (quantity > 0),
  CONSTRAINT purchase_order_lines_costs_non_negative CHECK (unit_cost >= 0 AND line_cost >= 0),
  CONSTRAINT purchase_order_lines_received_range CHECK (received_quantity >= 0 AND received_quantity <= quantity),
  CONSTRAINT purchase_order_lines_text_lengths
    CHECK (char_length(product_name) BETWEEN 1 AND 500 AND char_length(stocking_unit) BETWEEN 1 AND 32)
);

ALTER TABLE goods_receipts
  ADD COLUMN purchase_order_id UUID,
  ADD CONSTRAINT fk_goods_receipts_purchase_order
    FOREIGN KEY (purchase_order_id, store_id, tenant_id) REFERENCES purchase_orders (id, store_id, tenant_id) ON DELETE RESTRICT;

ALTER TABLE goods_receipt_lines
  ADD COLUMN purchase_order_line_id  UUID,
  ADD COLUMN order_counted_quantity  NUMERIC(19,4),
  ADD CONSTRAINT fk_goods_receipt_lines_purchase_order_line
    FOREIGN KEY (purchase_order_line_id, tenant_id) REFERENCES purchase_order_lines (id, tenant_id) ON DELETE RESTRICT,
  ADD CONSTRAINT goods_receipt_lines_order_whole
    CHECK (num_nonnulls(purchase_order_line_id, order_counted_quantity) IN (0, 2)),
  ADD CONSTRAINT goods_receipt_lines_order_counted_range
    CHECK (order_counted_quantity IS NULL OR (order_counted_quantity >= 0 AND order_counted_quantity <= quantity));

DO $$
DECLARE
  t text;
  own constant text := 'tenant_id = CASE WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL ELSE current_setting(''app.current_tenant'', true)::uuid END';
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_orders', 'purchase_order_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_read', t, own);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, own);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (%s) WITH CHECK (%s)', t || '_tenant_update', t, own, own);
  END LOOP;
END
$$;

COMMIT;
