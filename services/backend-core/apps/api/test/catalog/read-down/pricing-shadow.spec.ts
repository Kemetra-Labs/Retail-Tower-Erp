/**
 * pricing-shadow.spec.ts — RTV-19 (spec 044 §5.1, PR-11 shadow) over the real ReadDownController +
 * ReadDownService + PricingSellPathAdapter (snapshot harness, Testcontainers Postgres, RLS-active).
 *
 * A dedicated tenant/store/products, legacy authority throughout. Pricing data is hand-seeded at
 * revision 1 with triggers off (the pricing-authority.spec precedent), with an import run whose
 * change-log watermark is the head at seed time.
 *
 * What this proves:
 *   - a legacy snapshot compares every served row with the resolver and counts each non-equal
 *     class on `pricing_shadow_mismatch_total`: a same-price row is equal, a different price is
 *     `unexplained`, a zero legacy price is `blocked_exception`;
 *   - a legacy change after the import watermark turns its row into `import_lag`, on the delta read;
 *   - RTV-19 A2: an equal pair missing from the store's pricing projection (the revision never
 *     reached the store) is `unexplained`;
 *   - the served prices are legacy's, unchanged by the shadow;
 *   - a tenant that was never imported, or one served by `pricing`, records nothing;
 *   - a shadow that fails in SQL (aborting the statement) leaves the read's transaction usable:
 *     the snapshot still answers 200 with legacy prices, and the failure is counted.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import * as shadowMetrics from "../../../src/catalog/read-down/pricing-shadow.metrics";
import { PricingSellPathAdapter } from "../../../src/pricing/pricing-sell-path.adapter";
import {
  resetHarness,
  startSnapshotHarness,
  stopSnapshotHarness,
  type HarnessHandle,
} from "./snapshot/__snapshot-harness";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("5e0e01");
const TENANT = id("5e0a01");
const STORE = id("5e0c01");
const BOOK = id("5e0b01");
const ZONE = id("5e0b02");
const CS1 = id("5e0b03");
/** Legacy 10.00, Pricing 10.00: equal. */
const P_EQUAL = id("5e0d01");
/** Legacy 7.00, Pricing 9.00: unexplained. */
const P_DIFF = id("5e0d02");
/** Legacy 0.00 (a §4.4 exception), no Pricing event: blocked_exception. */
const P_ZERO = id("5e0d03");
/** Legacy 4.00 = Pricing 4.00 at import; legacy moves to 4.50 after the watermark: import_lag. */
const P_LAG = id("5e0d04");

let h: HarnessHandle;
let mismatch: jest.SpyInstance;
let failure: jest.SpyInstance;

interface SnapshotPage {
  items: Array<{ product_id: string; price: { amount: string } }>;
  cursor: string;
}

function skip(): boolean {
  if (!h.harness) {
    // eslint-disable-next-line no-console
    console.warn("[pricing-shadow.spec] skipping — Docker unavailable");
    return true;
  }
  return false;
}

async function withReplica(fn: (query: (sql: string, params?: unknown[]) => Promise<unknown>) => Promise<void>): Promise<void> {
  const c = await h.harness!.env.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await fn((sql, params) => c.query(sql, params as never));
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

async function setAuthority(authority: "legacy" | "pricing"): Promise<void> {
  await withReplica(async (query) => {
    await query(`UPDATE tenant_pricing_authority SET authority = $2 WHERE tenant_id = $1`, [TENANT, authority]);
  });
}

async function snapshot(): Promise<SnapshotPage> {
  const res = await h.harness!.http().get("/api/pos/v1/catalog/snapshot").set("X-Pos-Pricing-Capable", "1");
  expect(res.status).toBe(200);
  return res.body as SnapshotPage;
}

const priceOf = (page: SnapshotPage, productId: string): string | undefined =>
  page.items.find((row) => row.product_id === productId)?.price.amount;

/** Mismatch counts recorded since the last reset, by class. */
function recorded(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [cls, n] of mismatch.mock.calls as Array<[string, number]>) out[cls] = (out[cls] ?? 0) + n;
  return out;
}

beforeAll(async () => {
  h = await startSnapshotHarness();
  if (!h.harness) return;
  const admin = h.harness.env.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'pricing-shadow@test.invalid') ON CONFLICT DO NOTHING`, [ACTOR]);
  await admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'pricing-shadow', 'Pricing Shadow', 'EGP')`,
    [TENANT],
  );
  await admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $2, 'PSH', 'PSH', 'UTC', true)`,
    [STORE, TENANT],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, default_price, default_currency_code, is_active, tax_category, created_by, updated_by)
     VALUES ($1, $5, 'PSH Equal', '10.00', 'EGP', true, 'standard', $6, $6),
            ($2, $5, 'PSH Diff', '7.00', 'EGP', true, 'standard', $6, $6),
            ($3, $5, 'PSH Zero', '0.00', 'EGP', true, 'standard', $6, $6),
            ($4, $5, 'PSH Lag', '4.00', 'EGP', true, 'standard', $6, $6)`,
    [P_EQUAL, P_DIFF, P_ZERO, P_LAG, TENANT, ACTOR],
  );
  await withReplica(async (query) => {
    await query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', 'retail', true, $3, $3)`,
      [BOOK, TENANT, ACTOR],
    );
    await query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, $3, 'DEFAULT', 'DEFAULT', true, $4, $4)`,
      [ZONE, TENANT, BOOK, ACTOR],
    );
    await query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, created_by_user_id, correlation_id, published_by_user_id, published_at)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'seed', 'published', 1, $3, $3, $3, now())`,
      [CS1, TENANT, ACTOR],
    );
    await query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
       VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $3)`,
      [TENANT, CS1, ACTOR],
    );
    await query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 1, $3, $3)`,
      [TENANT, STORE, ACTOR],
    );
    const event = `INSERT INTO price_events (id, tenant_id, price_book_id, scope, store_id, product_id, price, currency_code, time_basis,
                                             effective_from, effective_to, state, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
                   VALUES (gen_random_uuid(), $1, $2, 'book', NULL, $3, $4, 'EGP', 'absolute', '2020-01-01T00:00:00Z', NULL, 'active', 1, $5, 'legacy_import', $6, $6)`;
    await query(event, [TENANT, BOOK, P_EQUAL, "10.00", CS1, ACTOR]);
    await query(event, [TENANT, BOOK, P_DIFF, "9.00", CS1, ACTOR]);
    await query(event, [TENANT, BOOK, P_LAG, "4.00", CS1, ACTOR]);
  });
}, 180_000);

afterAll(async () => {
  await stopSnapshotHarness(h);
}, 60_000);

beforeEach(async () => {
  resetHarness(h);
  mismatch = jest.spyOn(shadowMetrics, "recordPricingShadowMismatch");
  failure = jest.spyOn(shadowMetrics, "recordPricingShadowFailure");
  if (h.harness) {
    h.harness.contextGuard.tenantId = TENANT;
    h.harness.contextGuard.storeId = STORE;
    await setAuthority("legacy");
  }
});

afterEach(() => jest.restoreAllMocks());

/** Record the import run at the current change-log head (the import watermark). */
async function recordImport(): Promise<void> {
  await h.harness!.env.admin.query(
    `INSERT INTO pricing_import_runs (id, tenant_id, import_instant, change_log_sequence, revision_no, counts, created_by_user_id, correlation_id)
     SELECT gen_random_uuid(), $1, now(), COALESCE(max(sequence), 0), 1, '{}'::jsonb, $2, $2 FROM catalog_change_log WHERE tenant_id = $1`,
    [TENANT, ACTOR],
  );
}

/** Wait until every change this tenant has logged is below the server's visibility horizon. */
async function waitForSeedBelowHorizon(deadline: number): Promise<void> {
  for (;;) {
    const r = await h.harness!.env.admin.query<{ settled: boolean }>(
      `SELECT COALESCE(bool_and(writer_xid::text::numeric < pg_snapshot_xmin(pg_current_snapshot())::text::numeric), true) AS settled
         FROM catalog_change_log WHERE tenant_id = $1`,
      [TENANT],
    );
    if (r.rows[0]?.settled) return;
    if (Date.now() >= deadline) throw new Error("the seed rows never passed the visibility horizon");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("RTV-19 read-down pricing shadow", () => {
  it("a tenant that was never imported records nothing", async () => {
    if (skip()) return;
    const page = await snapshot();
    expect(priceOf(page, P_DIFF)).toBe("7.00");
    expect(mismatch).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  it("a legacy snapshot counts each non-equal class and serves legacy prices", async () => {
    if (skip()) return;
    await recordImport();
    const page = await snapshot();
    expect(priceOf(page, P_EQUAL)).toBe("10.00");
    expect(priceOf(page, P_DIFF)).toBe("7.00");
    expect(recorded()).toEqual({ unexplained: 1, blocked_exception: 1 });
    expect(failure).not.toHaveBeenCalled();
  });

  it("RTV-19 A2: an equal price the store's tills would not receive is unexplained", async () => {
    if (skip()) return;
    const fanOut = (sql: string) => withReplica(async (query) => void (await query(sql, [TENANT, STORE, ACTOR])));
    await fanOut(`DELETE FROM pricing_revision_stores WHERE tenant_id = $1 AND store_id = $2 AND $3::uuid IS NOT NULL`);
    try {
      expect(priceOf(await snapshot(), P_EQUAL)).toBe("10.00");
      // P_DIFF as before, plus the two equal products, P_EQUAL and P_LAG.
      expect(recorded()).toEqual({ unexplained: 3, blocked_exception: 1 });
      expect(failure).not.toHaveBeenCalled();
    } finally {
      await fanOut(`INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 1, $3, $3)`);
    }
  });

  it("RTV-19 A2: a store that missed the revision ending its own price is unexplained", async () => {
    if (skip()) return;
    const storeEvent = "0a000000-0000-7000-8000-0000b1a2e001";
    const oldZone = "0a000000-0000-7000-8000-0000b1a2e002";
    await withReplica(async (query) => {
      // Revision 2 ended this store's 11.00 and never reached it: the head says 10.00, its tills still say 11.00.
      await query(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, 2, gen_random_uuid(), 'legacy_import', $2, $2)`,
        [TENANT, ACTOR],
      );
      await query(
        `INSERT INTO price_events (id, tenant_id, price_book_id, scope, store_id, product_id, price, currency_code, time_basis, effective_from,
                                   state, published_in_revision, ended_in_revision, change_set_id, source, created_by_user_id, correlation_id)
         VALUES ($1, $2, $3, 'store', $4, $5, '11.00', 'EGP', 'absolute', '2020-01-01T00:00:00Z', 'superseded', 1, 2, $6, 'legacy_import', $7, $7)`,
        [storeEvent, TENANT, BOOK, STORE, P_EQUAL, CS1, ACTOR],
      );
      // It also ended the store's membership of a Zone that prices P_LAG at 5.00.
      await query(
        `INSERT INTO price_zone_memberships (id, tenant_id, price_book_id, price_zone_id, store_id, effective_from, state, published_in_revision, ended_in_revision,
                                             created_by_user_id, correlation_id)
         VALUES ($1, $2, $3, $1, $4, '2020-01-01T00:00:00Z', 'superseded', 1, 2, $5, $5)`,
        [oldZone, TENANT, BOOK, STORE, ACTOR],
      );
      await query(
        `INSERT INTO price_events (id, tenant_id, price_book_id, scope, price_zone_id, product_id, price, currency_code, time_basis, effective_from,
                                   published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
         VALUES ($1, $2, $3, 'zone', $1, $4, '5.00', 'EGP', 'absolute', '2020-01-01T00:00:00Z', 1, $5, 'legacy_import', $6, $6)`,
        [oldZone, TENANT, BOOK, P_LAG, CS1, ACTOR],
      );
    });
    try {
      await snapshot();
      expect(recorded()).toEqual({ unexplained: 3, blocked_exception: 1 });
      expect(failure).not.toHaveBeenCalled();
    } finally {
      await withReplica(async (query) => {
        await query(`DELETE FROM price_events WHERE id = ANY($1::uuid[])`, [[storeEvent, oldZone]]);
        await query(`DELETE FROM price_zone_memberships WHERE id = $1`, [oldZone]);
        await query(`DELETE FROM pricing_revisions WHERE tenant_id = $1 AND revision_no = 2`, [TENANT]);
      });
    }
  });

  it("RTV-19 A2: an inactive store is not checked against a projection no publish sends it", async () => {
    if (skip()) return;
    const run = (sql: string) => withReplica(async (query) => void (await query(sql, [TENANT, STORE, ACTOR])));
    await run(`WITH off AS (UPDATE stores SET is_active = false WHERE tenant_id = $1 AND id = $2)
               DELETE FROM pricing_revision_stores WHERE tenant_id = $1 AND store_id = $2 AND $3::uuid IS NOT NULL`);
    try {
      await snapshot();
      expect(recorded()).toEqual({ unexplained: 1, blocked_exception: 1 });
      expect(failure).not.toHaveBeenCalled();
    } finally {
      await run(`WITH on_again AS (UPDATE stores SET is_active = true WHERE tenant_id = $1 AND id = $2)
                 INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 1, $3, $3)`);
    }
  });

  it("a legacy change after the import watermark is import_lag on the delta read", async () => {
    if (skip()) return;
    // The horizon is server-wide and specs share one Postgres: a transaction older than the seed
    // rows would put the snapshot cursor below them, and the delta would serve them again.
    await waitForSeedBelowHorizon(Date.now() + 20_000);
    const { cursor } = await snapshot();
    await h.harness!.env.admin.query(`UPDATE tenant_products SET default_price = '4.50' WHERE id = $1`, [P_LAG]);
    // The delta read serves a change only once every lower transaction on the server has finished
    // (RT-1625), so another spec's open transaction can hold this one back for a moment: re-read
    // from the same cursor until served (as delta/delta.spec.ts does). An unserved change is not
    // compared, so the counts stay exact.
    const deadline = Date.now() + 20_000;
    let ops: unknown[] = [];
    while (ops.length === 0 && Date.now() < deadline) {
      mismatch.mockClear();
      const res = await h.harness!.http().get("/api/pos/v1/catalog/deltas").query({ since: cursor });
      expect(res.status).toBe(200);
      ops = (res.body as { ops: unknown[] }).ops;
      if (ops.length === 0) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(ops).toHaveLength(1);
    expect(recorded()).toEqual({ import_lag: 1 });
  }, 60_000);

  it("under pricing there is nothing to compare", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    await snapshot();
    expect(mismatch).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  it("a shadow that fails in SQL leaves the read usable and is counted", async () => {
    if (skip()) return;
    jest.spyOn(PricingSellPathAdapter.prototype, "shadowCompare").mockImplementation(async (client) => {
      await client.query("SELECT 1 / 0");
      return null;
    });
    const page = await snapshot();
    expect(priceOf(page, P_DIFF)).toBe("7.00");
    expect(failure).toHaveBeenCalledTimes(1);
    expect(mismatch).not.toHaveBeenCalled();
  });
});
