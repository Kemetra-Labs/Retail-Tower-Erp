/**
 * RT-1485 PR-11 core / PR-V1 — the read-only legacy-vs-Pricing equivalence sweep (spec 044 §5.1–§5.3)
 * against real Postgres (Testcontainers, every migration), as the NOBYPASSRLS `app_test` role.
 *
 * What this proves: a tenant with no import run is refused; after the import every pair of the sweep
 * set (every Store, active or not, plus the Book layer) is compared; a §4.4 exception is a
 * `blocked_exception`; a legacy change above the import watermark is `import_lag`, cleared by the
 * next delta import; legacy drift that bypassed the change log is `unexplained`; the report carries
 * ids and statuses only; the CLI wiring reads under the tenant pin in a READ ONLY transaction and
 * another tenant's pin sees nothing. Pricing bundle B: the wire-amount check catches an emitted
 * amount string that drops a significant digit, and the pass at the next future event boundary
 * catches a scheduled price that already diverges from legacy; both block the cutover.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import { setDefaultPriceIn } from "../../src/catalog/console-catalog/console-catalog.price";
import { runSweepCli, sweepFromEnv, sweepPoolConfig } from "../../src/cli/pricing-equivalence-sweep";
import { runFromEnv } from "../../src/cli/pricing-legacy-import";
import type { ParsedArgs } from "../../src/cli/pricing-legacy-import/cli";
import { runEquivalenceSweep, type LegacyImportResult, type SweepResult } from "../../src/pricing";
import { storeRevisions } from "../../src/pricing/legacy-import/projection-check";
import { APP_ROLE_NAME, APP_ROLE_PASSWORD, applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const id = (tag: string): string => `0e000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("15e0ac");
const T = id("15e0a1");
const OTHER = id("15e0a2");
const TZ = id("15e0a3");
const S_TZ = id("15e0c3");
const P_TZ = id("15e0d5");
const BOOK_TZ = id("15e0b1");
const ZONE_TZ = id("15e0b2");
const TW = id("15e0a4");
const S_TW = id("15e0c4");
const P_W1 = id("15e0d6");
const P_W2 = id("15e0d7");
const BOOK_TW = id("15e0b4");
const ZONE_TW = id("15e0b5");
const S_CAIRO = id("15e0c1");
const S_LONDON = id("15e0c2");
const P = { a: id("15e0d1"), b: id("15e0d2"), zero: id("15e0d3"), none: id("15e0d4") } as const;
const AT = new Date("2026-11-23T10:00:00.000Z");
const HOUR = 3_600_000;
const later = (h: number): Date => new Date(AT.getTime() + h * HOUR);

let env: PgTestEnv | null = null;
let dockerSkipped = false;
const admin = (): Pool => env!.admin;

async function seed(): Promise<void> {
  await admin().query(`INSERT INTO users (id, email) VALUES ($1, 'rt1485-sweep@test.invalid')`, [ACTOR]);
  for (const [tenant, slug] of [
    [T, "rt1485-sweep"],
    [OTHER, "rt1485-sweep-other"],
  ]) {
    await admin().query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, $2, $2, 'EGP')`, [tenant, slug]);
  }
  await admin().query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $3, 'CAI', 'CAI', 'Africa/Cairo', true), ($2, $3, 'LON', 'LON', 'Europe/London', false)`,
    [S_CAIRO, S_LONDON, T],
  );
  for (const [product, price] of [
    [P.a, "10.50"],
    [P.b, "5.00"],
    [P.zero, "0"],
    [P.none, null],
  ] as const) {
    await admin().query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $1::text, 'standard', $3::numeric, CASE WHEN $3::numeric IS NULL THEN NULL ELSE 'EGP' END, $4::uuid, $4::uuid)`,
      [product, T, price, ACTOR],
    );
  }
  await admin().query(
    `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, price, currency_code, created_by, updated_by)
     VALUES (gen_random_uuid(), $1, $2, $3, 9.75, 'EGP', $4, $4)`,
    [T, S_CAIRO, P.a, ACTOR],
  );
}

const importArgs: ParsedArgs = {
  tenantId: T,
  actorUserId: ACTOR,
  inputs: { currencyCode: "EGP", taxPriceBasis: "inclusive", referenceZone: null },
  dryRun: false,
  json: false,
};

async function runImport(at: Date): Promise<LegacyImportResult> {
  const r = await runFromEnv({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }, () => at)(importArgs);
  expect(r).toMatchObject({ outcome: expect.stringMatching(/^(imported|no_change)$/) });
  return r;
}

async function sweep(at: Date, tenantPin = T, tenant = T): Promise<SweepResult> {
  return runWithTenantContext(env!.app, { tenantId: tenantPin, isPlatformAdmin: false }, (client) => runEquivalenceSweep(client, tenant, at));
}

/**
 * TZ: a hand-built revision 1 with a Book event 12.00 and a DEFAULT-Zone event 10.00 for one product
 * (as a Pricing-authored Zone price could leave it), legacy 12.00, and an import run row.
 */
async function seedZoneTenant(): Promise<void> {
  await admin().query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'rt1485-sweep-zone', 'rt1485-sweep-zone', 'EGP')`, [TZ]);
  await admin().query(`INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $2, 'TZS', 'TZS', 'Africa/Cairo', true)`, [S_TZ, TZ]);
  await admin().query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by)
     VALUES ($1, $2, 'zone-hidden', 'standard', 12.00, 'EGP', $3, $3)`,
    [P_TZ, TZ, ACTOR],
  );
  const cs = id("15e0b3");
  const c = await admin().connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT set_config('app.current_tenant', $1, true), set_config('app.system_privilege', 'pricing_legacy_import', true)`, [TZ]);
    await c.query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', 'retail', true, $3, $3)`,
      [BOOK_TZ, TZ, ACTOR],
    );
    await c.query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id) VALUES ($1, $2, $3, 'DEFAULT', 'DEFAULT', true, $4, $4)`,
      [ZONE_TZ, TZ, BOOK_TZ, ACTOR],
    );
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id) VALUES ($1, $2, 'pricing', 'legacy_import', 'seed', 'draft', $3, $3)`,
      [cs, TZ, ACTOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id) VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $3)`,
      [TZ, cs, ACTOR],
    );
    await c.query(`UPDATE change_sets SET state = 'published', revision_no = 1, published_by_user_id = $2, published_at = now() WHERE id = $1`, [cs, ACTOR]);
    const insert = `INSERT INTO price_events (id, tenant_id, price_book_id, scope, price_zone_id, product_id, price, currency_code, time_basis,
                                              effective_from_local, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
                    VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'EGP', 'store_local', '2026-11-01 00:00:00', 1, $7, 'legacy_import', $8, $8)`;
    await c.query(insert, [TZ, BOOK_TZ, "book", null, P_TZ, "12.00", cs, ACTOR]);
    await c.query(insert, [TZ, BOOK_TZ, "zone", ZONE_TZ, P_TZ, "10.00", cs, ACTOR]);
    await c.query(`INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 1, $3, $3)`, [TZ, S_TZ, ACTOR]);
    await c.query(
      `INSERT INTO pricing_import_runs (id, tenant_id, import_instant, change_log_sequence, revision_no, counts, created_by_user_id, correlation_id)
       SELECT gen_random_uuid(), $1, $2, COALESCE(max(sequence), 0), 1, '{}'::jsonb, $3, $3 FROM catalog_change_log WHERE tenant_id = $1`,
      [TZ, AT, ACTOR],
    );
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

/**
 * TW: a hand-built revision 1 in OMR (a 3-digit currency for the resolver, unlisted in the
 * read-down's minor-unit map, which defaults to 2). P_W1 legacy 1.234 with a matching Book event:
 * equal at numeric(19,4), but the emitted wire amount is 1.23. P_W2 legacy 20.000 with Book events
 * 20.000 until 2026-12-01 (store_local) and 21.000 from then: equal now, divergent at the next
 * future event boundary.
 */
async function seedWireTenant(): Promise<void> {
  await admin().query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'rt1485-sweep-wire', 'rt1485-sweep-wire', 'OMR')`, [TW]);
  await admin().query(`INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $2, 'TWS', 'TWS', 'Africa/Cairo', true)`, [S_TW, TW]);
  for (const [product, price] of [
    [P_W1, "1.234"],
    [P_W2, "20.000"],
  ] as const) {
    await admin().query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by)
       VALUES ($1, $2, $5, 'standard', $3::numeric, 'OMR', $4, $4)`,
      [product, TW, price, ACTOR, product],
    );
  }
  const cs = id("15e0b6");
  const c = await admin().connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT set_config('app.current_tenant', $1, true), set_config('app.system_privilege', 'pricing_legacy_import', true)`, [TW]);
    await c.query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'OMR', 'inclusive', 'retail', true, $3, $3)`,
      [BOOK_TW, TW, ACTOR],
    );
    await c.query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id) VALUES ($1, $2, $3, 'DEFAULT', 'DEFAULT', true, $4, $4)`,
      [ZONE_TW, TW, BOOK_TW, ACTOR],
    );
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id) VALUES ($1, $2, 'pricing', 'legacy_import', 'seed', 'draft', $3, $3)`,
      [cs, TW, ACTOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id) VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $3)`,
      [TW, cs, ACTOR],
    );
    await c.query(`UPDATE change_sets SET state = 'published', revision_no = 1, published_by_user_id = $2, published_at = now() WHERE id = $1`, [cs, ACTOR]);
    const insert = `INSERT INTO price_events (id, tenant_id, price_book_id, scope, product_id, price, currency_code, time_basis,
                                              effective_from_local, effective_to_local, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
                    VALUES (gen_random_uuid(), $1, $2, 'book', $3, $4, 'OMR', 'store_local', $5, $6, 1, $7, 'legacy_import', $8, $8)`;
    await c.query(insert, [TW, BOOK_TW, P_W1, "1.234", "2026-11-01 00:00:00", null, cs, ACTOR]);
    await c.query(insert, [TW, BOOK_TW, P_W2, "20.000", "2026-11-01 00:00:00", "2026-12-01 00:00:00", cs, ACTOR]);
    await c.query(insert, [TW, BOOK_TW, P_W2, "21.000", "2026-12-01 00:00:00", null, cs, ACTOR]);
    await c.query(`INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 1, $3, $3)`, [TW, S_TW, ACTOR]);
    await c.query(
      `INSERT INTO pricing_import_runs (id, tenant_id, import_instant, change_log_sequence, revision_no, counts, created_by_user_id, correlation_id)
       SELECT gen_random_uuid(), $1, $2, COALESCE(max(sequence), 0), 1, '{}'::jsonb, $3, $3 FROM catalog_change_log WHERE tenant_id = $1`,
      [TW, AT, ACTOR],
    );
    // Published at AT, before the scheduled change: a projection starts at its publish instant.
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(`UPDATE pricing_revisions SET published_at = $2 WHERE tenant_id = $1`, [TW, AT]);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

function report(r: SweepResult) {
  if ("refused" in r) throw new Error(`refused: ${r.refused}`);
  return r;
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      return;
    }
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
  await seed();
  await seedZoneTenant();
  await seedWireTenant();
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dockerSkipped ? undefined : fn()), 120_000);

describe("legacy-vs-Pricing equivalence sweep (RT-1485 PR-11 core)", () => {
  maybe("refuses a tenant that was never imported", async () => {
    expect(await sweep(AT)).toEqual({ refused: "not_imported" });
  });

  maybe("after the import: every pair compared, the zero price blocked, nothing unexplained", async () => {
    await runImport(AT);
    const r = report(await sweep(later(1)));
    // 4 live products × (2 Stores, the inactive one included, + the Book layer).
    expect({ stores: r.stores, products: r.products, pairs: r.pairs, bookZone: r.bookZone, headRevision: r.headRevision }).toEqual({
      stores: 2,
      products: 4,
      pairs: 12,
      bookZone: "Europe/London",
      headRevision: 1,
    });
    expect(r.counts).toEqual({ equal: 9, reason_only: 0, import_lag: 0, blocked_exception: 3, unexplained: 0 });
    expect(r.cutoverReady).toBe(false);
    expect(new Set(r.samples.map((s) => `${s.cls}|${s.productId}`))).toEqual(new Set([`blocked_exception|${P.zero}`]));
  });

  maybe("a legacy change above the watermark is import_lag until the next delta import", async () => {
    // RTV-124: through the console's own price write, so the import below also proves it left price_history empty.
    const { rows } = await admin().query<{ at: Date }>(`SELECT updated_at AS at FROM tenant_products WHERE id = $1`, [P.b]);
    await runWithTenantContext(env!.app, { tenantId: T, isPlatformAdmin: false }, (client) =>
      setDefaultPriceIn(
        client,
        { tenantId: T, actorUserId: ACTOR, requestId: null },
        { productId: P.b, expectedUpdatedAt: rows[0]!.at.getTime(), price: { amount: "6.00", currencyCode: "EGP" } },
      ),
    );
    const r = report(await sweep(later(2)));
    expect(r.counts).toMatchObject({ import_lag: 3, blocked_exception: 3, unexplained: 0 });
    expect(r.samples.filter((s) => s.cls === "import_lag").map((s) => s.store).sort()).toEqual(["book", S_CAIRO, S_LONDON].sort());

    // Fix the exception on the legacy side too, then import the delta: everything agrees.
    await admin().query(`UPDATE tenant_products SET default_price = 1.00 WHERE id = $1`, [P.zero]);
    await runImport(later(3));
    const after = report(await sweep(later(4)));
    expect(after.headRevision).toBe(2);
    expect(after.counts).toEqual({ equal: 12, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 });
    // Priced pairs: a, b and the fixed zero price at 2 Stores + the Book layer; the unpriced
    // product is not wire-checked. Every import event already started, so no future boundary.
    expect(after.wireAmount).toEqual({ checked: 9, mismatches: 0, samples: [] });
    // RTV-19 A2: the active Store's pairs, the unpriced one included, read from its projection. No revision reaches the
    // inactive one until it is reactivated, so it is not checked and does not block.
    expect(after.projection).toEqual({ checked: 4, mismatches: 0, samples: [] });
    expect(after.futureBoundary).toBeNull();
    expect(after.cutoverReady).toBe(true);
    expect(after.samples).toEqual([]);
  });

  maybe("RTV-19 A2: a Store a revision never reached fails the projection check alone, and blocks the cutover", async () => {
    const replica = async (sql: string): Promise<void> => {
      const c = await admin().connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(sql, [T, S_CAIRO, ACTOR]);
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    };
    const reached = await admin().query<{ n: string }>(`SELECT revision_no::text AS n FROM pricing_revision_stores WHERE store_id = $1 ORDER BY revision_no`, [S_CAIRO]);
    expect(reached.rows.map((r) => r.n)).toEqual(["1", "2"]);
    const missing = async (revision: number) => {
      await replica(`DELETE FROM pricing_revision_stores WHERE tenant_id = $1 AND store_id = $2 AND $3::uuid IS NOT NULL AND revision_no >= ${revision}`);
      return report(await sweep(later(4)));
    };
    // Still on revision 1: revision 2 replaced the prices of b and zero, so its tills would hold neither.
    const behind = await missing(2);
    expect(behind.counts).toMatchObject({ equal: 12, unexplained: 0 });
    expect(behind.projection.checked).toBe(4);
    expect(new Set(behind.projection.samples.map((x) => `${x.store}|${x.productId}`))).toEqual(new Set([`${S_CAIRO}|${P.b}`, `${S_CAIRO}|${P.zero}`]));
    expect(behind.cutoverReady).toBe(false);
    // Never reached at all: nothing it is served can be in a projection.
    const never = await missing(1);
    expect(never.projection.mismatches).toBe(3);
    expect(JSON.stringify(never)).not.toMatch(/9\.75|10\.50/);
    for (const revision of [1, 2]) {
      await replica(`INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, ${revision}, $3, $3)`);
    }
    expect(report(await sweep(later(4))).cutoverReady).toBe(true);
  });

  maybe("a run that waited behind a later one imports at that run's instant: no rewrite, no revision", async () => {
    // The last import ran at later(3); this run's clock says later(2.5) (taken before the lock).
    const r = await runImport(new Date(AT.getTime() + 2.5 * HOUR));
    expect(r).toMatchObject({ outcome: "no_change", revisionNo: null });
    const runs = await admin().query<{ at: Date }>(`SELECT import_instant AS at FROM pricing_import_runs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`, [T]);
    expect(runs.rows[0]!.at).toEqual(later(3));
    expect(report(await sweep(later(4))).headRevision).toBe(2);
  });

  maybe("legacy drift that bypassed the change log is unexplained; the report holds ids and statuses only", async () => {
    const c = await admin().connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(`UPDATE store_product_overrides SET price = 9.00 WHERE tenant_id = $1 AND product_id = $2`, [T, P.a]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    const r = report(await sweep(later(5)));
    expect(r.counts).toEqual({ equal: 11, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 1 });
    expect(r.samples).toEqual([{ store: S_CAIRO, productId: P.a, cls: "unexplained", legacy: "priced", pricing: "priced" }]);
    expect(JSON.stringify(r)).not.toMatch(/9\.00|9\.75|10\.50/);
  });

  maybe("the Book-layer check resolves Book-scope events only: a default-Zone price cannot hide a wrong Book price", async () => {
    const r = report(await sweep(later(1), TZ, TZ));
    // The Store resolves through the default Zone (10.00) against legacy 12.00: unexplained. The
    // Book layer compares the Book event (12.00) with legacy 12.00: equal.
    expect(r.counts).toEqual({ equal: 1, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 1 });
    expect(r.samples).toEqual([{ store: S_TZ, productId: P_TZ, cls: "unexplained", legacy: "priced", pricing: "priced" }]);
  });

  maybe("the wire-amount check and the next-future-boundary pass both block the cutover (pricing bundle B)", async () => {
    const r = report(await sweep(later(1), TW, TW));
    // 2 products × (1 Store + the Book layer), all equal at numeric(19,4) now.
    expect(r.counts).toEqual({ equal: 4, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 });
    // P_W1 emits 1.23 for a resolver amount of 1.2340 at both keys; P_W2 agrees.
    expect(r.wireAmount.checked).toBe(4);
    expect(r.wireAmount.mismatches).toBe(2);
    expect(new Set(r.wireAmount.samples.map((x) => `${x.store}|${x.productId}`))).toEqual(new Set([`${S_TW}|${P_W1}`, `book|${P_W1}`]));
    // The next future start is P_W2's 21.000 at 2026-12-01 00:00 Africa/Cairo (UTC+2 then).
    expect(r.futureBoundary?.at).toBe("2026-11-30T22:00:00.000Z");
    expect(r.futureBoundary?.counts).toEqual({ equal: 2, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 2 });
    expect(r.futureBoundary?.wireAmount.mismatches).toBe(2);
    // The projection carries both prices now; at the boundary only P_W1 is still an equal pair.
    expect([r.projection, r.futureBoundary?.projection]).toEqual([{ checked: 2, mismatches: 0, samples: [] }, { checked: 1, mismatches: 0, samples: [] }]);
    expect(r.futureBoundary?.cutoverReady).toBe(false);
    expect(r.cutoverReady).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/1\.234|21\.000/);
  });

  maybe("another tenant's pin sees no import run (RLS)", async () => {
    expect(await sweep(later(5), OTHER)).toEqual({ refused: "not_imported" });
  });

  maybe("the CLI reads under the tenant pin in a READ ONLY transaction and exits 4 on blocking pairs", async () => {
    const lines: string[] = [];
    const code = await runSweepCli(["run", "--tenant", T, "--sample", "5"], {
      out: (l) => lines.push(l),
      run: sweepFromEnv({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }, () => later(6)),
    });
    expect(code).toBe(4);
    expect(lines).toContain("equal 11 · reason_only 0 · import_lag 0 · blocked_exception 0 · unexplained 1");
    expect(lines.at(-1)).toMatch(/not ready/);
  });

  maybe("RTV-19 A2: a Store that missed the revision ending its own price still holds that price", async () => {
    const replica = async (sql: string, params: unknown[]): Promise<void> => {
      const c = await admin().connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(sql, params as never);
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    };
    // Undo the drift above, then retire the override: Cairo falls back to the Book's 10.50.
    await replica(`UPDATE store_product_overrides SET price = 9.75 WHERE tenant_id = $1 AND product_id = $2`, [T, P.a]);
    await admin().query(`UPDATE store_product_overrides SET retired_at = now() WHERE tenant_id = $1 AND product_id = $2`, [T, P.a]);
    await runImport(later(7));
    expect(report(await sweep(later(8)))).toMatchObject({ headRevision: 3, cutoverReady: true, projection: { checked: 4, mismatches: 0 } });

    // More that revision 3 ended: Cairo's Zone membership (b at 8.00 there), its own price of the product
    // legacy leaves unpriced, and a price scheduled for 2030. The head ignores all three.
    const zone = id("15e0b9");
    await replica(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
       SELECT $2, $1, b.id, 'EAST', 'East', false, $3, $3 FROM price_books b WHERE b.tenant_id = $1`,
      [T, zone, ACTOR],
    );
    await replica(
      `INSERT INTO price_zone_memberships (id, tenant_id, price_book_id, price_zone_id, store_id, effective_from, state, published_in_revision, ended_in_revision,
                                           created_by_user_id, correlation_id)
       SELECT gen_random_uuid(), $1, b.id, $2, $3, '2026-11-01T00:00:00Z', 'superseded', 2, 3, $4, $4 FROM price_books b WHERE b.tenant_id = $1`,
      [T, zone, S_CAIRO, ACTOR],
    );
    for (const [scope, zoneId, store, product, price, from, ended] of [
      ["zone", zone, null, P.b, "8.00", "2026-11-01T00:00:00Z", null],
      ["store", null, S_CAIRO, P.none, "3.25", "2026-11-01T00:00:00Z", 3],
      ["store", null, S_CAIRO, P.zero, "2.00", "2030-01-01T00:00:00Z", 3],
    ] as const) {
      await replica(
        `INSERT INTO price_events (id, tenant_id, price_book_id, scope, price_zone_id, store_id, product_id, price, currency_code, time_basis, effective_from,
                                   state, published_in_revision, ended_in_revision, change_set_id, source, created_by_user_id, correlation_id)
         SELECT gen_random_uuid(), $1, b.id, $2, $3, $4, $5, $6, 'EGP', 'absolute', $7, CASE WHEN $8::int IS NULL THEN 'active' ELSE 'superseded' END, 2, $8::int, gen_random_uuid(), 'legacy_import', $9, $9
           FROM price_books b WHERE b.tenant_id = $1`,
        [T, scope, zoneId, store, product, price, from, ended, ACTOR],
      );
    }
    expect(report(await sweep(later(8)))).toMatchObject({ cutoverReady: true, projection: { checked: 4, mismatches: 0 }, futureBoundary: null });

    await replica(`DELETE FROM pricing_revision_stores WHERE tenant_id = $1 AND store_id = $2 AND revision_no = 3`, [T, S_CAIRO]);
    const r = report(await sweep(later(8)));
    expect(r.counts).toMatchObject({ equal: 12, unexplained: 0 });
    expect(r.projection).toMatchObject({ checked: 4, mismatches: 3 });
    expect(new Set(r.projection.samples.map((x) => x.productId))).toEqual(new Set([P.a, P.b, P.none]));
    expect(r.futureBoundary).toBeNull();
    expect(r.cutoverReady).toBe(false);
  });

  maybe("the Store revision is the newest at or below the head it is read at; an inactive Store has none", async () => {
    const at = (head: number) =>
      runWithTenantContext(env!.app, { tenantId: T, isPlatformAdmin: false }, (client) => storeRevisions(client, T, [S_CAIRO, S_LONDON], head));
    expect([...(await at(2))].map(([store, r]) => [store, r?.revision])).toEqual([[S_CAIRO, 2]]);
    expect([...(await at(1))].map(([store, r]) => [store, r?.revision])).toEqual([[S_CAIRO, 1]]);
    expect([...(await at(0))]).toEqual([[S_CAIRO, null]]);
  });

  maybe("the CLI's transactions are one REPEATABLE READ, READ ONLY snapshot under the tenant pin", async () => {
    const pool = new Pool(sweepPoolConfig({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }));
    try {
      await expect(
        runWithTenantContext(pool, { tenantId: T, isPlatformAdmin: false }, (client) => client.query(`UPDATE tenant_products SET name = name WHERE tenant_id = $1`, [T])),
      ).rejects.toMatchObject({ code: "25006" }); // read_only_sql_transaction
      const plain = await runWithTenantContext(pool, { tenantId: T, isPlatformAdmin: false }, async (client) =>
        (await client.query<{ iso: string; ro: string }>(`SELECT current_setting('transaction_isolation') AS iso, current_setting('transaction_read_only') AS ro`)).rows[0],
      );
      expect(plain).toEqual({ iso: "repeatable read", ro: "on" });
    } finally {
      await pool.end();
    }
  });
});
