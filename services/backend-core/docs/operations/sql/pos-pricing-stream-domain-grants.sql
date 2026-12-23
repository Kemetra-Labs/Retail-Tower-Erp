-- Domain-role grants for the POS pricing stream tables (RTV-20 B2,
-- migration 0163). See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0163 and BEFORE the
-- API image that needs it is rolled, as the migration owner (or any role
-- allowed to grant on these tables). This file holds NO credential. Give psql
-- the connection through libpq environment variables
-- (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example), never as a URL
-- argument, and pass the environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/pos-pricing-stream-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release
-- (deploy/README.md), selected by the marker on the next line (RT-812):
-- deploy: every-release
--
-- The script stops on the first error and exits non-zero (ON_ERROR_STOP), and
-- also exits non-zero if the verification below finds a missing grant, so
-- deployment automation cannot accept a failed step.
--
-- Without these grants the API refuses to boot in production
-- (DOMAIN_REQUIRED_GRANTS in apps/api/src/auth/database-pools.ts, RT-212). The
-- tables are FORCE ROW LEVEL SECURITY by tenant, so the grants give access only
-- inside runWithTenantContext.
--
-- SELECT and INSERT table-level on all three tables. The only UPDATE is
-- column-level (the RT-1249 mechanism): what a till last reported in
-- pricing_device_revision_state, never its tenant, Store or device (the 0163
-- guard also refuses a recorded revision that moves back). Offline settings and
-- clock incidents are insert-only (a trigger also refuses UPDATE for every
-- role). Never grant DELETE or TRUNCATE: there is no DELETE policy, TRUNCATE is
-- not subject to row security, and the history is kept.
--
-- The auth lookup role must hold NO privilege on these tables
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS); it has BYPASSRLS, so any grant would expose
-- every tenant's pricing settings and tills.

\set ON_ERROR_STOP on

-- The domain role must be named explicitly: guessing a default could grant to
-- a role that DATABASE_URL does not use and still report success.
\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

BEGIN;

-- A table-level UPDATE would cover every column; clear it so only the columns
-- below remain. SELECT and INSERT are untouched.
REVOKE UPDATE ON pricing_offline_policy_revisions, pricing_device_revision_state, pricing_device_clock_incidents FROM :"domain_role";
GRANT SELECT, INSERT ON pricing_offline_policy_revisions, pricing_device_revision_state, pricing_device_clock_incidents TO :"domain_role";
GRANT UPDATE (last_received_revision, last_received_epoch, last_received_at, last_applied_revision, last_applied_epoch, device_applied_at, last_applied_ack_at, last_failed_revision, last_failed_epoch, last_failure_code, last_failed_at, last_clock_state, last_check_at) ON pricing_device_revision_state TO :"domain_role";

-- Verify the domain role: every row must read `t`.
SELECT t.tbl, t.priv, has_table_privilege(:'domain_role', t.tbl, t.priv) AS granted
  FROM (VALUES ('pricing_offline_policy_revisions', 'SELECT'),
               ('pricing_offline_policy_revisions', 'INSERT'),
               ('pricing_device_revision_state', 'SELECT'),
               ('pricing_device_revision_state', 'INSERT'),
               ('pricing_device_clock_incidents', 'SELECT'),
               ('pricing_device_clock_incidents', 'INSERT')) AS t(tbl, priv);

SELECT c.col, has_column_privilege(:'domain_role', 'pricing_device_revision_state', c.col, 'UPDATE') AS granted
  FROM (VALUES ('last_received_revision'),
               ('last_received_epoch'),
               ('last_received_at'),
               ('last_applied_revision'),
               ('last_applied_epoch'),
               ('device_applied_at'),
               ('last_applied_ack_at'),
               ('last_failed_revision'),
               ('last_failed_epoch'),
               ('last_failure_code'),
               ('last_failed_at'),
               ('last_clock_state'),
               ('last_check_at')) AS c(col);

-- No wider UPDATE; this must return no row.
SELECT c.relname AS tbl, a.attname AS col
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relname IN ('pricing_offline_policy_revisions', 'pricing_device_revision_state', 'pricing_device_clock_incidents')
   AND NOT (c.relname = 'pricing_device_revision_state' AND a.attname NOT IN ('tenant_id', 'store_id', 'device_id'))
   AND has_column_privilege(:'domain_role', c.oid, a.attnum, 'UPDATE');

SELECT (SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv))
          FROM (VALUES ('pricing_offline_policy_revisions', 'SELECT'),
                       ('pricing_offline_policy_revisions', 'INSERT'),
                       ('pricing_device_revision_state', 'SELECT'),
                       ('pricing_device_revision_state', 'INSERT'),
                       ('pricing_device_clock_incidents', 'SELECT'),
                       ('pricing_device_clock_incidents', 'INSERT')) AS t(tbl, priv))
       AND (SELECT bool_and(has_column_privilege(:'domain_role', 'pricing_device_revision_state', c.col, 'UPDATE'))
              FROM (VALUES ('last_received_revision'),
                           ('last_received_epoch'),
                           ('last_received_at'),
                           ('last_applied_revision'),
                           ('last_applied_epoch'),
                           ('device_applied_at'),
                           ('last_applied_ack_at'),
                           ('last_failed_revision'),
                           ('last_failed_epoch'),
                           ('last_failure_code'),
                           ('last_failed_at'),
                           ('last_clock_state'),
                           ('last_check_at')) AS c(col))
       AND NOT EXISTS (
             SELECT 1
               FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              WHERE c.relnamespace = 'public'::regnamespace
                AND c.relname IN ('pricing_offline_policy_revisions', 'pricing_device_revision_state', 'pricing_device_clock_incidents')
                AND NOT (c.relname = 'pricing_device_revision_state' AND a.attname NOT IN ('tenant_id', 'store_id', 'device_id'))
                AND has_column_privilege(:'domain_role', c.oid, a.attnum, 'UPDATE'))
       AS domain_ok \gset

\if :domain_ok
  COMMIT;
  \echo 'OK: domain role holds every required POS pricing stream grant.'
\else
  ROLLBACK;
  \echo 'FAILED: the domain role is missing a required grant or holds a wider UPDATE (see the tables above). Nothing was changed.'
  DO $$ BEGIN RAISE EXCEPTION 'POS pricing stream domain grants incomplete'; END $$;
\endif
