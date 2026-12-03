-- 0151_lost_demand_events.sql
--
-- RT-1695 — `[GATED: migration]`. Decision record RT-1646 (owner-approved; the
-- open questions settled at the record's defaults), §3 and §7 item 2. Applying
-- it to a lab or live database is a separate step.
--
-- Creates ONE table, `lost_demand_events`: the W1 lost-demand record. One row
-- per explicit cashier action "customer asked, not available", sent by the POS
-- through `posCaptureLostDemand` (`catalog/lost-demand.yaml`). Append-only:
-- rows are never updated or deleted, and counted by the Console summary
-- (`consoleGetLostDemandSummary`).
--
-- Writer: `LostDemandService.capture` (apps/api catalog/lost-demand), inside
-- `runWithTenantContext` with `app.current_store` pinned to the principal's
-- store. Reader: the same service's summary, with the 0011 store sentinel.
--
-- Subject: exactly one of a tenant product (`item_kind = 'product'`), a
-- barcode (`'barcode'`) or a short screened description (`'text'`). The CHECKs
-- below are the last resort; the API refuses a bad body first (400 / 422).
--
-- Durable dedup: UNIQUE (tenant_id, store_id, client_event_id). The POS mints
-- `client_event_id` (UUIDv7) and sends it as the `Idempotency-Key`; after the
-- interceptor's replay TTL the key returns the recorded row, never a second.
--
-- RLS: ENABLE + FORCE. SELECT is the `unknown_items_select` form of 0011
-- (tenant AND the store sentinel: '*' every store of the tenant, '' none, a
-- uuid that store). INSERT is the tenant (0036 CASE form, no 22P02 on an empty
-- GUC) AND exactly the pinned store ('*' and '' refuse). No UPDATE and no DELETE
-- policy: append-only for every non-superuser role.
--
-- ---------------------------------------------------------------------------
-- DATA-LIFECYCLE CLASSIFICATION + RETENTION (§XIV)
-- ---------------------------------------------------------------------------
-- OPERATIONAL business fact. Ids (tenant, store, terminal, operator, product),
-- a closed reason, a barcode or a description of at most 60 characters that
-- the API screens for personal data (record §4: digit runs, contact markers,
-- honorific + name, control characters) and never logs. NO customer name,
-- phone, email, loyalty or card id, receipt id, price or money. The terminal
-- and operator are audit-only and never returned by a read. Retained for the
-- life of the tenant (no sweep in v1).
-- ---------------------------------------------------------------------------
--
-- Reversal: 0151_lost_demand_events.down.sql drops ONLY this table and refuses
-- while any row exists (recorded demand cannot be rebuilt).
--
-- Runtime grants are provisioned outside migrations:
-- docs/operations/sql/lost-demand-events-domain-grants.sql (step 2 of
-- deploy/README.md), BEFORE the API that needs it starts.
--
-- Lock impact: a new, empty table. The foreign keys take SHARE ROW EXCLUSIVE
-- locks on tenants, stores, devices, users and tenant_products; lock_timeout
-- 2s fails the migration instead of queueing behind a long transaction.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS lost_demand_events (
  id                  UUID         PRIMARY KEY,
  tenant_id           UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id            UUID         NOT NULL,
  client_event_id     UUID         NOT NULL,
  terminal_id         UUID         NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  operator_id         UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason              TEXT         NOT NULL,
  item_kind           TEXT         NOT NULL,
  product_id          UUID         REFERENCES tenant_products(id) ON DELETE RESTRICT,
  barcode             TEXT,
  description         TEXT,
  quantity_requested  INTEGER      NOT NULL DEFAULT 1,
  business_day        DATE         NOT NULL,
  captured_at         TIMESTAMPTZ  NOT NULL,
  received_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  source              TEXT         NOT NULL DEFAULT 'cashier_manual',
  -- Same-tenant store: a row can never point at another tenant's store.
  CONSTRAINT fk_lost_demand_events_store_tenant
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores(tenant_id, id) ON DELETE RESTRICT,
  -- Durable dedup beyond the idempotency replay TTL.
  CONSTRAINT lost_demand_events_client_event_uk UNIQUE (tenant_id, store_id, client_event_id),
  CONSTRAINT lost_demand_events_reason_valid
    CHECK (reason IN ('out_of_stock', 'not_carried')),
  CONSTRAINT lost_demand_events_item_kind_valid
    CHECK (item_kind IN ('product', 'barcode', 'text')),
  -- Exactly one subject, the one item_kind names.
  CONSTRAINT lost_demand_events_one_subject
    CHECK ((item_kind = 'product' AND product_id IS NOT NULL AND barcode IS NULL AND description IS NULL)
        OR (item_kind = 'barcode' AND product_id IS NULL AND barcode IS NOT NULL AND description IS NULL)
        OR (item_kind = 'text' AND product_id IS NULL AND barcode IS NULL AND description IS NOT NULL)),
  CONSTRAINT lost_demand_events_barcode_length
    CHECK (barcode IS NULL OR length(barcode) BETWEEN 1 AND 200),
  CONSTRAINT lost_demand_events_description_length
    CHECK (description IS NULL OR length(description) BETWEEN 2 AND 60),
  CONSTRAINT lost_demand_events_quantity_range
    CHECK (quantity_requested BETWEEN 1 AND 99),
  CONSTRAINT lost_demand_events_source_valid
    CHECK (source IN ('cashier_manual'))
);

-- The summary read and the daily cap: (tenant, store, business_day).
CREATE INDEX IF NOT EXISTS idx_lost_demand_events_store_day
  ON lost_demand_events (tenant_id, store_id, business_day);

-- A tenant-wide summary over a date range.
CREATE INDEX IF NOT EXISTS idx_lost_demand_events_tenant_day
  ON lost_demand_events (tenant_id, business_day);

ALTER TABLE lost_demand_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lost_demand_events FORCE  ROW LEVEL SECURITY;

CREATE POLICY lost_demand_events_select ON lost_demand_events
  FOR SELECT
  USING (
    tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid
    END
    AND CASE
      WHEN current_setting('app.current_store', true) = '*' THEN TRUE
      WHEN current_setting('app.current_store', true) = '' THEN FALSE
      ELSE store_id = current_setting('app.current_store', true)::uuid
    END
  );

CREATE POLICY lost_demand_events_insert ON lost_demand_events
  FOR INSERT
  WITH CHECK (
    tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid
    END
    AND CASE
      WHEN current_setting('app.current_store', true) = '*' THEN FALSE
      WHEN current_setting('app.current_store', true) = '' THEN FALSE
      ELSE store_id = current_setting('app.current_store', true)::uuid
    END
  );

COMMIT;
