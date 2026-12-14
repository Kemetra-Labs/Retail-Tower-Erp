/**
 * RT-1485 PR-16a-2a/2b — the initial and the delta legacy price import against real Postgres (Testcontainers, every
 * migration including 0121, 0123 and 0132). It runs as the NOBYPASSRLS `app_test` role through the
 * CLI wiring (`runFromEnv`: the tenant pin and `app.system_privilege = 'pricing_legacy_import'`),
 * with that role's grants on the authority and run tables cut to the production fragment
 * (`pricing-authority.grants.ts`).
 *
 * What this proves (spec 044 §4.1–§4.4, MC-1, MC-2, MC-10): the Book and default Zone from the
 * declared inputs; the first `legacy_import` set published as revision 1 with one event per accepted
 * legacy row (book and store scope, `store_local`, open-ended, the MC-1 starts); exceptions
 * reported and not imported; retired and price-less rows ignored; the fan-out; the watermark row
 * and the audit rows; a re-run with no legacy change writes no revision. PR-16a-2b (spec 044 §4.3,
 * migration 0162): a delta (changed, added, retired, fixed exception) publishes ONE legacy_import
 * revision with superseded rows, carried-forward heads and new events; a later re-run is a no-op;
 * two concurrent runs serialize; a fully ended import set becomes superseded; a hand-built
 * absolute, Zone and future-dated timeline is reconciled (ended, cancelled). Refusals for a multi-currency tenant, a non-legacy authority, a
 * non-empty price_history, a Book mismatch and a missing reference zone; a tenant with no price
 * gets its Book and no revision; a dry run writes nothing; without the system privilege 0123
 * refuses the `legacy_import` set.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { GRANTS as AUTHORITY_GRANTS } from "../../src/auth/grants/pricing-authority.grants";
import { runFromEnv } from "../../src/cli/pricing-legacy-import";
import type { ParsedArgs } from "../../src/cli/pricing-legacy-import/cli";
import { runLegacyImport, type LegacyImportResult } from "../../src/pricing";
import {
  APP_ROLE_NAME,
  APP_ROLE_PASSWORD,
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../_helpers/postgres-container";

const id = (tag: string): string => `0e000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("1485ac");
const T1 = id("1485a1");
const T2 = id("1485a2");
const T3 = id("1485a3");
const T4 = id("1485a4");
const T5 = id("1485a5");
const T6 = id("1485a6");
const T7 = id("1485a7");
const S_T7 = id("1485c7");
const BOOK_T7 = id("1485b7");
const ZONE_T7_DEFAULT = id("1485b8");
const ZONE_T7_NORTH = id("1485b9");
const P_T7 = { abs: id("1485f1"), zone: id("1485f2"), future: id("1485f3") } as const;
const S_CAIRO = id("1485c1");
const S_LONDON_INACTIVE = id("1485c2");
const S_T2 = id("1485c3");
const P = { priced: id("1485d1"), zero: id("1485d2"), subMinor: id("1485d3"), unpriced: id("1485d4"), retired: id("1485d5") } as const;
const P_T2 = id("1485d6");
const P_T5 = id("1485d7");
const AT = new Date("2026-11-23T10:00:00.000Z");

let env: PgTestEnv | null = null;
let dockerSkipped = false;

const admin = (): Pool => env!.admin;

async function cutGrantsToFragment(): Promise<void> {
  const statements = ["tenant_pricing_authority", "pricing_import_runs", "pricing_cutover_runs"].map((t) => `REVOKE ALL ON ${t} FROM ${APP_ROLE_NAME}`);
  for (const [table, privilege] of AUTHORITY_GRANTS.domainRequired) statements.push(`GRANT ${privilege} ON ${table} TO ${APP_ROLE_NAME}`);
  await admin().query(statements.join(";\n"));
}

async function seedTenant(tenant: string, slug: string): Promise<void> {
  await admin().query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, $2, $2, 'EGP')`, [tenant, slug]);
}

async function seedStore(tenant: string, store: string, code: string, timezone: string, active = true): Promise<void> {
  await admin().query(`INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $2, $3, $3, $4, $5)`, [store, tenant, code, timezone, active]);
}

async function seedProduct(tenant: string, product: string, price: string | null, currency = "EGP", retired = false): Promise<void> {
  await admin().query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, retired_at, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $7::text, 'standard', $3::numeric, CASE WHEN $3::numeric IS NULL THEN NULL ELSE $4::char(3) END,
             CASE WHEN $5::boolean THEN now() END, $6::uuid, $6::uuid)`,
    [product, tenant, price, currency, retired, ACTOR, `rt1485 ${product}`],
  );
}

async function seedOverride(tenant: string, store: string, product: string, price: string | null, currency = "EGP"): Promise<void> {
  await admin().query(
    `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, price, currency_code, is_active, created_by, updated_by)
     VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::numeric, CASE WHEN $4::numeric IS NULL THEN NULL ELSE $5::char(3) END,
             CASE WHEN $4::numeric IS NULL THEN false END, $6::uuid, $6::uuid)`,
    [tenant, store, product, price, currency, ACTOR],
  );
}

async function seed(): Promise<void> {
  await admin().query(`INSERT INTO users (id, email) VALUES ($1, 'rt1485-import@test.invalid')`, [ACTOR]);
  // T1: the main tenant. Cairo (UTC+2) is active; London (UTC+0 in November) is inactive but still
  // the westernmost zone, so the Book bound is T in London.
  await seedTenant(T1, "rt1485-t1");
  await seedStore(T1, S_CAIRO, "CAI", "Africa/Cairo");
  await seedStore(T1, S_LONDON_INACTIVE, "LON", "Europe/London", false);
  await seedProduct(T1, P.priced, "10.50");
  await seedProduct(T1, P.zero, "0");
  await seedProduct(T1, P.subMinor, "12.345");
  await seedProduct(T1, P.unpriced, null);
  await seedProduct(T1, P.retired, "7.00", "EGP", true);
  await seedOverride(T1, S_CAIRO, P.priced, "9.75");
  await seedOverride(T1, S_CAIRO, P.unpriced, null);
  await seedOverride(T1, S_LONDON_INACTIVE, P.priced, "8.00");
  // A product retire keeps its overrides live; the import skips them (zero here: no false blocker).
  await seedOverride(T1, S_CAIRO, P.retired, "0");
  // T2: two legacy currencies.
  await seedTenant(T2, "rt1485-t2");
  await seedStore(T2, S_T2, "T2S", "Africa/Cairo");
  await seedProduct(T2, P_T2, "5.00", "EGP");
  await seedOverride(T2, S_T2, P_T2, "4.00", "USD");
  // T3: no Store, no price. T4: on `pricing` authority. T5: a price_history row. T6: dry run.
  await seedTenant(T3, "rt1485-t3");
  await seedTenant(T4, "rt1485-t4");
  await seedTenant(T5, "rt1485-t5");
  await seedProduct(T5, P_T5, "3.00");
  await admin().query(
    `INSERT INTO price_history (id, tenant_id, product_id, store_id, price, currency_code, effective_from, changed_by, correlation_id)
     VALUES (gen_random_uuid(), $1, $2, NULL, 3.00, 'EGP', now(), $3, gen_random_uuid())`,
    [T5, P_T5, ACTOR],
  );
  await seedTenant(T6, "rt1485-t6");
  await seedProduct(T6, id("1485d8"), "2.00");
  const c = await admin().connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(`UPDATE tenant_pricing_authority SET authority = 'pricing' WHERE tenant_id = $1`, [T4]);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

function args(tenant: string, over: Partial<ParsedArgs["inputs"]> = {}, dryRun = false): ParsedArgs {
  return { tenantId: tenant, actorUserId: ACTOR, inputs: { currencyCode: "EGP", taxPriceBasis: "inclusive", referenceZone: null, ...over }, dryRun, json: false };
}

async function runImport(a: ParsedArgs, at: Date = AT): Promise<LegacyImportResult> {
  const run = runFromEnv({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }, () => at);
  return await run(a);
}

const HOUR = 3_600_000;
const later = (hours: number): Date => new Date(AT.getTime() + hours * HOUR);

/** The tenant's events, compact and ordered, for timeline assertions. */
async function timeline(tenant: string) {
  const r = await admin().query(
    `SELECT scope, store_id::text AS store, product_id::text AS product, price::text, time_basis AS basis, state, source,
            published_in_revision::int AS rev, ended_in_revision::int AS ended, carried_forward AS cf,
            supersedes_event_id IS NOT NULL AS supersedes,
            COALESCE(effective_from_local::text, effective_from::text) AS "from", COALESCE(effective_to_local::text, effective_to::text) AS "to"
       FROM price_events WHERE tenant_id = $1
      ORDER BY product_id, scope, store_id NULLS FIRST, published_in_revision, effective_from_local NULLS FIRST, effective_from NULLS FIRST`,
    [tenant],
  );
  return r.rows;
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const r = await admin().query<Record<string, string>>(sql, params);
  return Number(Object.values(r.rows[0]!)[0]);
}

const pricingRows = async (tenant: string) => ({
  books: await count(`SELECT count(*) FROM price_books WHERE tenant_id = $1`, [tenant]),
  revisions: await count(`SELECT count(*) FROM pricing_revisions WHERE tenant_id = $1`, [tenant]),
  events: await count(`SELECT count(*) FROM price_events WHERE tenant_id = $1`, [tenant]),
  runs: await count(`SELECT count(*) FROM pricing_import_runs WHERE tenant_id = $1`, [tenant]),
});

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
  await cutGrantsToFragment();
  await seed();
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dockerSkipped ? undefined : fn()), 120_000);

describe("legacy price import (RT-1485 PR-16a-2a, PR-16a-2b)", () => {
  maybe("without the system privilege, 0123 refuses the legacy_import set", async () => {
    await expect(
      runWithTenantContext(env!.app, { tenantId: T1, isPlatformAdmin: false }, (client) =>
        runLegacyImport(client, { tenantId: T1, inputs: args(T1).inputs, actorUserId: ACTOR, correlationId: id("1485e0"), at: AT, dryRun: false }),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await pricingRows(T1)).toEqual({ books: 0, revisions: 0, events: 0, runs: 0 });
  });

  maybe("imports the tenant's legacy prices as revision 1", async () => {
    const r = await runImport(args(T1));
    expect(r).toMatchObject({
      outcome: "imported",
      revisionNo: 1,
      bookCreated: true,
      counts: { bookEvents: 1, storeEvents: 2, zeroPrice: 1, notRepresentable: 1 },
    });
    if (r.outcome === "refused") return;
    expect([...r.exceptions].sort((a, b) => a.productId.localeCompare(b.productId))).toEqual([
      { cls: "zero_price", scope: "book", storeId: null, productId: P.zero },
      { cls: "not_representable", scope: "book", storeId: null, productId: P.subMinor },
    ]);

    const book = await admin().query(
      `SELECT b.id::text, b.currency_code, b.tax_price_basis, b.code, (SELECT count(*) FROM price_zones z WHERE z.price_book_id = b.id AND z.is_default)::int AS defaults
         FROM price_books b WHERE b.tenant_id = $1`,
      [T1],
    );
    expect(book.rows).toEqual([{ id: r.priceBookId, currency_code: "EGP", tax_price_basis: "inclusive", code: "RETAIL", defaults: 1 }]);

    const set = await admin().query(`SELECT kind, state, revision_no::int FROM change_sets WHERE tenant_id = $1`, [T1]);
    expect(set.rows).toEqual([{ kind: "legacy_import", state: "published", revision_no: 1 }]);
    const rev = await admin().query(`SELECT revision_no::int, kind FROM pricing_revisions WHERE tenant_id = $1`, [T1]);
    expect(rev.rows).toEqual([{ revision_no: 1, kind: "legacy_import" }]);

    const events = await admin().query(
      `SELECT scope, store_id::text AS store, product_id::text AS product, price::text, currency_code, time_basis, source, state,
              effective_from_local::text AS from_local, effective_to_local, effective_from, effective_to
         FROM price_events WHERE tenant_id = $1 ORDER BY scope, store_id NULLS FIRST`,
      [T1],
    );
    const common = { product: P.priced, currency_code: "EGP", time_basis: "store_local", source: "legacy_import", state: "active", effective_to_local: null, effective_from: null, effective_to: null };
    expect(events.rows).toEqual(
      [
        { ...common, scope: "book", store: null, price: "10.5000", from_local: "2026-11-23 10:00:00" },
        { ...common, scope: "store", store: S_CAIRO, price: "9.7500", from_local: "2026-11-23 12:00:00" },
        { ...common, scope: "store", store: S_LONDON_INACTIVE, price: "8.0000", from_local: "2026-11-23 10:00:00" },
      ].sort((a, b) => (a.scope + (a.store ?? "")).localeCompare(b.scope + (b.store ?? ""))),
    );

    const fanOut = await admin().query(`SELECT store_id::text AS s FROM pricing_revision_stores WHERE tenant_id = $1 ORDER BY 1`, [T1]);
    expect(fanOut.rows.map((x) => x.s)).toEqual([S_CAIRO, S_LONDON_INACTIVE].sort());

    const run = await admin().query(`SELECT revision_no::int, import_instant, counts FROM pricing_import_runs WHERE tenant_id = $1`, [T1]);
    expect(run.rows).toEqual([
      {
        revision_no: 1,
        import_instant: AT,
        counts: {
          bookEvents: 1,
          storeEvents: 2,
          zeroPrice: 1,
          notRepresentable: 1,
          keys_unchanged: 0,
          keys_new: 3,
          keys_changed: 0,
          keys_gone: 0,
          keys_not_representable: 0,
          keys_mixed_basis: 0,
          superseded: 0,
          cancelled: 0,
          carriedForward: 0,
          written: 3,
          outcome: "imported",
          bookZone: "Europe/London",
          referenceZone: "",
        },
      },
    ]);
    expect(r.bookZone).toBe("Europe/London");
    expect(r.changeLogSequence).toBeGreaterThan(0);

    const audits = await admin().query(`SELECT action, actor_user_id::text AS actor FROM audit_events WHERE tenant_id = $1 ORDER BY action`, [T1]);
    expect(audits.rows).toEqual([
      { action: "pricing.change_set.published", actor: ACTOR },
      { action: "pricing.price_book.created", actor: ACTOR },
    ]);
  });

  maybe("a re-run with no legacy change writes no revision, only its run row", async () => {
    const r = await runImport(args(T1));
    expect(r).toMatchObject({ outcome: "no_change", revisionNo: null, bookCreated: false });
    expect(await pricingRows(T1)).toEqual({ books: 1, revisions: 1, events: 3, runs: 2 });
  });

  maybe("a delta: a changed, an added, a retired override and a fixed exception publish ONE legacy_import revision 2", async () => {
    // Legacy changes after the first import (spec 044 §5.4 rehearsal shape): the Book price changes,
    // an override is added (a price on the price-less Cairo row), one is retired (London) and a
    // §4.4 exception is fixed on the legacy side (12.345 -> 12.35).
    await admin().query(`UPDATE tenant_products SET default_price = 11.00 WHERE id = $1`, [P.priced]);
    await admin().query(`UPDATE tenant_products SET default_price = 12.35 WHERE id = $1`, [P.subMinor]);
    await admin().query(`UPDATE store_product_overrides SET price = 4.25, currency_code = 'EGP' WHERE store_id = $1 AND product_id = $2`, [S_CAIRO, P.unpriced]);
    await admin().query(`UPDATE store_product_overrides SET retired_at = now() WHERE store_id = $1 AND product_id = $2`, [S_LONDON_INACTIVE, P.priced]);
    const r = await runImport(args(T1), later(1));
    expect(r).toMatchObject({
      outcome: "imported",
      revisionNo: 2,
      bookCreated: false,
      counts: {
        bookEvents: 2,
        storeEvents: 2,
        zeroPrice: 1,
        notRepresentable: 0,
        keys: { unchanged: 1, new: 2, changed: 1, gone: 1, not_representable: 0, mixed_basis: 0 },
        superseded: 2,
        cancelled: 0,
        carriedForward: 2,
        written: 3,
      },
    });

    const sets = await admin().query(`SELECT kind, state, revision_no::int FROM change_sets WHERE tenant_id = $1 ORDER BY revision_no`, [T1]);
    expect(sets.rows).toEqual([
      { kind: "legacy_import", state: "published", revision_no: 1 },
      { kind: "legacy_import", state: "published", revision_no: 2 },
    ]);
    const revs = await admin().query(`SELECT revision_no::int, kind, earliest_effective_at FROM pricing_revisions WHERE tenant_id = $1 ORDER BY 1`, [T1]);
    // The earliest change is the London bound (11:00 local) read at UTC+14: 2026-11-22T21:00Z (Cairo's 13:00 gives 23:00Z).
    expect(revs.rows.map((x) => [x.revision_no, x.kind])).toEqual([
      [1, "legacy_import"],
      [2, "legacy_import"],
    ]);
    expect(revs.rows[1].earliest_effective_at).toEqual(new Date("2026-11-22T21:00:00.000Z"));

    const common = { basis: "store_local", source: "legacy_import" };
    expect(await timeline(T1)).toEqual(
      expect.arrayContaining([
        // Book P.priced: rev-1 row superseded in 2, its head [10:00, 11:00) London, the new 11.00 from 11:00.
        { ...common, scope: "book", store: null, product: P.priced, price: "10.5000", state: "superseded", rev: 1, ended: 2, cf: false, supersedes: false, from: "2026-11-23 10:00:00", to: null },
        { ...common, scope: "book", store: null, product: P.priced, price: "10.5000", state: "active", rev: 2, ended: null, cf: true, supersedes: true, from: "2026-11-23 10:00:00", to: "2026-11-23 11:00:00" },
        { ...common, scope: "book", store: null, product: P.priced, price: "11.0000", state: "active", rev: 2, ended: null, cf: false, supersedes: true, from: "2026-11-23 11:00:00", to: null },
        // Cairo override of P.priced: unchanged, still revision 1.
        { ...common, scope: "store", store: S_CAIRO, product: P.priced, price: "9.7500", state: "active", rev: 1, ended: null, cf: false, supersedes: false, from: "2026-11-23 12:00:00", to: null },
        // London override retired: ended at 11:00 London with its head.
        { ...common, scope: "store", store: S_LONDON_INACTIVE, product: P.priced, price: "8.0000", state: "superseded", rev: 1, ended: 2, cf: false, supersedes: false, from: "2026-11-23 10:00:00", to: null },
        { ...common, scope: "store", store: S_LONDON_INACTIVE, product: P.priced, price: "8.0000", state: "active", rev: 2, ended: null, cf: true, supersedes: true, from: "2026-11-23 10:00:00", to: "2026-11-23 11:00:00" },
        // New: the Cairo override from 13:00 Cairo, the fixed exception from 11:00 London.
        { ...common, scope: "store", store: S_CAIRO, product: P.unpriced, price: "4.2500", state: "active", rev: 2, ended: null, cf: false, supersedes: false, from: "2026-11-23 13:00:00", to: null },
        { ...common, scope: "book", store: null, product: P.subMinor, price: "12.3500", state: "active", rev: 2, ended: null, cf: false, supersedes: false, from: "2026-11-23 11:00:00", to: null },
      ]),
    );
    expect(await pricingRows(T1)).toEqual({ books: 1, revisions: 2, events: 8, runs: 3 });

    const fanOut = await admin().query(`SELECT store_id::text AS s FROM pricing_revision_stores WHERE tenant_id = $1 AND revision_no = 2 ORDER BY 1`, [T1]);
    expect(fanOut.rows.map((x) => x.s)).toEqual([S_CAIRO, S_LONDON_INACTIVE].sort());

    const run = await admin().query(`SELECT counts FROM pricing_import_runs WHERE tenant_id = $1 AND revision_no = 2`, [T1]);
    expect(run.rows[0].counts).toMatchObject({ outcome: "imported", keys_changed: 1, keys_new: 2, keys_gone: 1, keys_unchanged: 1, superseded: 2, carriedForward: 2 });
  });

  maybe("a later re-run with the same legacy state is a no-op again", async () => {
    expect(await runImport(args(T1), later(2))).toMatchObject({ outcome: "no_change", revisionNo: null, counts: { keys: { unchanged: 4 } } });
    expect(await pricingRows(T1)).toEqual({ books: 1, revisions: 2, events: 8, runs: 4 });
  });

  maybe("two concurrent runs of one tenant serialize on the publish lock: one revision, the other a no-op", async () => {
    await admin().query(`UPDATE tenant_products SET default_price = 11.50 WHERE id = $1`, [P.priced]);
    const at = later(3);
    const [a, b] = await Promise.all([runImport(args(T1), at), runImport(args(T1), at)]);
    expect([a.outcome, b.outcome].sort()).toEqual(["imported", "no_change"]);
    expect(await pricingRows(T1)).toEqual({ books: 1, revisions: 3, events: 10, runs: 6 });
  });

  maybe("when every row of a published import is ended, that set becomes superseded (with its audit row)", async () => {
    // Retiring P.priced ends the last revision-1 row (the Cairo override): set 1 is then fully superseded.
    await admin().query(`UPDATE tenant_products SET retired_at = now() WHERE id = $1`, [P.priced]);
    const r = await runImport(args(T1), later(4));
    expect(r).toMatchObject({ outcome: "imported", revisionNo: 4, counts: { keys: { gone: 2 } } });
    const sets = await admin().query(`SELECT state, revision_no::int FROM change_sets WHERE tenant_id = $1 ORDER BY revision_no`, [T1]);
    expect(sets.rows).toEqual([
      { state: "superseded", revision_no: 1 },
      { state: "published", revision_no: 2 },
      { state: "published", revision_no: 3 },
      { state: "published", revision_no: 4 },
    ]);
    const audits = await admin().query(`SELECT action, count(*)::int AS n FROM audit_events WHERE tenant_id = $1 GROUP BY action ORDER BY action`, [T1]);
    expect(audits.rows).toEqual([
      { action: "pricing.change_set.published", n: 4 },
      { action: "pricing.change_set.superseded", n: 1 },
      { action: "pricing.price_book.created", n: 1 },
    ]);
    // Nothing of P.priced is active from the import bound on.
    const active = await admin().query(
      `SELECT count(*)::int AS n FROM price_events WHERE tenant_id = $1 AND product_id = $2 AND state = 'active' AND effective_to_local IS NULL`,
      [T1, P.priced],
    );
    expect(active.rows[0].n).toBe(0);
  });

  maybe("reconciles rows legacy cannot express: an absolute key keeps its basis, a Zone row ends, a future row is cancelled", async () => {
    // A hand-built legacy_import revision 1 (as an earlier import or an R1 rollback could leave it):
    // an absolute Book row, a Zone row and a future-dated Book row. Legacy: all three at Book scope.
    await seedTenant(T7, "rt1485-t7");
    await seedStore(T7, S_T7, "T7S", "Africa/Cairo");
    await seedProduct(T7, P_T7.abs, "6.00");
    await seedProduct(T7, P_T7.zone, "3.00");
    await seedProduct(T7, P_T7.future, "4.00");
    const c = await admin().connect();
    const cs = id("1485f9");
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_tenant', $1, true), set_config('app.system_privilege', 'pricing_legacy_import', true)`, [T7]);
      await c.query(
        `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default, created_by_user_id, correlation_id)
         VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', 'retail', true, $3, $3)`,
        [BOOK_T7, T7, ACTOR],
      );
      for (const [zone, code, isDefault] of [[ZONE_T7_DEFAULT, "DEFAULT", true], [ZONE_T7_NORTH, "NORTH", false]] as const) {
        await c.query(
          `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id) VALUES ($1, $2, $3, $4, $4, $5, $6, $6)`,
          [zone, T7, BOOK_T7, code, isDefault, ACTOR],
        );
      }
      await c.query(
        `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id) VALUES ($1, $2, 'pricing', 'legacy_import', 'seed', 'draft', $3, $3)`,
        [cs, T7, ACTOR],
      );
      await c.query(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id) VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $3)`,
        [T7, cs, ACTOR],
      );
      await c.query(`UPDATE change_sets SET state = 'published', revision_no = 1, published_by_user_id = $2, published_at = now() WHERE id = $1`, [cs, ACTOR]);
      const insert = `INSERT INTO price_events (id, tenant_id, price_book_id, scope, price_zone_id, product_id, price, currency_code, time_basis,
                                                effective_from, effective_from_local, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
                      VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'EGP', $7, $8, $9, 1, $10, 'legacy_import', $11, $11)`;
      await c.query(insert, [T7, BOOK_T7, "book", null, P_T7.abs, "5.00", "absolute", "2026-11-01T00:00:00Z", null, cs, ACTOR]);
      await c.query(insert, [T7, BOOK_T7, "zone", ZONE_T7_NORTH, P_T7.zone, "3.00", "store_local", null, "2026-11-01 00:00:00", cs, ACTOR]);
      await c.query(insert, [T7, BOOK_T7, "book", null, P_T7.future, "4.00", "store_local", null, "2026-12-20 00:00:00", cs, ACTOR]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }

    const r = await runImport(args(T7), later(5));
    expect(r).toMatchObject({
      outcome: "imported",
      revisionNo: 2,
      counts: { keys: { unchanged: 0, new: 1, changed: 2, gone: 0, not_representable: 1, mixed_basis: 0 }, superseded: 2, cancelled: 1, carriedForward: 2, written: 3 },
    });
    const cairoT = "2026-11-23 17:00:00"; // later(5) = 15:00Z, Cairo UTC+2
    const rows = await timeline(T7);
    const common = { source: "legacy_import", store: null };
    expect(rows).toEqual(
      expect.arrayContaining([
        // Absolute key: head [Nov 1, T) and the 6.00 replacement from the instant T, both absolute.
        { ...common, scope: "book", product: P_T7.abs, price: "5.0000", basis: "absolute", state: "superseded", rev: 1, ended: 2, cf: false, supersedes: false, from: "2026-11-01 00:00:00+00", to: null },
        { ...common, scope: "book", product: P_T7.abs, price: "5.0000", basis: "absolute", state: "active", rev: 2, ended: null, cf: true, supersedes: true, from: "2026-11-01 00:00:00+00", to: "2026-11-23 15:00:00+00" },
        { ...common, scope: "book", product: P_T7.abs, price: "6.0000", basis: "absolute", state: "active", rev: 2, ended: null, cf: false, supersedes: true, from: "2026-11-23 15:00:00+00", to: null },
        // Zone row: ended at T with a head; legacy's Book value starts at T.
        { ...common, scope: "zone", product: P_T7.zone, price: "3.0000", basis: "store_local", state: "superseded", rev: 1, ended: 2, cf: false, supersedes: false, from: "2026-11-01 00:00:00", to: null },
        { ...common, scope: "zone", product: P_T7.zone, price: "3.0000", basis: "store_local", state: "active", rev: 2, ended: null, cf: true, supersedes: true, from: "2026-11-01 00:00:00", to: cairoT },
        { ...common, scope: "book", product: P_T7.zone, price: "3.0000", basis: "store_local", state: "active", rev: 2, ended: null, cf: false, supersedes: false, from: cairoT, to: null },
        // Future row cancelled; the same value now starts at T.
        { ...common, scope: "book", product: P_T7.future, price: "4.0000", basis: "store_local", state: "cancelled", rev: 1, ended: 2, cf: false, supersedes: false, from: "2026-12-20 00:00:00", to: null },
        { ...common, scope: "book", product: P_T7.future, price: "4.0000", basis: "store_local", state: "active", rev: 2, ended: null, cf: false, supersedes: false, from: cairoT, to: null },
      ]),
    );
    // A re-run is a no-op.
    expect(await runImport(args(T7), later(6))).toMatchObject({ outcome: "no_change" });
  });

  maybe("refuses a tenant with two legacy currencies and writes nothing", async () => {
    const r = await runImport(args(T2));
    expect(r).toEqual({ outcome: "refused", reason: "multi_currency_tenant", detail: { currencies: ["EGP", "USD"] } });
    expect(await pricingRows(T2)).toEqual({ books: 0, revisions: 0, events: 0, runs: 0 });
  });

  maybe("a tenant with no Store needs a reference zone; with no price it gets its Book and no revision", async () => {
    expect(await runImport(args(T3))).toMatchObject({ outcome: "refused", reason: "reference_zone_required" });
    const r = await runImport(args(T3, { referenceZone: "Africa/Cairo" }));
    expect(r).toMatchObject({ outcome: "no_change", revisionNo: null, bookCreated: true });
    expect(await pricingRows(T3)).toEqual({ books: 1, revisions: 0, events: 0, runs: 1 });
    // The Book's declared basis is fixed: a different one is refused.
    expect(await runImport(args(T3, { referenceZone: "Africa/Cairo", taxPriceBasis: "exclusive" }))).toEqual({
      outcome: "refused",
      reason: "price_book_mismatch",
      detail: { currencyCode: "EGP", taxPriceBasis: "inclusive" },
    });
  });

  maybe("refuses a tenant whose authority is not legacy", async () => {
    expect(await runImport(args(T4, { referenceZone: "Africa/Cairo" }))).toEqual({ outcome: "refused", reason: "authority_not_legacy", detail: { authority: "pricing" } });
  });

  maybe("refuses a tenant with price_history rows (MC-3 is not in this slice)", async () => {
    expect(await runImport(args(T5, { referenceZone: "Africa/Cairo" }))).toEqual({ outcome: "refused", reason: "price_history_present", detail: { rows: 1 } });
    expect(await pricingRows(T5)).toEqual({ books: 0, revisions: 0, events: 0, runs: 0 });
  });

  maybe("a dry run plans and writes nothing", async () => {
    const r = await runImport(args(T6, { referenceZone: "Africa/Cairo" }, true));
    expect(r).toMatchObject({ outcome: "dry_run", revisionNo: null, runId: null, counts: { bookEvents: 1, storeEvents: 0 } });
    expect(await pricingRows(T6)).toEqual({ books: 0, revisions: 0, events: 0, runs: 0 });
  });
});
