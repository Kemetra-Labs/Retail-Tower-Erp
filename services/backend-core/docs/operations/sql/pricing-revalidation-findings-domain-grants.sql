-- Domain-role grants for sale price revalidation findings (RTV-20 B5, migration 0201).
-- See docs/operations/database-roles.md.
--
-- Run ONCE per environment, AFTER `migrate up` has applied 0201 and BEFORE the
-- API image that needs it is rolled. This file holds NO credential. Give psql
-- the connection through libpq environment variables, and pass the
-- environment's DATABASE_URL role name:
--   psql -X -v domain_role=<role> \
--        -f docs/operations/sql/pricing-revalidation-findings-domain-grants.sql
-- deploy/apply-domain-grants.sh runs this in step 2 of every release
-- (deploy/README.md), selected by the marker on the next line (RT-812):
-- deploy: every-release
--
-- SELECT and INSERT only: findings are append-only evidence (a trigger refuses
-- UPDATE, DELETE and TRUNCATE). The auth lookup role must hold NO privilege.

\set ON_ERROR_STOP on

\if :{?domain_role}
\else
  \echo 'FAILED: pass -v domain_role=<the DATABASE_URL role name>.'
  DO $$ BEGIN RAISE EXCEPTION 'domain_role not set'; END $$;
\endif

BEGIN;

REVOKE UPDATE ON pricing_sale_line_findings FROM :"domain_role";
GRANT SELECT, INSERT ON pricing_sale_line_findings TO :"domain_role";

SELECT (SELECT bool_and(has_table_privilege(:'domain_role', t.tbl, t.priv))
          FROM (VALUES ('pricing_sale_line_findings', 'SELECT'),
                       ('pricing_sale_line_findings', 'INSERT')) AS t(tbl, priv))
       AND NOT (SELECT bool_or(has_column_privilege(:'domain_role', c.tbl, c.col, 'UPDATE'))
                  FROM (VALUES ('pricing_sale_line_findings', 'kind'),
                               ('pricing_sale_line_findings', 'tenant_id')) AS c(tbl, col))
       AS domain_ok \gset

\if :domain_ok
  COMMIT;
  \echo 'OK: domain role holds every required pricing sale revalidation findings grant.'
\else
  ROLLBACK;
  \echo 'FAILED: the domain role is missing a required grant or holds an UPDATE. Nothing was changed.'
  DO $$ BEGIN RAISE EXCEPTION 'pricing sale revalidation findings domain grants incomplete'; END $$;
\endif
