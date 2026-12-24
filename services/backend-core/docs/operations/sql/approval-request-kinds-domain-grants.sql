-- Domain-role grants for supplier return and short close requests (RTV-46,
-- migration 0183). See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0183 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on these tables). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/approval-request-kinds-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release
-- (deploy/README.md), selected by the marker on the next line (RT-812):
-- deploy: every-release
--
-- The script stops on the first error and exits non-zero (ON_ERROR_STOP), and
-- also exits non-zero if the verification below finds a missing grant.
--
-- SELECT and INSERT only: the tables are written once. Never grant UPDATE,
-- DELETE or TRUNCATE (TRUNCATE is not subject to row security).
--
-- The auth lookup role must hold NO privilege on these tables
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS); it has BYPASSRLS, so any grant would expose
-- every tenant's rows.

\set ON_ERROR_STOP on

\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

BEGIN;

REVOKE UPDATE ON supplier_return_requests, supplier_return_request_lines, transfer_short_close_requests FROM :"domain_role";
GRANT SELECT, INSERT ON supplier_return_requests, supplier_return_request_lines, transfer_short_close_requests TO :"domain_role";

-- Verify the domain role: every row must read `t`.
SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('supplier_return_requests', 'SELECT'),
               ('supplier_return_requests', 'INSERT'),
               ('supplier_return_request_lines', 'SELECT'),
               ('supplier_return_request_lines', 'INSERT'),
               ('transfer_short_close_requests', 'SELECT'),
               ('transfer_short_close_requests', 'INSERT')) AS t(tbl, priv);

-- No UPDATE on any column; every row must read `f`.
SELECT t.tbl, has_any_column_privilege(:'domain_role', t.tbl, 'UPDATE') AS wider
  FROM (VALUES ('supplier_return_requests'), ('supplier_return_request_lines'), ('transfer_short_close_requests')) AS t(tbl);

SELECT (SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv))
  FROM (VALUES ('supplier_return_requests', 'SELECT'),
               ('supplier_return_requests', 'INSERT'),
               ('supplier_return_request_lines', 'SELECT'),
               ('supplier_return_request_lines', 'INSERT'),
               ('transfer_short_close_requests', 'SELECT'),
               ('transfer_short_close_requests', 'INSERT')) AS t(tbl, priv))
       AND NOT (SELECT bool_or(has_any_column_privilege(:'domain_role', t.tbl, 'UPDATE'))
  FROM (VALUES ('supplier_return_requests'), ('supplier_return_request_lines'), ('transfer_short_close_requests')) AS t(tbl))
       AS domain_ok \gset

\if :domain_ok
  COMMIT;
  \echo 'OK: domain role holds every required approval request grant.'
\else
  ROLLBACK;
  \echo 'FAILED: the domain role is missing a required grant or holds an UPDATE (see the tables above). Nothing was changed.'
  DO $$ BEGIN RAISE EXCEPTION 'approval request kinds domain grants incomplete'; END $$;
\endif
