-- Domain-role grants for the morning summary email (RTV-83, migration 0174).
-- See docs/operations/database-roles.md.
--
-- Run AFTER `migrate up` has applied 0174 and BEFORE the API or worker image that needs it is
-- rolled, as the migration owner. This file holds NO credential. Give psql the connection through
-- libpq environment variables (see deploy/grants.env.example) and pass the DATABASE_URL role name:
--   psql -X -v domain_role=<role> -f docs/operations/sql/morning-briefing-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release (deploy/README.md), selected
-- by the marker on the next line (RT-812):
-- deploy: every-release
--
-- Both tables: SELECT, INSERT, UPDATE. Never DELETE and never TRUNCATE. The auth lookup role must
-- hold NO privilege on them.

\set ON_ERROR_STOP on

\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

GRANT SELECT, INSERT, UPDATE ON morning_briefing_subscriptions TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON morning_briefing_deliveries TO :"domain_role";

SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv)) AS domain_ok
  FROM (VALUES ('morning_briefing_subscriptions', 'SELECT'),
               ('morning_briefing_subscriptions', 'INSERT'),
               ('morning_briefing_subscriptions', 'UPDATE'),
               ('morning_briefing_deliveries', 'SELECT'),
               ('morning_briefing_deliveries', 'INSERT'),
               ('morning_briefing_deliveries', 'UPDATE')) AS t(tbl, priv) \gset

\if :domain_ok
  \echo 'OK: domain role holds every required morning summary grant.'
\else
  \echo 'FAILED: the domain role is missing a required grant.'
  DO $$ BEGIN RAISE EXCEPTION 'morning summary domain grants incomplete'; END $$;
\endif
