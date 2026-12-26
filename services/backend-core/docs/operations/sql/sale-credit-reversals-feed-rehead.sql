-- Re-head the rows the posting feed held for the voids and returns of credit sales (RTV-112).
-- See deploy/README.md and
-- apps/api/src/erp-sync/erpnext-posting/responsibilities-feed-gate.ts.
--
-- Why: while ERPNEXT_FEED_CREDIT_REVERSALS_ENABLED is off, the feed holds every
-- void and return of a credit sale, and the `sale_post` of a credit sale that
-- has one. A held row keeps its feed `sequence`, and a Connector whose cursor
-- has already moved past it would never see it. Run this script after EVERY
-- time the switch goes from off to on, right AFTER the API runs with it on (and only after the Connector supports
-- RTV-112): it gives each such row a fresh sequence ahead of every cursor.
--
-- It moves, per tenant:
--   1. pending `sale_post` rows of credit sales whose voids and returns are all
--      credit-sale reversals (and that have no refund);
--   2. then pending credit-sale reversals whose `sale_post` is already posted.
-- A reversal of a sale that is not posted yet stays: the acknowledgement of the
-- sale re-heads it. Each tenant's rows move under that tenant's posting-feed
-- sequence lock (`lockPostingFeedSequence`). Re-running it only offers the same
-- rows again, which the Connector's exactly-once keys absorb.
--
-- Run it as the migration owner, with the connection in libpq environment
-- variables (PGHOST/PGUSER/PGPASSWORD/...; see deploy/grants.env.example),
-- never as a URL argument:
--   psql -X -f docs/operations/sql/sale-credit-reversals-feed-rehead.sql
--
-- The script stops on the first error and exits non-zero (ON_ERROR_STOP).

\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
  t uuid;
  reversal uuid;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  -- A session that set app.current_tenant before holds '' (not NULL) after
  -- that transaction, and the tenants policy casts it to uuid: start from a
  -- valid nil uuid so the policy evaluates (is_platform_admin admits all).
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    PERFORM pg_advisory_xact_lock(hashtextextended('erpnext-posting-feed' || ':' || t::text, 0));

    UPDATE erpnext_posting_status ps
       SET sequence = DEFAULT, updated_at = now()
      FROM sales s
     WHERE ps.tenant_id = t
       AND ps.status = 'pending'
       AND ps.kind = 'sale_post'
       AND s.id = ps.sale_id
       AND s.responsibility_count > 0
       AND (SELECT count(*) FROM sale_responsibilities sr WHERE sr.sale_id = s.id) = s.responsibility_count
       AND NOT EXISTS (SELECT 1 FROM sale_refunds f WHERE f.sale_id = s.id)
       AND (EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id)
            OR EXISTS (SELECT 1 FROM sale_returns r WHERE r.sale_id = s.id))
       AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id
                        AND NOT EXISTS (SELECT 1 FROM sale_credit_reversals cv WHERE cv.void_id = v.id))
       AND NOT EXISTS (SELECT 1 FROM sale_returns r WHERE r.sale_id = s.id
                        AND NOT EXISTS (SELECT 1 FROM sale_credit_reversals cr WHERE cr.return_id = r.id));

    -- One at a time, so the reversals keep their order.
    FOR reversal IN
      SELECT rv.id
        FROM erpnext_posting_status rv
        JOIN erpnext_posting_status sp
          ON sp.tenant_id = rv.tenant_id AND sp.sale_id = rv.sale_id
         AND sp.kind = 'sale_post' AND sp.status = 'posted'
       WHERE rv.tenant_id = t
         AND rv.status = 'pending'
         AND rv.kind = 'reversal'
         AND EXISTS (SELECT 1 FROM sale_credit_reversals cr
                      WHERE cr.sale_id = rv.sale_id
                        AND (cr.void_id = rv.source_ref_id OR cr.return_id = rv.source_ref_id))
       ORDER BY rv.sequence
    LOOP
      UPDATE erpnext_posting_status SET sequence = DEFAULT, updated_at = now() WHERE id = reversal;
    END LOOP;
  END LOOP;
END
$$;

COMMIT;

\echo 'OK: held credit-sale reversal rows re-headed.'
