-- 0175_approval_request_kinds.sql
--
-- Jira RTV-46. [GATED: migration]. Applying it to a lab or live database is a separate decision.
--
-- A supplier return and a transfer closed short wait for a second person in the same list as a manual write-off (0167).
--
--   1. `write_off_requests` gets its `kind` and the one other person who may never approve it (whoever dispatched the
--      transfer). Existing rows, and rows written by an older API, are write-offs.
--   2. Lines: up to 200, because a return may name 200 receipt lines, and two new line kinds.
--   3. Overlaps: a supplier return can be one, also while it still waits.
--   4. `write_off_records` refuses a request of another kind. An API image from before this migration would approve a
--      return as a plain write-off: its transaction now fails and nothing changes.
--   5. `supplier_return_requests` with its lines: what the return will be. An approved request becomes the supplier return
--      with the same id.
--   6. `transfer_short_close_requests`: the transfer a request wants to close short.
--
-- The new tables are written once: no UPDATE, DELETE or TRUNCATE.
--
-- Grants: none here. docs/operations/sql/approval-request-kinds-domain-grants.sql (deploy step 2). The auth lookup role
-- (BYPASSRLS) must hold nothing.
--
-- DATA-LIFECYCLE CLASSIFICATION (XIV): BUSINESS-CLASS. UUIDs, quantities, dates, enumerated codes and a bounded note. No
-- PII and no payment data.
--
-- Lock impact: one short transaction. The new CHECKs read the four write-off tables, which are small, under ACCESS
-- EXCLUSIVE. The foreign keys take SHARE ROW EXCLUSIVE on goods_receipts, goods_receipt_lines and shipment_transfers.
-- lock_timeout 2s bounds each wait for a lock; on a timeout nothing changed, run it again.
--
-- Reversal: 0175_approval_request_kinds.down.sql REFUSES while a request of a new kind, or an overlap with one, exists.

BEGIN;

SET LOCAL lock_timeout = '2s';

-- 1. The request.

ALTER TABLE write_off_requests
  ADD COLUMN kind               TEXT NOT NULL DEFAULT 'write_off',
  ADD COLUMN barred_approver_id UUID,
  ADD CONSTRAINT write_off_requests_kind CHECK (kind IN ('write_off', 'supplier_return', 'transfer_short_close')),
  -- A short close always names who dispatched the goods; no other kind bars anybody but the recorder.
  ADD CONSTRAINT write_off_requests_barred CHECK ((kind = 'transfer_short_close') = (barred_approver_id IS NOT NULL)),
  ADD CONSTRAINT write_off_requests_barred_never_approves
    CHECK (state <> 'approved' OR decided_by IS DISTINCT FROM barred_approver_id),
  ADD CONSTRAINT write_off_requests_replaces_kind CHECK (replaces_request_id IS NULL OR kind = 'write_off'),
  DROP CONSTRAINT write_off_requests_cause,
  ADD CONSTRAINT write_off_requests_cause CHECK (
    (state = 'recorded' AND approval_cause IS NULL)
    OR (state <> 'recorded' AND approval_cause IS NOT NULL
        AND (approval_cause IN ('always', 'unknown_value', 'over_limit', 'held_stock')
             OR (approval_cause = 'needs_owner_or_admin' AND kind = 'transfer_short_close'))));

-- 2. Its lines.

ALTER TABLE write_off_request_lines
  DROP CONSTRAINT write_off_request_lines_no,
  ADD CONSTRAINT write_off_request_lines_no CHECK (line_no BETWEEN 1 AND 200),
  DROP CONSTRAINT write_off_request_lines_kind,
  ADD CONSTRAINT write_off_request_lines_kind
    CHECK (kind IN ('event', 'counted_shortage', 'supplier_return', 'short_close')),
  DROP CONSTRAINT write_off_request_lines_shortage_product,
  ADD CONSTRAINT write_off_request_lines_shortage_product CHECK (kind = 'event' OR tenant_product_ref IS NOT NULL);

-- 3. Its overlaps.

ALTER TABLE write_off_request_overlaps
  DROP CONSTRAINT write_off_request_overlaps_kind,
  ADD CONSTRAINT write_off_request_overlaps_kind CHECK (kind IN ('write_off', 'move', 'count', 'supplier_return')),
  DROP CONSTRAINT write_off_request_overlaps_waiting,
  ADD CONSTRAINT write_off_request_overlaps_waiting CHECK (committed OR kind IN ('write_off', 'supplier_return'));

-- 4. Only a write-off leaves a write-off record.

CREATE FUNCTION write_off_records_request_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM write_off_requests r WHERE r.id = NEW.request_id AND r.kind <> 'write_off') THEN
    RAISE EXCEPTION 'write_off_records: the request is not a write-off' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER write_off_records_request_kind BEFORE INSERT ON write_off_records
  FOR EACH ROW WHEN (NEW.request_id IS NOT NULL) EXECUTE FUNCTION write_off_records_request_kind();

-- 5. The supplier return that a request asks for.

CREATE TABLE supplier_return_requests (
  request_id    UUID    PRIMARY KEY,
  tenant_id     UUID    NOT NULL,
  store_id      UUID    NOT NULL,
  receipt_id    UUID    NOT NULL,
  business_date DATE    NOT NULL,
  reason        TEXT    NOT NULL,
  note          TEXT,
  -- True: the supplier already took the goods when the return was asked for.
  goods_left    BOOLEAN NOT NULL,
  CONSTRAINT uq_supplier_return_requests_id_tenant UNIQUE (request_id, tenant_id),
  CONSTRAINT fk_supplier_return_requests_request
    FOREIGN KEY (request_id, tenant_id, store_id)
    REFERENCES write_off_requests (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_return_requests_receipt
    FOREIGN KEY (receipt_id, tenant_id) REFERENCES goods_receipts (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_return_requests_reason
    CHECK (reason IN ('damaged', 'expired', 'wrong_item', 'excess', 'recall', 'other')),
  CONSTRAINT supplier_return_requests_note CHECK (note IS NULL OR char_length(note) <= 500)
);

CREATE INDEX idx_supplier_return_requests_receipt ON supplier_return_requests (tenant_id, receipt_id);

CREATE TABLE supplier_return_request_lines (
  request_id      UUID          NOT NULL,
  line_seq        SMALLINT      NOT NULL,
  tenant_id       UUID          NOT NULL,
  receipt_line_id UUID          NOT NULL,
  quantity        NUMERIC(19,4) NOT NULL,
  CONSTRAINT supplier_return_request_lines_pk PRIMARY KEY (request_id, line_seq),
  CONSTRAINT uq_supplier_return_request_lines_receipt_line UNIQUE (request_id, receipt_line_id),
  CONSTRAINT fk_supplier_return_request_lines_request
    FOREIGN KEY (request_id, tenant_id) REFERENCES supplier_return_requests (request_id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_return_request_lines_receipt_line
    FOREIGN KEY (receipt_line_id, tenant_id) REFERENCES goods_receipt_lines (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_return_request_lines_seq CHECK (line_seq BETWEEN 1 AND 200),
  CONSTRAINT supplier_return_request_lines_quantity CHECK (quantity > 0 AND quantity <> 'NaN'::numeric)
);

-- 6. The transfer that a request wants to close short.

CREATE TABLE transfer_short_close_requests (
  request_id  UUID PRIMARY KEY,
  tenant_id   UUID NOT NULL,
  -- The destination store, which owns the request.
  store_id    UUID NOT NULL,
  transfer_id UUID NOT NULL,
  CONSTRAINT fk_transfer_short_close_requests_request
    FOREIGN KEY (request_id, tenant_id, store_id)
    REFERENCES write_off_requests (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_short_close_requests_transfer
    FOREIGN KEY (transfer_id, tenant_id) REFERENCES shipment_transfers (id, tenant_id) ON DELETE RESTRICT
);

CREATE INDEX idx_transfer_short_close_requests_transfer ON transfer_short_close_requests (tenant_id, transfer_id);

-- 7. Written once, and seen only by their tenant.

DO $$
DECLARE
  -- The empty-GUC CASE guard: '' reads as NULL, never a cast error.
  tenant_match CONSTANT text := 'tenant_id = CASE'
    || ' WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL'
    || ' ELSE current_setting(''app.current_tenant'', true)::uuid END';
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'supplier_return_requests', 'supplier_return_request_lines', 'transfer_short_close_requests'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION write_off_append_only()',
      t || '_append_only_row', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION write_off_append_only()',
      t || '_append_only_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_select', t, tenant_match);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, tenant_match);
  END LOOP;
END
$$;

COMMIT;
