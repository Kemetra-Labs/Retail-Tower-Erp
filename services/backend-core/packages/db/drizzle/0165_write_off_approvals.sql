-- 0165_write_off_approvals.sql
--
-- Jira RTV-28. [GATED: migration]. Merging this is covered by the owner's delegation of 2026-12-23; applying it to a lab
-- or live database is not.
--
-- A manual write-off, and an immediate count that lowers stock, need a second person unless the tenant's limit lets
-- them pass. This migration adds:
--
--   write_off_requests           one request and its state: recorded, pending, approved, rejected, cancelled. `expired`
--                                is worked out when a request is read, never stored.
--   write_off_request_lines      1 to 100 lines per request. Written once.
--   write_off_request_overlaps   the overlaps an approver confirmed. Written once.
--   write_off_records            one row per line that lowered stock, with the value and the limit of that moment.
--                                Written once.
--   tenant_inventory_settings    the limit: mode, amount, reason, who and when. An empty mode reads as a limit of zero,
--                                so nothing is filled in here.
--   stock_counts.writer_xid      the writer's transaction id (the 0146 pattern), so that "counted after the request"
--                                follows commits, not clocks.
--
-- The recorder can never be the approver: a CHECK says so for every role, also for direct SQL.
--
-- Grants: none here. docs/operations/sql/write-off-approvals-domain-grants.sql (deploy step 2). The auth lookup role
-- (BYPASSRLS) must hold nothing.
--
-- DATA-LIFECYCLE CLASSIFICATION (XIV): BUSINESS-CLASS. UUIDs, quantities, prices, enumerated codes, bounded reasons and
-- timestamps. No PII and no payment data.
--
-- Lock impact: one transaction. The new tables are empty. The two ALTERs are catalog-only and take ACCESS EXCLUSIVE.
-- The foreign keys take SHARE ROW EXCLUSIVE on tenants, stores, stock_locations, tenant_products, tracking_identities,
-- stock_movements and stock_counts. All are held to the end of this short transaction, so sale writes wait for that
-- long: run it at low traffic. lock_timeout 2s bounds each wait for a lock; on a timeout nothing changed, run it again.
--
-- Reversal: 0165_write_off_approvals.down.sql REFUSES while a request, a record or a chosen limit exists.

BEGIN;

SET LOCAL lock_timeout = '2s';

-- =============================================================================
-- 1. The tenant's limit
-- =============================================================================

ALTER TABLE tenant_inventory_settings
  ADD COLUMN write_off_limit_mode       TEXT,
  ADD COLUMN write_off_limit_amount     NUMERIC(19,4),
  ADD COLUMN write_off_limit_reason     TEXT,
  ADD COLUMN write_off_limit_changed_at TIMESTAMPTZ,
  ADD COLUMN write_off_limit_changed_by UUID,
  ADD CONSTRAINT tenant_inventory_settings_write_off_limit_shape CHECK (
    (write_off_limit_mode IS NULL AND write_off_limit_amount IS NULL)
    OR (write_off_limit_mode IS NOT NULL AND write_off_limit_mode = 'none' AND write_off_limit_amount IS NULL)
    OR (write_off_limit_mode IS NOT NULL AND write_off_limit_mode = 'limit'
        AND write_off_limit_amount IS NOT NULL AND write_off_limit_amount >= 0
        AND write_off_limit_amount <> 'NaN'::numeric)),
  ADD CONSTRAINT tenant_inventory_settings_write_off_limit_change CHECK (
    (write_off_limit_mode IS NULL) = (write_off_limit_changed_at IS NULL)
    AND (write_off_limit_mode IS NULL) = (write_off_limit_changed_by IS NULL)
    AND (write_off_limit_mode IS NULL) = (write_off_limit_reason IS NULL)
    AND (write_off_limit_reason IS NULL
         OR (char_length(write_off_limit_reason) <= 500 AND write_off_limit_reason ~ '[^[:space:]]')));

-- =============================================================================
-- 2. When a count was committed
-- =============================================================================

ALTER TABLE stock_counts ADD COLUMN writer_xid xid8 NOT NULL DEFAULT '0'::xid8;
ALTER TABLE stock_counts ALTER COLUMN writer_xid SET DEFAULT pg_current_xact_id();

COMMENT ON COLUMN stock_counts.writer_xid IS
  'RTV-28: top-level transaction id of the writer of this count (0 = written before 0165).';

-- =============================================================================
-- 3. Requests
-- =============================================================================

CREATE TABLE write_off_requests (
  id                  UUID          PRIMARY KEY,
  tenant_id           UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id            UUID          NOT NULL,
  state               TEXT          NOT NULL,
  note                TEXT,
  created_by          UUID          NOT NULL,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  -- Why it waited, and the limit at that moment. A recorded request has no cause.
  approval_cause      TEXT,
  limit_mode          TEXT          NOT NULL,
  limit_amount        NUMERIC(19,4),
  -- "After the request" is what this snapshot does not show; a cut that shows the writer's id came after it.
  writer_xid          xid8          NOT NULL DEFAULT pg_current_xact_id(),
  request_snapshot    pg_snapshot   NOT NULL DEFAULT pg_current_snapshot(),
  replaces_request_id UUID,
  decided_by          UUID,
  decided_at          TIMESTAMPTZ,
  decision_reason     TEXT,
  CONSTRAINT fk_write_off_requests_store_tenant
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_write_off_requests_id_tenant_store UNIQUE (id, tenant_id, store_id),
  CONSTRAINT fk_write_off_requests_replaces
    FOREIGN KEY (replaces_request_id, tenant_id, store_id)
    REFERENCES write_off_requests (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT write_off_requests_not_own_replacement CHECK (replaces_request_id IS DISTINCT FROM id),
  CONSTRAINT write_off_requests_state
    CHECK (state IN ('recorded', 'pending', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT write_off_requests_cause CHECK (
    (state = 'recorded' AND approval_cause IS NULL)
    OR (state <> 'recorded' AND approval_cause IS NOT NULL
        AND approval_cause IN ('always', 'unknown_value', 'over_limit', 'held_stock'))),
  CONSTRAINT write_off_requests_limit CHECK (
    (limit_mode = 'none' AND limit_amount IS NULL)
    OR (limit_mode = 'limit' AND limit_amount IS NOT NULL AND limit_amount >= 0)),
  CONSTRAINT write_off_requests_decision CHECK (
    (state IN ('recorded', 'pending')) = (decided_at IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  -- The recorder never approves, in any role.
  CONSTRAINT write_off_requests_two_people CHECK (state <> 'approved' OR decided_by <> created_by),
  CONSTRAINT write_off_requests_note CHECK (note IS NULL OR char_length(note) <= 500),
  CONSTRAINT write_off_requests_decision_reason CHECK (
    (decision_reason IS NULL AND state <> 'rejected')
    OR (decision_reason IS NOT NULL AND state IN ('approved', 'rejected', 'cancelled')
        AND char_length(decision_reason) <= 500 AND decision_reason ~ '[^[:space:]]'))
);

-- The waiting list of a store, oldest first.
CREATE INDEX idx_write_off_requests_pending
  ON write_off_requests (tenant_id, store_id, created_at, id) WHERE state = 'pending';
CREATE INDEX idx_write_off_requests_store_created
  ON write_off_requests (tenant_id, store_id, created_at DESC, id DESC);
-- An expired request is replaced at most once.
CREATE UNIQUE INDEX uq_write_off_requests_replaces
  ON write_off_requests (replaces_request_id) WHERE replaces_request_id IS NOT NULL;

CREATE TABLE write_off_request_lines (
  request_id           UUID          NOT NULL,
  line_no              SMALLINT      NOT NULL,
  tenant_id            UUID          NOT NULL,
  store_id             UUID          NOT NULL,
  kind                 TEXT          NOT NULL,
  tenant_product_ref   UUID,
  stock_location_id    UUID          NOT NULL,
  inventory_status     TEXT          NOT NULL,
  tracking_identity_id UUID,
  -- How much leaves the stock, as a positive number.
  quantity             NUMERIC(19,4) NOT NULL,
  stocking_unit        TEXT          NOT NULL,
  reason               TEXT          NOT NULL,
  occurred_at          TIMESTAMPTZ   NOT NULL,
  -- What the approver is shown. An unknown value names its cause.
  unit_price           NUMERIC(19,4),
  currency_code        TEXT,
  line_value           NUMERIC(38,8),
  unknown_value_cause  TEXT,
  CONSTRAINT write_off_request_lines_pk PRIMARY KEY (request_id, line_no),
  CONSTRAINT fk_write_off_request_lines_request
    FOREIGN KEY (request_id, tenant_id, store_id)
    REFERENCES write_off_requests (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT fk_write_off_request_lines_product
    FOREIGN KEY (tenant_product_ref, tenant_id) REFERENCES tenant_products (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_write_off_request_lines_location
    FOREIGN KEY (stock_location_id, store_id, tenant_id)
    REFERENCES stock_locations (id, store_id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_write_off_request_lines_tracking_identity
    FOREIGN KEY (tracking_identity_id, tenant_product_ref, tenant_id)
    REFERENCES tracking_identities (id, tenant_product_ref, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT write_off_request_lines_no CHECK (line_no BETWEEN 1 AND 100),
  CONSTRAINT write_off_request_lines_kind CHECK (kind IN ('event', 'counted_shortage')),
  CONSTRAINT write_off_request_lines_shortage_product
    CHECK (kind <> 'counted_shortage' OR tenant_product_ref IS NOT NULL),
  CONSTRAINT write_off_request_lines_status CHECK (inventory_status IN (
    'sellable', 'return_inspection', 'quality_hold', 'damaged', 'expired', 'recall_hold')),
  CONSTRAINT write_off_request_lines_identity_product
    CHECK (tracking_identity_id IS NULL OR tenant_product_ref IS NOT NULL),
  CONSTRAINT write_off_request_lines_quantity CHECK (quantity > 0 AND quantity <> 'NaN'::numeric),
  CONSTRAINT write_off_request_lines_unit CHECK (stocking_unit ~ '[^[:space:]]'),
  CONSTRAINT write_off_request_lines_reason CHECK (char_length(reason) <= 500 AND reason ~ '[^[:space:]]'),
  CONSTRAINT write_off_request_lines_value CHECK (
    (line_value IS NOT NULL AND line_value > 0 AND unknown_value_cause IS NULL AND unit_price IS NOT NULL)
    OR (line_value IS NULL AND unknown_value_cause IS NOT NULL
        AND unknown_value_cause IN ('no_product', 'no_price', 'zero_price', 'currency', 'unit')))
);

-- One line per stock (product, location, status, batch) in a request; a line with no product is not compared.
CREATE UNIQUE INDEX uq_write_off_request_lines_stock
  ON write_off_request_lines
     (request_id, tenant_product_ref, stock_location_id, inventory_status, tracking_identity_id) NULLS NOT DISTINCT
  WHERE tenant_product_ref IS NOT NULL;
-- Other requests for the same stock.
CREATE INDEX idx_write_off_request_lines_stock
  ON write_off_request_lines (tenant_id, store_id, tenant_product_ref);

CREATE TABLE write_off_request_overlaps (
  request_id UUID    NOT NULL,
  tenant_id  UUID    NOT NULL,
  store_id   UUID    NOT NULL,
  overlap_id UUID    NOT NULL,
  kind       TEXT    NOT NULL,
  -- False: it was another waiting request when the approver confirmed it.
  committed  BOOLEAN NOT NULL,
  CONSTRAINT write_off_request_overlaps_pk PRIMARY KEY (request_id, overlap_id),
  CONSTRAINT fk_write_off_request_overlaps_request
    FOREIGN KEY (request_id, tenant_id, store_id)
    REFERENCES write_off_requests (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT write_off_request_overlaps_kind CHECK (kind IN ('write_off', 'move', 'count')),
  CONSTRAINT write_off_request_overlaps_waiting CHECK (committed OR kind = 'write_off')
);

-- =============================================================================
-- 4. Evidence: one row per line that lowered stock
-- =============================================================================

CREATE TABLE write_off_records (
  movement_id         UUID          PRIMARY KEY REFERENCES stock_movements(id) ON DELETE RESTRICT,
  tenant_id           UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id            UUID          NOT NULL,
  source              TEXT          NOT NULL,
  request_id          UUID,
  request_line_no     SMALLINT,
  stock_count_id      UUID,
  reason              TEXT,
  recorded_by         UUID          NOT NULL,
  approved_by         UUID,
  limit_mode          TEXT          NOT NULL,
  limit_amount        NUMERIC(19,4),
  unit_price          NUMERIC(19,4),
  currency_code       TEXT,
  line_value          NUMERIC(38,8),
  unknown_value_cause TEXT,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT fk_write_off_records_store_tenant
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_write_off_records_request
    FOREIGN KEY (request_id, tenant_id, store_id)
    REFERENCES write_off_requests (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT fk_write_off_records_request_line
    FOREIGN KEY (request_id, request_line_no)
    REFERENCES write_off_request_lines (request_id, line_no) ON DELETE RESTRICT,
  CONSTRAINT fk_write_off_records_count
    FOREIGN KEY (stock_count_id, tenant_id, store_id)
    REFERENCES stock_counts (id, tenant_id, store_id) ON DELETE RESTRICT,
  -- A person's write-off has a reason and no count; a count has its count and no reason.
  CONSTRAINT write_off_records_shape CHECK (
    (source = 'manual' AND request_id IS NULL AND request_line_no IS NULL AND stock_count_id IS NULL
      AND reason IS NOT NULL)
    OR (source = 'request' AND request_id IS NOT NULL AND request_line_no IS NOT NULL AND stock_count_id IS NULL
      AND reason IS NOT NULL)
    OR (source = 'count' AND request_id IS NULL AND request_line_no IS NULL AND stock_count_id IS NOT NULL
      AND reason IS NULL)),
  CONSTRAINT write_off_records_reason CHECK (reason IS NULL OR reason ~ '[^[:space:]]'),
  CONSTRAINT write_off_records_two_people CHECK (
    approved_by IS NULL OR (source = 'request' AND approved_by <> recorded_by)),
  CONSTRAINT write_off_records_limit CHECK (
    (limit_mode = 'none' AND limit_amount IS NULL)
    OR (limit_mode = 'limit' AND limit_amount IS NOT NULL AND limit_amount >= 0)),
  CONSTRAINT write_off_records_value CHECK (
    (line_value IS NOT NULL AND line_value > 0 AND unknown_value_cause IS NULL AND unit_price IS NOT NULL)
    OR (line_value IS NULL AND unknown_value_cause IS NOT NULL
        AND unknown_value_cause IN ('no_product', 'no_price', 'zero_price', 'currency', 'unit')))
);

-- What one person wrote off without approval in a store in the last 24 hours.
CREATE INDEX idx_write_off_records_person
  ON write_off_records (tenant_id, store_id, recorded_by, created_at) WHERE approved_by IS NULL;
-- A request line is written at most once.
CREATE UNIQUE INDEX uq_write_off_records_request_line
  ON write_off_records (request_id, request_line_no) WHERE request_id IS NOT NULL;

-- =============================================================================
-- 5. Written once
-- =============================================================================

CREATE FUNCTION write_off_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END
$$;

-- A request changes only from pending to a decision, and only its decision columns change.
CREATE FUNCTION write_off_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'pending' OR NEW.state NOT IN ('approved', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'write_off_requests: % cannot become %', OLD.state, NEW.state USING ERRCODE = 'P0001';
  END IF;
  IF to_jsonb(NEW) - ARRAY['state', 'decided_by', 'decided_at', 'decision_reason']
     IS DISTINCT FROM to_jsonb(OLD) - ARRAY['state', 'decided_by', 'decided_at', 'decision_reason'] THEN
    RAISE EXCEPTION 'write_off_requests: only the decision may change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION write_off_requests_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state NOT IN ('recorded', 'pending') THEN
    RAISE EXCEPTION 'write_off_requests: a request starts as recorded or pending' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER write_off_requests_insert_guard BEFORE INSERT ON write_off_requests
  FOR EACH ROW EXECUTE FUNCTION write_off_requests_insert_guard();
CREATE TRIGGER write_off_requests_guard BEFORE UPDATE ON write_off_requests
  FOR EACH ROW EXECUTE FUNCTION write_off_requests_guard();
CREATE TRIGGER write_off_requests_no_delete BEFORE DELETE ON write_off_requests
  FOR EACH ROW EXECUTE FUNCTION write_off_append_only();
CREATE TRIGGER write_off_requests_no_truncate BEFORE TRUNCATE ON write_off_requests
  FOR EACH STATEMENT EXECUTE FUNCTION write_off_append_only();

DO $$
DECLARE
  -- The empty-GUC CASE guard: '' reads as NULL, never a cast error.
  tenant_match CONSTANT text := 'tenant_id = CASE'
    || ' WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL'
    || ' ELSE current_setting(''app.current_tenant'', true)::uuid END';
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['write_off_request_lines', 'write_off_request_overlaps', 'write_off_records'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION write_off_append_only()',
      t || '_append_only_row', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION write_off_append_only()',
      t || '_append_only_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'write_off_requests', 'write_off_request_lines', 'write_off_request_overlaps', 'write_off_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_select', t, tenant_match);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, tenant_match);
  END LOOP;
  EXECUTE format('CREATE POLICY write_off_requests_tenant_update ON write_off_requests'
    || ' FOR UPDATE USING (%s) WITH CHECK (%s)', tenant_match, tenant_match);
END
$$;

COMMIT;
