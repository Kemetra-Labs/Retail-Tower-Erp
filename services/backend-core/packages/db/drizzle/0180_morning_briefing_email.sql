-- 0180_morning_briefing_email.sql
--
-- RTV-83 (AI-native path, step 13): who chose to get the morning summary by email, and what was
-- sent. [GATED: migration] Additive and reversible. Applying it to a lab or live database is NOT
-- authorized by this file.
--
--   morning_briefing_subscriptions  one row per (tenant, user) that ever chose. `enabled` false
--                                   is an opt-out; rows are never deleted.
--   morning_briefing_deliveries     one row per (tenant, user, local date), claimed BEFORE the
--                                   provider is called, so a person gets at most one summary a day.
--
-- RLS: ENABLE + FORCE, the 0036 CASE-GUC form. SELECT, INSERT, UPDATE for the caller's tenant; no
-- DELETE policy. No email address, body or figure is stored: ids, a language, timestamps, a status
-- and an error class name.
--
-- Grants: none here. docs/operations/sql/morning-briefing-domain-grants.sql (run by every release).
--
-- Rollback: 0180_morning_briefing_email.down.sql drops both tables; every choice is lost.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS morning_briefing_subscriptions (
  tenant_id   UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id     UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  enabled     BOOLEAN      NOT NULL,
  locale      TEXT         NOT NULL,
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  CONSTRAINT morning_briefing_subscriptions_locale_valid CHECK (locale IN ('en', 'ar'))
);

CREATE TABLE IF NOT EXISTS morning_briefing_deliveries (
  id                UUID         PRIMARY KEY,
  tenant_id         UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id           UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  local_date        DATE         NOT NULL,
  status            TEXT         NOT NULL,
  attempts          INTEGER      NOT NULL DEFAULT 1,
  last_error_class  TEXT,
  claimed_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  sent_at           TIMESTAMPTZ,
  CONSTRAINT morning_briefing_deliveries_status_valid CHECK (status IN ('claimed', 'sent', 'failed')),
  CONSTRAINT morning_briefing_deliveries_attempts_positive CHECK (attempts >= 1),
  CONSTRAINT morning_briefing_deliveries_sent_at_when_sent CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT morning_briefing_deliveries_once_a_day UNIQUE (tenant_id, user_id, local_date)
);

DO $$
DECLARE
  t TEXT;
  own TEXT := $own$tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END$own$;
BEGIN
  FOREACH t IN ARRAY ARRAY['morning_briefing_subscriptions', 'morning_briefing_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_select', t, own);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, own);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (%s) WITH CHECK (%s)', t || '_tenant_update', t, own, own);
  END LOOP;
END $$;

COMMIT;
