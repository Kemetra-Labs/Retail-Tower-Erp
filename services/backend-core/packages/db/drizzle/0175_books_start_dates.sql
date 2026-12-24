-- 0175_books_start_dates — Jira RTV-81 (RTV-31 slice 2a, `[GATED: migration]`). The one day a tenant's books start in
-- ERPNext, recorded BEFORE the opening balances. Lab and synthetic tenants only (owner decision of 2026-12-04, RT-1684
-- comment 19798), and recording is switched off in the code. Contract console-books-cutover.openapi.yaml 1.2.0-draft.
--
-- Append-only (SELECT and INSERT policies only): a move is a new row naming the row it replaces. The two partial unique
-- indexes keep the chain linear (one first row per tenant, at most one replacement per row), the database backstop of
-- the 409 `books_start_conflict`; the head of the chain is the tenant's start date (the 0158 pattern).
--
-- Locking: creates one empty table; no existing table is changed or scanned (the foreign key to `tenants` takes a brief
-- SHARE ROW EXCLUSIVE lock there, under lock_timeout).
-- Re-runnable: every CREATE is IF NOT EXISTS and every policy is dropped IF EXISTS first.
-- Rollback: 0175_books_start_dates.down.sql. It refuses while any start date exists.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS books_start_dates (
  id                   UUID        PRIMARY KEY,
  tenant_id            UUID        NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  start_date           DATE        NOT NULL,
  -- The record this one replaces; NULL for the tenant's first.
  replaces_id          UUID,
  recorded_by_user_id  UUID        NOT NULL,
  recorded_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_books_start_dates_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT fk_books_start_dates_replaces
    FOREIGN KEY (replaces_id, tenant_id) REFERENCES books_start_dates (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT books_start_dates_not_self CHECK (replaces_id IS NULL OR replaces_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_books_start_dates_first"
  ON books_start_dates (tenant_id) WHERE replaces_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_idx_books_start_dates_replaces"
  ON books_start_dates (replaces_id) WHERE replaces_id IS NOT NULL;

ALTER TABLE books_start_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE books_start_dates FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS books_start_dates_tenant_read ON books_start_dates;
DROP POLICY IF EXISTS books_start_dates_tenant_insert ON books_start_dates;
DROP POLICY IF EXISTS books_start_dates_platform_read ON books_start_dates;

CREATE POLICY books_start_dates_tenant_read ON books_start_dates
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY books_start_dates_tenant_insert ON books_start_dates
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

-- A platform admin reads (the rollback guard, support); a write always needs the tenant's own context.
CREATE POLICY books_start_dates_platform_read ON books_start_dates
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');

COMMIT;
