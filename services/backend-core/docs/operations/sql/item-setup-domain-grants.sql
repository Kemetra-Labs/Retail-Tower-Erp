-- Domain-role grants for item setup (RTV-147, migration 0192). See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0192 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on these tables). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/item-setup-domain-grants.sql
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
-- with the boot check off, every item setup route fails with permission denied.
-- The tables are FORCE ROW LEVEL SECURITY by tenant, so the grants give access
-- only inside runWithTenantContext.
--
-- erpnext_item_setup_settings, erpnext_item_setup_products: SELECT, INSERT,
-- UPDATE. erpnext_item_setup_requests: also DELETE, old looks are pruned.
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

GRANT SELECT, INSERT, UPDATE ON erpnext_item_setup_settings TO :"domain_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON erpnext_item_setup_requests TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON erpnext_item_setup_products TO :"domain_role";

-- Verify the domain role: every row must read `t`.
SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('erpnext_item_setup_settings', 'SELECT'),
               ('erpnext_item_setup_settings', 'INSERT'),
               ('erpnext_item_setup_settings', 'UPDATE'),
               ('erpnext_item_setup_requests', 'SELECT'),
               ('erpnext_item_setup_requests', 'INSERT'),
               ('erpnext_item_setup_requests', 'UPDATE'),
               ('erpnext_item_setup_requests', 'DELETE'),
               ('erpnext_item_setup_products', 'SELECT'),
               ('erpnext_item_setup_products', 'INSERT'),
               ('erpnext_item_setup_products', 'UPDATE')) AS t(tbl, priv);

SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv)) AS domain_ok
  FROM (VALUES ('erpnext_item_setup_settings', 'SELECT'),
               ('erpnext_item_setup_settings', 'INSERT'),
               ('erpnext_item_setup_settings', 'UPDATE'),
               ('erpnext_item_setup_requests', 'SELECT'),
               ('erpnext_item_setup_requests', 'INSERT'),
               ('erpnext_item_setup_requests', 'UPDATE'),
               ('erpnext_item_setup_requests', 'DELETE'),
               ('erpnext_item_setup_products', 'SELECT'),
               ('erpnext_item_setup_products', 'INSERT'),
               ('erpnext_item_setup_products', 'UPDATE')) AS t(tbl, priv) \gset

\if :domain_ok
  \echo 'OK: domain role holds every required item setup grant.'
\else
  \echo 'FAILED: the domain role is missing a required grant (see the table above).'
  DO $$ BEGIN RAISE EXCEPTION 'item setup domain grants incomplete'; END $$;
\endif
