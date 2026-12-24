-- Domain-role grants for support access (RTV-58, migrations 0170, 0172, 0174 and 0175).
-- See docs/operations/database-roles.md.
--
-- OWNER-GATED: running this on any lab or live database needs the owner's
-- approval for that environment. It is NOT part of the routine deploy step 2.
--
-- Run per approved environment, AFTER `migrate up` has applied 0175, as the
-- migration owner (or any role allowed to grant on these tables). An environment
-- that ran it for an earlier one runs it again; that is safe. This file holds
-- NO credential. Give psql the connection through libpq environment variables
-- (see deploy/grants.env.example), never as a URL argument, and pass the
-- environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> -f docs/operations/sql/support-access-domain-grants.sql
--
-- The tables are NOT in DOMAIN_REQUIRED_GRANTS: the API boots without these
-- grants. The script stops on the first error and exits non-zero, also when the
-- verification below fails.
--
-- Run it only after every API instance runs the version that knows 0174: an older one
-- accepts a first-owner invitation under the ordinary rules. To pause the feature
-- later, revoke INSERT on support_owner_invitations and never SELECT: without SELECT
-- an invitation already sent would be accepted under the ordinary rules.
--
-- The API also locks the tenant row, which needs UPDATE on `tenants`; the domain role
-- has it already, and the verification below checks it.
--
-- SELECT, INSERT and UPDATE on the first three. Rows are never deleted: never grant DELETE or
-- TRUNCATE. The owner invitation marks (the fourth table) are never changed either: SELECT and
-- INSERT only. The auth lookup role must hold no privilege on any of them
-- (AUTH_LOOKUP_FORBIDDEN_GRANTS).

\set ON_ERROR_STOP on

\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

GRANT SELECT, INSERT, UPDATE ON support_access_grants TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON support_access_notices TO :"domain_role";
GRANT SELECT, INSERT, UPDATE ON support_owner_recoveries TO :"domain_role";
GRANT SELECT, INSERT ON support_owner_invitations TO :"domain_role";

SELECT has_table_privilege(:'domain_role', 'support_access_grants', 'SELECT')
   AND has_table_privilege(:'domain_role', 'support_access_grants', 'INSERT')
   AND has_table_privilege(:'domain_role', 'support_access_grants', 'UPDATE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_grants', 'DELETE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_grants', 'TRUNCATE')
   AND has_table_privilege(:'domain_role', 'support_access_notices', 'SELECT')
   AND has_table_privilege(:'domain_role', 'support_access_notices', 'INSERT')
   AND has_table_privilege(:'domain_role', 'support_access_notices', 'UPDATE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_notices', 'DELETE')
   AND NOT has_table_privilege(:'domain_role', 'support_access_notices', 'TRUNCATE')
   AND has_table_privilege(:'domain_role', 'support_owner_recoveries', 'SELECT')
   AND has_table_privilege(:'domain_role', 'support_owner_recoveries', 'INSERT')
   AND has_table_privilege(:'domain_role', 'support_owner_recoveries', 'UPDATE')
   AND NOT has_table_privilege(:'domain_role', 'support_owner_recoveries', 'DELETE')
   AND NOT has_table_privilege(:'domain_role', 'support_owner_recoveries', 'TRUNCATE')
   AND has_table_privilege(:'domain_role', 'support_owner_invitations', 'SELECT')
   AND has_table_privilege(:'domain_role', 'support_owner_invitations', 'INSERT')
   AND NOT has_table_privilege(:'domain_role', 'support_owner_invitations', 'UPDATE')
   AND NOT has_table_privilege(:'domain_role', 'support_owner_invitations', 'DELETE')
   AND NOT has_table_privilege(:'domain_role', 'support_owner_invitations', 'TRUNCATE')
   AND has_any_column_privilege(:'domain_role', 'tenants', 'UPDATE') AS domain_ok \gset

\if :domain_ok
  \echo 'OK: domain role holds exactly the support access grants it needs.'
\else
  \echo 'FAILED: the domain role is missing a support access grant or holds more than it needs.'
  DO $$ BEGIN RAISE EXCEPTION 'support access domain grants incomplete or excessive'; END $$;
\endif
