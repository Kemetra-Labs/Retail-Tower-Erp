-- Domain-role grants for support access (RTV-58, migrations 0170 and 0172).
-- See docs/operations/database-roles.md.
--
-- OWNER-GATED: running this on any lab or live database needs the owner's
-- approval for that environment. It is NOT part of the routine deploy step 2.
--
-- Run per approved environment, AFTER `migrate up` has applied 0172, as the
-- migration owner (or any role allowed to grant on these tables). An environment
-- that ran it for 0170 only runs it again; that is safe. This file holds
-- NO credential. Give psql the connection through libpq environment variables
-- (see deploy/grants.env.example), never as a URL argument, and pass the
-- environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> -f docs/operations/sql/support-access-domain-grants.sql
--
-- The tables are NOT in DOMAIN_REQUIRED_GRANTS: the API boots without these
-- grants. The script stops on the first error and exits non-zero, also when the
-- verification below fails.
--
-- SELECT, INSERT and UPDATE only. Rows are never deleted: never grant DELETE or
-- TRUNCATE. The auth lookup role must hold no privilege on either table
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS).

\set ON_ERROR_STOP on

\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

GRANT SELECT, INSERT, UPDATE ON support_access_grants TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON support_access_notices TO :"domain_role";

SELECT has_table_privilege(:'domain_role', 'support_access_grants', 'SELECT')
   AND has_table_privilege(:'domain_role', 'support_access_grants', 'INSERT')
   AND has_table_privilege(:'domain_role', 'support_access_grants', 'UPDATE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_grants', 'DELETE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_grants', 'TRUNCATE')
   AND has_table_privilege(:'domain_role', 'support_access_notices', 'SELECT')
   AND has_table_privilege(:'domain_role', 'support_access_notices', 'INSERT')
   AND has_table_privilege(:'domain_role', 'support_access_notices', 'UPDATE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_notices', 'DELETE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_notices', 'TRUNCATE') AS domain_ok \gset

\if :domain_ok
  \echo 'OK: domain role holds exactly the support access grants it needs.'
\else
  \echo 'FAILED: the domain role is missing a support access grant or holds DELETE or TRUNCATE.'
  DO $$ BEGIN RAISE EXCEPTION 'support access domain grants incomplete or excessive'; END $$;
\endif
