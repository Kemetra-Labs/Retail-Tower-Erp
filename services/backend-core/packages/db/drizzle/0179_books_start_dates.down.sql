-- Rollback of 0179_books_start_dates (RTV-81).
--
-- REFUSES (SQLSTATE P0001) while any start date exists: it is the audited day a tenant's books start. Back the rows up
-- and delete them explicitly first, with the owner's approval.
--
-- The table is FORCE ROW LEVEL SECURITY and the production migration owner is not a superuser, so the guard counts under
-- app.is_platform_admin (the platform read policy); a bare SELECT would see no rows. The nil tenant keeps the tenant
-- policy's cast valid. The ACCESS EXCLUSIVE lock closes the race with a record made during the rollback.
-- Re-runnable: a second run (the table already gone) does nothing.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  n bigint;
BEGIN
  IF to_regclass('books_start_dates') IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  LOCK TABLE books_start_dates IN ACCESS EXCLUSIVE MODE;
  EXECUTE 'SELECT count(*) FROM books_start_dates' INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION '0179 down refused: % books start date(s) exist; back up and delete them explicitly first', n;
  END IF;
END
$$;

DROP TABLE IF EXISTS books_start_dates;

COMMIT;
