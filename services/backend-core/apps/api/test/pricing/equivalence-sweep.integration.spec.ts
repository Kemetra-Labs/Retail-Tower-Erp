/**
 * RT-1485 PR-11 core / PR-V1 — the read-only legacy-vs-Pricing equivalence sweep (spec 044 §5.1–§5.3)
 * against real Postgres (Testcontainers, every migration), as the NOBYPASSRLS `app_test` role.
 *
 * What this proves: a tenant with no import run is refused; after the import every pair of the sweep
 * set (every Store, active or not, plus the Book layer) is compared; a §4.4 exception is a
 * `blocked_exception`; a legacy change above the import watermark is `import_lag`, cleared by the
 * next delta import; legacy drift that bypassed the change log is `unexplained`; the report carries
 * ids and statuses only; the CLI wiring reads under the tenant pin in a READ ONLY transaction and
 * another tenant's pin sees nothing.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { runSweepCli, sweepFromEnv } from "../../src/cli/pricing-equivalence-sweep";
import { runFromEnv } from "../../src/cli/pricing-legacy-import";
import type { ParsedArgs } from "../../src/cli/pricing-legacy-import/cli";
import { runEquivalenceSweep, type SweepResult } from "../../src/pricing";
import { APP_ROLE_NAME, APP_ROLE_PASSWORD, applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const id = (tag: string): string => `0e000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("15e0ac");
const T = id("15e0a1");
const OTHER = id("15e0a2");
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

async function runImport(at: Date): Promise<void> {
  const r = await runFromEnv({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }, () => at)(importArgs);
  expect(r).toMatchObject({ outcome: expect.stringMatching(/^(imported|no_change)$/) });
}

async function sweep(at: Date, tenantPin = T): Promise<SweepResult> {
  return runWithTenantContext(env!.app, { tenantId: tenantPin, isPlatformAdmin: false }, (client) => runEquivalenceSweep(client, T, at));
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
    await admin().query(`UPDATE tenant_products SET default_price = 6.00 WHERE id = $1`, [P.b]);
    const r = report(await sweep(later(2)));
    expect(r.counts).toMatchObject({ import_lag: 3, blocked_exception: 3, unexplained: 0 });
    expect(r.samples.filter((s) => s.cls === "import_lag").map((s) => s.store).sort()).toEqual(["book", S_CAIRO, S_LONDON].sort());

    // Fix the exception on the legacy side too, then import the delta: everything agrees.
    await admin().query(`UPDATE tenant_products SET default_price = 1.00 WHERE id = $1`, [P.zero]);
    await runImport(later(3));
    const after = report(await sweep(later(4)));
    expect(after.headRevision).toBe(2);
    expect(after.counts).toEqual({ equal: 12, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 });
    expect(after.cutoverReady).toBe(true);
    expect(after.samples).toEqual([]);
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
});
