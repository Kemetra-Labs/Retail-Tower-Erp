-- 0143_cashier_authorization_losses.sql
--
-- RT-1621 (Planning RT-1620, option 4) — `[GATED: migration]`.
-- Owner authority: the owner chose option 4 and fail-open for pre-deployment
-- history on decision cards in the Claude Code chat on 2026-11-29 (RT-1620
-- comment 19304), and approved this gated migration the same day ("Approve and
-- build", RT-1621 comment 19305). Applying it to a lab or live database is NOT
-- authorized by that approval.
--
-- Creates ONE table, `cashier_authorization_losses`: the instant a cashier lost
-- their role (`role_ineligible`) or their access to a store
-- (`store_not_accessible`) at a store where they had been admitted before but
-- held NO live admission at that moment. RT-1619 records such a loss only by
-- ending a LIVE admission with `authorization_revoked`; with none live, nothing
-- recorded it, so once the role or access was restored the quarantine repair
-- (`claimedTimeAfterAuthorizationBoundary`) could attribute a sale claimed
-- inside the unauthorized gap on membership alone. A row here is a boundary the
-- repair reads exactly like a revoked admission's end: a later admission
-- supersedes it. Restores are not recorded: a restored cashier must be admitted
-- again before any legitimate sale, and that admission lifts the boundary.
--
-- Writer: `endAdmissionsForUser` (apps/api pos-cashier-admissions), in the same
-- transaction as the membership change, under the user's authorization lock.
-- Rows are never updated or deleted.
--
-- NO BACKFILL: losses before this migration are unknowable. A loss still in
-- effect stays covered by the RT-1619 fallback; a loss restored before this
-- migration is the accepted residual (owner decision: fail-open).
--
-- RLS: ENABLE + FORCE, the 0036 CASE-GUC form (a bare ::uuid cast throws 22P02
-- on an unset GUC). SELECT and INSERT only, limited to the caller's tenant; no
-- UPDATE and no DELETE policy. The store must belong to the same tenant
-- (composite FK below).
--
-- ---------------------------------------------------------------------------
-- DATA-LIFECYCLE CLASSIFICATION + RETENTION (§XIV)
-- ---------------------------------------------------------------------------
-- SECURITY-CLASS operational record: three ids, an instant and an enum cause.
-- NO PII beyond those ids, NO free text, NO money, NO secret. Retained for the
-- life of the tenant: a gate reads it, so it is never swept.
-- ---------------------------------------------------------------------------
--
-- Reversal: 0143_cashier_authorization_losses.down.sql drops ONLY this table.
-- SAFETY: that discards every recorded loss, so the repair would again
-- attribute a sale claimed inside a restored gap (fail-open). The down refuses
-- while any row exists.
--
-- Runtime grants are provisioned outside migrations:
-- docs/operations/sql/cashier-authorization-losses-domain-grants.sql (step 2 of
-- deploy/README.md), BEFORE the API that needs it starts.

BEGIN;

-- The foreign keys below take SHARE ROW EXCLUSIVE locks on `tenants`, `stores`
-- and `users`. lock_timeout 2s: if a lock is not granted in time the migration
-- fails and rolls back, instead of queueing behind a long transaction and
-- blocking every sign-in and session write (the 0097, 0101 and 0105 pattern).
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS cashier_authorization_losses (
  tenant_id   UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id    UUID         NOT NULL,
  user_id     UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  lost_at     TIMESTAMPTZ  NOT NULL,
  cause       TEXT         NOT NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- One marker per instant; the primary key also serves the repair's lookup
  -- (tenant, store, user, lost_at <= claimed time).
  CONSTRAINT cashier_authorization_losses_pkey PRIMARY KEY (tenant_id, store_id, user_id, lost_at),
  -- Same-tenant store: a row can never point at another tenant's store.
  CONSTRAINT fk_cashier_authorization_losses_store_tenant
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT cashier_authorization_losses_cause_valid
    CHECK (cause IN ('role_ineligible', 'store_not_accessible'))
);

ALTER TABLE cashier_authorization_losses ENABLE ROW LEVEL SECURITY;
ALTER TABLE cashier_authorization_losses FORCE  ROW LEVEL SECURITY;

CREATE POLICY cashier_authorization_losses_tenant_select ON cashier_authorization_losses
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY cashier_authorization_losses_tenant_insert ON cashier_authorization_losses
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

COMMIT;
