-- 0165_supplier_balance -- Jira RTV-42 (design version 3, approved 2026-12-23, comment 20714), `[GATED: migration]`.
--
-- Storage for what a tenant owes its suppliers, read from ERPNext, and for supplier credit used by a payment.
-- Contracts: erpnext-connector/supplier-balance-feed.yaml 1.0.0-draft, console-purchasing.openapi.yaml 1.1.0-draft
-- and erpnext-connector/posting-feed.yaml 1.22.0-draft. Additive: no existing row or column changes, and purchase
-- posting stays off for every tenant.
--
--   erpnext_supplier_balance_requests   One wanted reading. At most one `open` per tenant. The row of the reading in
--                                       use has `is_current`; its age is counted from `requested_at` (this clock).
--   erpnext_supplier_balance_documents  The documents of the current reading: every submitted invoice and debit note
--                                       with a balance, and every cancelled one, by its Retail Tower key.
--   erpnext_supplier_balance_totals     Each supplier's whole balance in the current reading.
--                                       Both are replaced whole by the next reading and never adjusted.
--   erpnext_posting_waits               A posting intent that the feed must not offer before another one has its final
--                                       outcome: a return to a supplier waits for the payments of its invoice.
--   supplier_payment_credits            The supplier credit (a return with unused credit) a payment uses.
--   idx_supplier_returns_invoice        The returns of an invoice.
--
-- Isolation: ENABLE + FORCE RLS with tenant policies (the empty-GUC CASE of 0154) on the five new tables: SELECT and
-- INSERT on all, UPDATE on the requests, DELETE on the requests and the two reading tables (old requests are pruned,
-- a reading is replaced whole). Composite foreign keys keep every reference inside its tenant.
--
-- Grants: none here. docs/operations/sql/supplier-balance-domain-grants.sql grants the domain role in deploy/README.md
-- step 2; the API refuses to boot without them (DOMAIN_REQUIRED_GRANTS).
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. Opaque ids, ERPNext document names, amounts and
-- instants. No secret and no personal data.
--
-- Locks: ONE transaction, lock_timeout 5s. The new tables are empty; their foreign keys take SHARE ROW EXCLUSIVE on
-- tenants, erpnext_posting_status, supplier_payments and supplier_returns until COMMIT, and the index build takes SHARE
-- on supplier_returns, which holds only documents recorded while posting is off. On a timeout nothing is applied.
--
-- Rollback: 0165_supplier_balance.down.sql. It refuses while a payment used credit or a posting waits for another.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE erpnext_supplier_balance_requests (
  id               UUID         PRIMARY KEY,
  tenant_id        UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  status           TEXT         NOT NULL DEFAULT 'open',
  currency_code    CHAR(3)      NOT NULL,
  max_rows         INTEGER      NOT NULL,
  requested_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ  NOT NULL,
  -- The Connector's first pull.
  pulled_at        TIMESTAMPTZ,
  -- The report. `reported_at` is this clock; `observed_at` is the Connector's, to the millisecond.
  reported_at      TIMESTAMPTZ,
  observed_at      TIMESTAMPTZ,
  failure_code     TEXT,
  report_hash      CHAR(64),
  -- Whether the report became the tenant's reading when it was recorded (false for a failure or a late, older one).
  applied          BOOLEAN,
  -- The reading in use now.
  is_current       BOOLEAN      NOT NULL DEFAULT false,
  CONSTRAINT erpnext_supplier_balance_requests_id_tenant_uk UNIQUE (id, tenant_id),
  -- `expired`: no report came in time. Its report is still accepted if it arrives.
  CONSTRAINT erpnext_supplier_balance_requests_status CHECK (status IN ('open', 'expired', 'completed', 'failed')),
  CONSTRAINT erpnext_supplier_balance_requests_currency CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT erpnext_supplier_balance_requests_max_rows CHECK (max_rows BETWEEN 1 AND 10000),
  CONSTRAINT erpnext_supplier_balance_requests_expiry CHECK (expires_at > requested_at),
  CONSTRAINT erpnext_supplier_balance_requests_report_whole CHECK (
    num_nonnulls(reported_at, observed_at, report_hash, applied)
      = CASE WHEN status IN ('completed', 'failed') THEN 4 ELSE 0 END),
  CONSTRAINT erpnext_supplier_balance_requests_failure CHECK (
    (status = 'failed') = (failure_code IS NOT NULL)
    AND (failure_code IS NULL OR failure_code IN ('result_too_large', 'read_failed'))),
  CONSTRAINT erpnext_supplier_balance_requests_applied CHECK (applied IS NOT TRUE OR status = 'completed'),
  CONSTRAINT erpnext_supplier_balance_requests_current CHECK (NOT is_current OR applied IS TRUE)
);

CREATE UNIQUE INDEX uq_erpnext_supplier_balance_requests_open
  ON erpnext_supplier_balance_requests (tenant_id) WHERE status = 'open';
CREATE UNIQUE INDEX uq_erpnext_supplier_balance_requests_current
  ON erpnext_supplier_balance_requests (tenant_id) WHERE is_current;
CREATE INDEX ix_erpnext_supplier_balance_requests_newest
  ON erpnext_supplier_balance_requests (tenant_id, requested_at DESC, id DESC);

CREATE TABLE erpnext_supplier_balance_documents (
  tenant_id           UUID           NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  request_id          UUID           NOT NULL,
  document_name       TEXT           NOT NULL,
  source_system       TEXT           NOT NULL,
  -- The Retail Tower key `<document_kind>:<document_id>`, in parts: a match on the UUID can use the index under RLS.
  document_kind       TEXT           NOT NULL,
  document_id         UUID           NOT NULL,
  cancelled           BOOLEAN        NOT NULL,
  -- ERPNext's own figure, never rounded here; none for a cancelled document.
  outstanding_amount  NUMERIC(27,9),
  PRIMARY KEY (tenant_id, document_name),
  CONSTRAINT erpnext_supplier_balance_documents_request_fk FOREIGN KEY (request_id, tenant_id)
    REFERENCES erpnext_supplier_balance_requests (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT erpnext_supplier_balance_documents_amount CHECK (
    cancelled = (outstanding_amount IS NULL) AND (outstanding_amount IS NULL OR outstanding_amount <> 0)),
  CONSTRAINT erpnext_supplier_balance_documents_lengths CHECK (
    char_length(document_name) BETWEEN 1 AND 140 AND char_length(source_system) BETWEEN 1 AND 100),
  CONSTRAINT erpnext_supplier_balance_documents_kind CHECK (document_kind IN ('supplier_invoice', 'supplier_return'))
);

CREATE INDEX ix_erpnext_supplier_balance_documents_key
  ON erpnext_supplier_balance_documents (tenant_id, document_id);
CREATE INDEX ix_erpnext_supplier_balance_documents_request
  ON erpnext_supplier_balance_documents (request_id);

CREATE TABLE erpnext_supplier_balance_totals (
  tenant_id       UUID           NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  request_id      UUID           NOT NULL,
  -- As reported. No foreign key: a Supplier ERPNext mirrors is not proof that ours still exists.
  supplier_ref    UUID           NOT NULL,
  ledger_balance  NUMERIC(27,9)  NOT NULL,
  PRIMARY KEY (tenant_id, supplier_ref),
  CONSTRAINT erpnext_supplier_balance_totals_request_fk FOREIGN KEY (request_id, tenant_id)
    REFERENCES erpnext_supplier_balance_requests (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT erpnext_supplier_balance_totals_amount CHECK (ledger_balance <> 0)
);

CREATE INDEX ix_erpnext_supplier_balance_totals_request
  ON erpnext_supplier_balance_totals (request_id);

CREATE TABLE erpnext_posting_waits (
  tenant_id     UUID  NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  intent_id     UUID  NOT NULL,
  waits_for_id  UUID  NOT NULL,
  PRIMARY KEY (intent_id, waits_for_id),
  CONSTRAINT erpnext_posting_waits_intent_fk FOREIGN KEY (intent_id, tenant_id)
    REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT erpnext_posting_waits_waits_for_fk FOREIGN KEY (waits_for_id, tenant_id)
    REFERENCES erpnext_posting_status (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT erpnext_posting_waits_not_self CHECK (intent_id <> waits_for_id)
);

CREATE INDEX ix_erpnext_posting_waits_waits_for ON erpnext_posting_waits (waits_for_id);

CREATE TABLE supplier_payment_credits (
  payment_id  UUID           NOT NULL,
  tenant_id   UUID           NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  return_id   UUID           NOT NULL,
  credit_seq  INTEGER        NOT NULL,
  amount      NUMERIC(19,6)  NOT NULL,
  PRIMARY KEY (payment_id, return_id),
  CONSTRAINT uq_supplier_payment_credits_seq UNIQUE (payment_id, credit_seq),
  CONSTRAINT fk_supplier_payment_credits_payment FOREIGN KEY (payment_id, tenant_id)
    REFERENCES supplier_payments (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT fk_supplier_payment_credits_return FOREIGN KEY (return_id, tenant_id)
    REFERENCES supplier_returns (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supplier_payment_credits_seq_range CHECK (credit_seq BETWEEN 1 AND 50),
  CONSTRAINT supplier_payment_credits_amount_positive CHECK (amount > 0)
);

CREATE INDEX idx_supplier_payment_credits_return ON supplier_payment_credits (tenant_id, return_id);
CREATE INDEX idx_supplier_returns_invoice
  ON supplier_returns (tenant_id, invoice_id) WHERE invoice_id IS NOT NULL;

DO $$
DECLARE
  p text[];
  own constant text := 'tenant_id = CASE WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL ELSE current_setting(''app.current_tenant'', true)::uuid END';
BEGIN
  FOREACH p SLICE 1 IN ARRAY ARRAY[
    ['erpnext_supplier_balance_requests', 'SELECT INSERT UPDATE DELETE'],
    ['erpnext_supplier_balance_documents', 'SELECT INSERT DELETE'],
    ['erpnext_supplier_balance_totals', 'SELECT INSERT DELETE'],
    ['erpnext_posting_waits', 'SELECT INSERT'],
    ['supplier_payment_credits', 'SELECT INSERT']]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', p[1]);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', p[1]);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', p[1] || '_tenant_read', p[1], own);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', p[1] || '_tenant_insert', p[1], own);
    IF p[2] LIKE '%UPDATE%' THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (%s) WITH CHECK (%s)', p[1] || '_tenant_update', p[1], own, own);
    END IF;
    IF p[2] LIKE '%DELETE%' THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE USING (%s)', p[1] || '_tenant_delete', p[1], own);
    END IF;
  END LOOP;
END
$$;

COMMIT;
