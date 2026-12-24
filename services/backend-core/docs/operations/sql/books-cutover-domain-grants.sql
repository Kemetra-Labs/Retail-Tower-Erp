-- Domain-role grants for the books cutover (RT-1702, W10 RT-1684 slice II, migration 0158;
-- books_start_dates: RTV-81, migration 0179).
-- See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0158 and 0179 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on this table). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/books-cutover-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release
-- (deploy/README.md), selected by the marker on the next line (RT-812):
-- deploy: every-release
--
-- The script stops on the first error and exits non-zero (ON_ERROR_STOP), and
-- also exits non-zero if the verification below finds a missing grant, so
-- deployment automation cannot accept a failed step.
--
-- Without these grants the API refuses to boot in production
-- (DOMAIN_REQUIRED_GRANTS in apps/api/src/auth/database-pools.ts, RT-212).
-- The tables are FORCE ROW LEVEL SECURITY by tenant, so the grants give access
-- only inside runWithTenantContext, and only to the caller's own tenant's rows.
--
-- books_cutover_batches, books_cutover_parts: SELECT, INSERT. A batch and its
-- frozen parts are never edited or deleted (a failed batch is replaced by a new
-- one). books_start_dates: SELECT, INSERT (a moved date is a new row). Never UPDATE, DELETE or TRUNCATE (TRUNCATE is not subject to row
-- security).
--
-- The auth lookup role must hold NO privilege on these tables
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS); it has BYPASSRLS, so any grant would expose
-- every tenant's opening balances.

\set ON_ERROR_STOP on

-- The domain role must be named explicitly: guessing a default could grant to
-- a role that DATABASE_URL does not use and still report success.
\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

GRANT SELECT, INSERT ON books_cutover_batches TO :"domain_role";
GRANT SELECT, INSERT ON books_cutover_parts TO :"domain_role";
GRANT SELECT, INSERT ON books_start_dates TO :"domain_role";

SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('books_cutover_batches', 'SELECT'),
               ('books_cutover_batches', 'INSERT'),
               ('books_cutover_parts', 'SELECT'),
               ('books_cutover_parts', 'INSERT'),
               ('books_start_dates', 'SELECT'),
               ('books_start_dates', 'INSERT')) AS t(tbl, priv);

SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv)) AS domain_ok
  FROM (VALUES ('books_cutover_batches', 'SELECT'),
               ('books_cutover_batches', 'INSERT'),
               ('books_cutover_parts', 'SELECT'),
               ('books_cutover_parts', 'INSERT'),
               ('books_start_dates', 'SELECT'),
               ('books_start_dates', 'INSERT')) AS t(tbl, priv) \gset

\if :domain_ok
  \echo 'OK: domain role holds every required books cutover grant.'
\else
  \echo 'FAILED: the domain role is missing a required grant (see the table above).'
  DO $$ BEGIN RAISE EXCEPTION 'books cutover domain grants incomplete'; END $$;
\endif
