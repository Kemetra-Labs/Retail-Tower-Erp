-- RTV-20 B4 — the store price list ("pricing projection") the till holds, its sync state, and the
-- acks waiting for upload (spec 043 §5.3, §5.4, §7.1, §9.2, §10.4).
--
-- [GATED: migration] approval: spec 043 §10.4, RTV-20 slice B4. Additive: three new tables that ship
-- empty. No existing table is touched and no price in use changes: the stream that fills them is
-- switched off in the build (`bootstrap/pricing-stream.ts`), and nothing sells from them yet.
--
-- ## pricing_segments
--
-- One row per price segment, exactly as served: `amount` and the instants stay the wire strings,
-- because the content hash is computed over them. Instants have one fixed-width UTC form, so text
-- order is time order.
--
--   generation   Which apply the row belongs to. `pricing_sync_state.active_generation` names the one
--                that sells; any other generation is staging or leftovers and must never be read for
--                a price. This replaces the separate staging table of spec 043 §10.4: promoting is one
--                small write, where copying a large price list would stop the till for over a second.
--                Old rows are deleted later, a few thousand at a time.
--
-- `provenance.origin` is always `pricing`, so it has no column.
--
-- ## pricing_sync_state
--
-- One row, for one pairing. A row of another pairing is replaced, so a re-paired till starts with no
-- price list. The `*_ms` columns are trusted time (the lower bound of the trusted clock), in whole
-- milliseconds since the Unix epoch.
--
--   authority, offline_mode … policy_revision_id
--                the last manifest's values, the settings already clamped (spec 043 §7.2)
--   etag         set only together with the applied pair and the values it names, so a 304 can never
--                vouch for anything the till does not hold
--   last_check_ms
--                the last successful check of the APPLIED pair (spec 043 §7.1)
--   failed_*     the last failed apply; cleared by the next successful one
--
-- ## pricing_ack_queue
--
-- One row per pairing, pair and status (the server's idempotency key). A repeat replaces the row and
-- takes a new id, so the answer to an older send never deletes a newer report.
--
-- No secrets, no PII.
--
-- ## Rollback
--
-- Ship a later migration with:
--   DROP TABLE IF EXISTS pricing_segments;
--   DROP TABLE IF EXISTS pricing_sync_state;
--   DROP TABLE IF EXISTS pricing_ack_queue;
-- The till then downloads its price list again.

CREATE TABLE IF NOT EXISTS pricing_segments (
  generation       INTEGER NOT NULL CHECK (generation > 0),
  tenant_id        TEXT    NOT NULL,
  product_id       TEXT    NOT NULL,
  sell_unit        TEXT    NOT NULL,
  from_at          TEXT    NOT NULL,
  to_at            TEXT    CHECK (to_at IS NULL OR to_at > from_at),
  amount           TEXT    NOT NULL,
  currency_code    TEXT    NOT NULL,
  tax_price_basis  TEXT    NOT NULL CHECK (tax_price_basis IN ('inclusive', 'exclusive')),
  source_scope     TEXT    NOT NULL CHECK (source_scope IN ('book', 'zone', 'store')),
  price_event_id   TEXT    NOT NULL,
  price_kind       TEXT    NOT NULL,
  pricing_revision INTEGER NOT NULL,
  PRIMARY KEY (generation, tenant_id, product_id, sell_unit, from_at)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS pricing_sync_state (
  id                     INTEGER PRIMARY KEY CHECK (id = 1),
  tenant_id              TEXT    NOT NULL,
  branch_id              TEXT    NOT NULL,
  terminal_id            TEXT    NOT NULL,
  paired_at              INTEGER NOT NULL,
  active_generation      INTEGER NOT NULL DEFAULT 0,
  authority              TEXT    CHECK (authority IN ('legacy', 'pricing')),
  offline_mode           TEXT    CHECK (offline_mode IN ('allow_cached', 'deny_if_stale', 'online_only')),
  max_staleness_seconds  INTEGER,
  warn_after_seconds     INTEGER,
  online_window_seconds  INTEGER,
  poll_interval_seconds  INTEGER,
  policy_revision_id     TEXT,
  etag                   TEXT,
  applied_revision       INTEGER,
  applied_epoch          INTEGER,
  content_hash           TEXT,
  entry_count            INTEGER,
  applied_at_ms          INTEGER,
  last_check_ms          INTEGER,
  failed_revision        INTEGER,
  failed_epoch           INTEGER,
  failure_code           TEXT CHECK (failure_code IN ('transport', 'page_inconsistent', 'malformed',
                           'invalid_segment', 'hash_mismatch', 'downgrade', 'storage')),
  failed_at_ms           INTEGER,
  CHECK ((active_generation = 0) = (applied_revision IS NULL)),
  CHECK (etag IS NULL OR applied_revision IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS pricing_ack_queue (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id         TEXT    NOT NULL,
  branch_id         TEXT    NOT NULL,
  terminal_id       TEXT    NOT NULL,
  paired_at         INTEGER NOT NULL,
  status            TEXT    NOT NULL CHECK (status IN ('received', 'applied', 'failed')),
  store_revision    INTEGER NOT NULL,
  time_basis_epoch  INTEGER NOT NULL,
  failure_code      TEXT    CHECK (failure_code IS NULL OR failure_code IN (
                      'transport', 'page_inconsistent', 'malformed', 'invalid_segment', 'hash_mismatch',
                      'downgrade', 'storage')),
  applied_at_ms     INTEGER,
  clock_state       TEXT    NOT NULL CHECK (clock_state IN ('anchored', 'unverified', 'suspect')),
  CHECK ((status = 'failed') = (failure_code IS NOT NULL)),
  CHECK ((status = 'applied') = (applied_at_ms IS NOT NULL)),
  UNIQUE (tenant_id, branch_id, terminal_id, paired_at, store_revision, time_basis_epoch, status)
);
