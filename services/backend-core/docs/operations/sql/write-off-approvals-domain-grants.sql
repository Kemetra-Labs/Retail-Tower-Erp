-- Domain-role grants for the write-off approval tables (RTV-28, migration
-- 0165). See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0165 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on these tables). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/write-off-approvals-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release
-- (deploy/README.md), selected by the marker on the next line (RT-812):
-- deploy: every-release
--
-- The script stops on the first error and exits non-zero (ON_ERROR_STOP), and
-- also exits non-zero if the verification below finds a missing grant.
--
-- SELECT and INSERT on the four tables and on stock_counts. The only UPDATE is
-- column-level: the decision on a request. Never grant DELETE or TRUNCATE:
-- TRUNCATE is not subject to row security, and the evidence is kept.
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

-- A table-level UPDATE would cover every column; clear it so only the columns
-- below remain. SELECT and INSERT are untouched.
REVOKE UPDATE ON write_off_requests, write_off_request_lines, write_off_request_overlaps, write_off_records FROM :"domain_role";
GRANT SELECT, INSERT ON write_off_requests, write_off_request_lines, write_off_request_overlaps, write_off_records, stock_counts TO :"domain_role";
GRANT UPDATE (state, decided_by, decided_at, decision_reason) ON write_off_requests TO :"domain_role";

-- Verify the domain role: every row must read `t`.
SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('write_off_requests', 'SELECT'),
               ('write_off_requests', 'INSERT'),
               ('write_off_request_lines', 'SELECT'),
               ('write_off_request_lines', 'INSERT'),
               ('write_off_request_overlaps', 'SELECT'),
               ('write_off_request_overlaps', 'INSERT'),
               ('write_off_records', 'SELECT'),
               ('write_off_records', 'INSERT'),
               ('stock_counts', 'SELECT'),
               ('stock_counts', 'INSERT')) AS t(tbl, priv);

SELECT c.col, has_column_privilege(:'domain_role', 'write_off_requests', c.col, 'UPDATE') AS granted
  FROM (VALUES ('state'),
               ('decided_by'),
               ('decided_at'),
               ('decision_reason')) AS c(col);

-- No wider UPDATE; this must return no row.
SELECT c.relname AS tbl, a.attname AS col
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relname IN ('write_off_requests', 'write_off_request_lines', 'write_off_request_overlaps', 'write_off_records')
   AND NOT (c.relname = 'write_off_requests' AND a.attname IN ('state', 'decided_by', 'decided_at', 'decision_reason'))
   AND has_column_privilege(:'domain_role', c.oid, a.attnum, 'UPDATE');

SELECT (SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv))
          FROM (VALUES ('write_off_requests', 'SELECT'),
                       ('write_off_requests', 'INSERT'),
                       ('write_off_request_lines', 'SELECT'),
                       ('write_off_request_lines', 'INSERT'),
                       ('write_off_request_overlaps', 'SELECT'),
                       ('write_off_request_overlaps', 'INSERT'),
                       ('write_off_records', 'SELECT'),
                       ('write_off_records', 'INSERT'),
                       ('stock_counts', 'SELECT'),
                       ('stock_counts', 'INSERT')) AS t(tbl, priv))
       AND (SELECT bool_and(has_column_privilege(:'domain_role', 'write_off_requests', c.col, 'UPDATE'))
              FROM (VALUES ('state'),
                           ('decided_by'),
                           ('decided_at'),
                           ('decision_reason')) AS c(col))
       AND NOT EXISTS (
             SELECT 1
               FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              WHERE c.relnamespace = 'public'::regnamespace
                AND c.relname IN ('write_off_requests', 'write_off_request_lines', 'write_off_request_overlaps', 'write_off_records')
                AND NOT (c.relname = 'write_off_requests' AND a.attname IN ('state', 'decided_by', 'decided_at', 'decision_reason'))
                AND has_column_privilege(:'domain_role', c.oid, a.attnum, 'UPDATE'))
       AS domain_ok \gset

\if :domain_ok
  COMMIT;
  \echo 'OK: domain role holds every required write-off approval grant.'
\else
  ROLLBACK;
  \echo 'FAILED: the domain role is missing a required grant or holds a wider UPDATE (see the tables above). Nothing was changed.'
  DO $$ BEGIN RAISE EXCEPTION 'write-off approval domain grants incomplete'; END $$;
\endif
