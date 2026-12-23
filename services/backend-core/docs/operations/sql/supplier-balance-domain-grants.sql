-- Domain-role grants for supplier balances read from ERPNext (RTV-42, migration
-- 0165). See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0165 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on these tables). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/supplier-balance-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release
-- (deploy/README.md), selected by the marker on the next line (RT-812):
-- deploy: every-release
--
-- The script stops on the first error and exits non-zero (ON_ERROR_STOP), and
-- also exits non-zero if the verification below finds a missing grant, so
-- deployment automation cannot accept a failed step.
--
-- Without these grants the API refuses to boot in production
-- (DOMAIN_REQUIRED_GRANTS in apps/api/src/auth/database-pools.ts, RT-212);
-- with the boot check off, every supplier balance, supplier payment and return
-- route and the posting feed fail with permission denied. The tables are FORCE ROW LEVEL SECURITY by tenant, so the
-- grants give access only inside runWithTenantContext.
--
-- erpnext_supplier_balance_requests: SELECT, INSERT, UPDATE, DELETE. A request
-- is opened, pulled and closed; closed ones are deleted after a week.
-- erpnext_supplier_balance_documents, erpnext_supplier_balance_totals: SELECT,
-- INSERT, DELETE. The next reading replaces them whole.
-- erpnext_posting_waits, supplier_payment_credits: SELECT, INSERT. Append-only.
-- Never grant TRUNCATE: it is not subject to row security.
--
-- The auth lookup role must hold NO privilege on these tables
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS); it has BYPASSRLS, so any grant would expose
-- every tenant's rows.

\set ON_ERROR_STOP on

-- The domain role must be named explicitly: guessing a default could grant to
-- a role that DATABASE_URL does not use and still report success.
\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

GRANT SELECT, INSERT, UPDATE, DELETE ON erpnext_supplier_balance_requests TO :"domain_role";
GRANT SELECT, INSERT, DELETE ON erpnext_supplier_balance_documents TO :"domain_role";
GRANT SELECT, INSERT, DELETE ON erpnext_supplier_balance_totals TO :"domain_role";
GRANT SELECT, INSERT ON erpnext_posting_waits TO :"domain_role";
GRANT SELECT, INSERT ON supplier_payment_credits TO :"domain_role";

-- Verify the domain role: every row must read `t`.
SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('erpnext_supplier_balance_requests', 'SELECT'),
               ('erpnext_supplier_balance_requests', 'INSERT'),
               ('erpnext_supplier_balance_requests', 'UPDATE'),
               ('erpnext_supplier_balance_requests', 'DELETE'),
               ('erpnext_supplier_balance_documents', 'SELECT'),
               ('erpnext_supplier_balance_documents', 'INSERT'),
               ('erpnext_supplier_balance_documents', 'DELETE'),
               ('erpnext_supplier_balance_totals', 'SELECT'),
               ('erpnext_supplier_balance_totals', 'INSERT'),
               ('erpnext_supplier_balance_totals', 'DELETE'),
               ('erpnext_posting_waits', 'SELECT'),
               ('erpnext_posting_waits', 'INSERT'),
               ('supplier_payment_credits', 'SELECT'),
               ('supplier_payment_credits', 'INSERT')) AS t(tbl, priv);

SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv)) AS domain_ok
  FROM (VALUES ('erpnext_supplier_balance_requests', 'SELECT'),
               ('erpnext_supplier_balance_requests', 'INSERT'),
               ('erpnext_supplier_balance_requests', 'UPDATE'),
               ('erpnext_supplier_balance_requests', 'DELETE'),
               ('erpnext_supplier_balance_documents', 'SELECT'),
               ('erpnext_supplier_balance_documents', 'INSERT'),
               ('erpnext_supplier_balance_documents', 'DELETE'),
               ('erpnext_supplier_balance_totals', 'SELECT'),
               ('erpnext_supplier_balance_totals', 'INSERT'),
               ('erpnext_supplier_balance_totals', 'DELETE'),
               ('erpnext_posting_waits', 'SELECT'),
               ('erpnext_posting_waits', 'INSERT'),
               ('supplier_payment_credits', 'SELECT'),
               ('supplier_payment_credits', 'INSERT')) AS t(tbl, priv) \gset

\if :domain_ok
  \echo 'OK: domain role holds every required supplier balance grant.'
\else
  \echo 'FAILED: the domain role is missing a required grant (see the table above).'
  DO $$ BEGIN RAISE EXCEPTION 'supplier balance domain grants incomplete'; END $$;
\endif
