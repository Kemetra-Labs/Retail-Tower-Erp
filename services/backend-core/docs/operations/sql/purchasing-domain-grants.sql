-- Domain-role grants for the purchasing domain (RT-1691, W10 I-10b, migration 0154).
-- See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0154 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on these tables). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/purchasing-domain-grants.sql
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
-- with the boot check off, every Console purchasing route fails with
-- permission denied. The tables are FORCE ROW LEVEL SECURITY by tenant, so the
-- grants give access only inside runWithTenantContext, and only to the
-- caller's own tenant's rows.
--
-- Every table but supplier_payment_allocations: SELECT, INSERT, UPDATE (a
-- document is an append-only fact, but its derived columns change after the
-- insert: a receipt's billing link, a line's returned quantity, an invoice's
-- paid amount, the frozen ERP references and the posting link).
-- supplier_payment_allocations: SELECT, INSERT. Never DELETE, and never
-- TRUNCATE (TRUNCATE is not subject to row security).
--
-- The auth lookup role must hold NO privilege on these tables
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS); it has BYPASSRLS, so any grant would expose
-- every tenant's purchasing records.

\set ON_ERROR_STOP on

-- The domain role must be named explicitly: guessing a default could grant to
-- a role that DATABASE_URL does not use and still report success.
\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

GRANT SELECT, INSERT, UPDATE ON tenant_purchasing_settings TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON suppliers TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON goods_receipts TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON goods_receipt_lines TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON supplier_invoices TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON supplier_invoice_lines TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON supplier_payments TO :"domain_role";
GRANT SELECT, INSERT ON supplier_payment_allocations TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON supplier_returns TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON supplier_return_lines TO :"domain_role";

SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('tenant_purchasing_settings', 'SELECT'), ('tenant_purchasing_settings', 'INSERT'),
               ('tenant_purchasing_settings', 'UPDATE'),
               ('suppliers', 'SELECT'), ('suppliers', 'INSERT'), ('suppliers', 'UPDATE'),
               ('goods_receipts', 'SELECT'), ('goods_receipts', 'INSERT'), ('goods_receipts', 'UPDATE'),
               ('goods_receipt_lines', 'SELECT'), ('goods_receipt_lines', 'INSERT'), ('goods_receipt_lines', 'UPDATE'),
               ('supplier_invoices', 'SELECT'), ('supplier_invoices', 'INSERT'), ('supplier_invoices', 'UPDATE'),
               ('supplier_invoice_lines', 'SELECT'), ('supplier_invoice_lines', 'INSERT'),
               ('supplier_invoice_lines', 'UPDATE'),
               ('supplier_payments', 'SELECT'), ('supplier_payments', 'INSERT'), ('supplier_payments', 'UPDATE'),
               ('supplier_payment_allocations', 'SELECT'), ('supplier_payment_allocations', 'INSERT'),
               ('supplier_returns', 'SELECT'), ('supplier_returns', 'INSERT'), ('supplier_returns', 'UPDATE'),
               ('supplier_return_lines', 'SELECT'), ('supplier_return_lines', 'INSERT'),
               ('supplier_return_lines', 'UPDATE')) AS t(tbl, priv);

SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv)) AS domain_ok
  FROM (VALUES ('tenant_purchasing_settings', 'SELECT'), ('tenant_purchasing_settings', 'INSERT'),
               ('tenant_purchasing_settings', 'UPDATE'),
               ('suppliers', 'SELECT'), ('suppliers', 'INSERT'), ('suppliers', 'UPDATE'),
               ('goods_receipts', 'SELECT'), ('goods_receipts', 'INSERT'), ('goods_receipts', 'UPDATE'),
               ('goods_receipt_lines', 'SELECT'), ('goods_receipt_lines', 'INSERT'), ('goods_receipt_lines', 'UPDATE'),
               ('supplier_invoices', 'SELECT'), ('supplier_invoices', 'INSERT'), ('supplier_invoices', 'UPDATE'),
               ('supplier_invoice_lines', 'SELECT'), ('supplier_invoice_lines', 'INSERT'),
               ('supplier_invoice_lines', 'UPDATE'),
               ('supplier_payments', 'SELECT'), ('supplier_payments', 'INSERT'), ('supplier_payments', 'UPDATE'),
               ('supplier_payment_allocations', 'SELECT'), ('supplier_payment_allocations', 'INSERT'),
               ('supplier_returns', 'SELECT'), ('supplier_returns', 'INSERT'), ('supplier_returns', 'UPDATE'),
               ('supplier_return_lines', 'SELECT'), ('supplier_return_lines', 'INSERT'),
               ('supplier_return_lines', 'UPDATE')) AS t(tbl, priv) \gset

\if :domain_ok
  \echo 'OK: domain role holds every required purchasing grant.'
\else
  \echo 'FAILED: the domain role is missing a required grant (see the table above).'
  DO $$ BEGIN RAISE EXCEPTION 'purchasing domain grants incomplete'; END $$;
\endif
