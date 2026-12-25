-- 0185_shift_void_cash.sql -- Jira RTV-101 [GATED: migration].
--
-- The cash of voided sales in a shift's close (contract `pos-shifts.openapi.yaml`
-- 1.8.0-draft, `cashVoidPayouts` and `cashVoidExceptions`).
--
-- 1. shift_closes.void_cash_reported: the close carried both lists, empty or not. FALSE is
--    every earlier close and every older till: "does not say", never "no void cash".
-- 2. shift_void_claims: a void is paid out by at most one shift (void_id is the primary key).
--    Only a payout that passed every rule claims its void.
-- 3. shift_void_lines: every line received, in the order received. A line that failed a rule
--    is kept as 'unresolved', never dropped. The sale, the approval and the users an exception
--    names are the till's statement: they have no foreign key, so odd content is stored
--    instead of failing the close.
--
-- Both tables are append-only for every role (0036 shift_cash_up_append_only()), with ENABLED
-- and FORCED row security and SELECT + INSERT tenant policies only.
-- shift_void_claims.void_id is a single-column FK (sale_voids has no composite UNIQUE to
-- target); the service takes the void from the close's own tenant and store.
--
-- FINANCIAL-OPERATIONAL class (§XIV): identifiers, amounts, timestamps and codes; no free text,
-- no PII, no secret. Retained with the close; never deleted.
--
-- Locks, one transaction: ACCESS EXCLUSIVE on shift_closes for a catalog change only (constant
-- default, no rewrite); SHARE ROW EXCLUSIVE on tenants, stores, shift_closes and sale_voids for
-- the new FKs (writes wait, reads continue). lock_timeout 5s; on a timeout nothing is applied.
-- Grants: docs/operations/sql/shift-void-cash-domain-grants.sql, after this migration and before
-- the API starts.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE shift_closes
  ADD COLUMN void_cash_reported BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE shift_void_claims (
  void_id    UUID  PRIMARY KEY REFERENCES sale_voids(id) ON DELETE RESTRICT,
  shift_id   UUID  NOT NULL,
  tenant_id  UUID  NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id   UUID  NOT NULL REFERENCES stores(id)  ON DELETE RESTRICT,
  CONSTRAINT fk_shift_void_claims_close
    FOREIGN KEY (shift_id, tenant_id, store_id)
    REFERENCES shift_closes (shift_id, tenant_id, store_id) ON DELETE RESTRICT
);

CREATE INDEX idx_shift_void_claims_shift ON shift_void_claims (tenant_id, shift_id);

CREATE TABLE shift_void_lines (
  shift_id              UUID           NOT NULL,
  -- Request order: the payouts, then the exceptions.
  position              INTEGER        NOT NULL,
  tenant_id             UUID           NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id              UUID           NOT NULL REFERENCES stores(id)  ON DELETE RESTRICT,
  kind                  TEXT           NOT NULL,
  -- In the close's currency.
  amount                NUMERIC(19,4)  NOT NULL,
  -- Payout only.
  void_ref              UUID,
  outcome               TEXT,
  -- Exception only, as the till stated them.
  sale_external_id      TEXT,
  reason                TEXT,
  paid_at               TIMESTAMPTZ,
  approval_id           UUID,
  approved_by_user_id   UUID,
  requested_by_user_id  UUID,
  PRIMARY KEY (shift_id, position),
  CONSTRAINT fk_shift_void_lines_close
    FOREIGN KEY (shift_id, tenant_id, store_id)
    REFERENCES shift_closes (shift_id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT shift_void_lines_position_non_negative CHECK (position >= 0),
  CONSTRAINT shift_void_lines_kind_valid CHECK (kind IN ('payout', 'exception')),
  CONSTRAINT shift_void_lines_amount_positive CHECK (amount > 0 AND amount <> 'NaN'::numeric),
  CONSTRAINT shift_void_lines_outcome_valid
    CHECK (outcome IS NULL OR outcome IN ('claimed', 'claimed_tenders_unknown', 'unresolved')),
  CONSTRAINT shift_void_lines_reason_valid
    CHECK (reason IS NULL OR reason IN ('void_refused', 'void_unconfirmed', 'payout_window_closed', 'none')),
  CONSTRAINT shift_void_lines_sale_external_id_length
    CHECK (sale_external_id IS NULL OR char_length(sale_external_id) BETWEEN 1 AND 64),
  CONSTRAINT shift_void_lines_payout_fields
    CHECK (num_nonnulls(void_ref, outcome) = CASE kind WHEN 'payout' THEN 2 ELSE 0 END),
  CONSTRAINT shift_void_lines_exception_fields
    CHECK (num_nonnulls(sale_external_id, reason, paid_at, approval_id, approved_by_user_id,
                        requested_by_user_id) = CASE kind WHEN 'exception' THEN 6 ELSE 0 END)
);

-- The lines a manager has to look at: the Console's `needs_review` filter and list mark.
CREATE INDEX idx_shift_void_lines_to_check
  ON shift_void_lines (tenant_id, shift_id)
  WHERE outcome IS DISTINCT FROM 'claimed';

-- "The same approval was used twice".
CREATE INDEX idx_shift_void_lines_approval
  ON shift_void_lines (tenant_id, approval_id)
  WHERE approval_id IS NOT NULL;

ALTER TABLE shift_void_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_void_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY shift_void_claims_tenant_select ON shift_void_claims
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);
CREATE POLICY shift_void_claims_tenant_insert ON shift_void_claims
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

ALTER TABLE shift_void_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_void_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY shift_void_lines_tenant_select ON shift_void_lines
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);
CREATE POLICY shift_void_lines_tenant_insert ON shift_void_lines
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE TRIGGER shift_void_claims_append_only_row
  BEFORE UPDATE OR DELETE ON shift_void_claims
  FOR EACH ROW EXECUTE FUNCTION shift_cash_up_append_only();
CREATE TRIGGER shift_void_claims_append_only_truncate
  BEFORE TRUNCATE ON shift_void_claims
  FOR EACH STATEMENT EXECUTE FUNCTION shift_cash_up_append_only();
CREATE TRIGGER shift_void_lines_append_only_row
  BEFORE UPDATE OR DELETE ON shift_void_lines
  FOR EACH ROW EXECUTE FUNCTION shift_cash_up_append_only();
CREATE TRIGGER shift_void_lines_append_only_truncate
  BEFORE TRUNCATE ON shift_void_lines
  FOR EACH STATEMENT EXECUTE FUNCTION shift_cash_up_append_only();

COMMIT;
