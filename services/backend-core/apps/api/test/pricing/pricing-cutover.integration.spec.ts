/**
 * RTV-21 — the pricing cutover and its rollback (spec 044 §6.3, §8.2) against real Postgres. The CLI
 * wiring runs as `rt_operator`: NOSUPERUSER, NOBYPASSRLS, a member of `pricing_projection_writer` with
 * table grants, which is what the migration owner is under FORCE row security. The runtime role is
 * `app_test`.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PRICING_RUNTIME_APPLICATION_NAME } from "@data-pulse-2/db";
import { Client, type Pool } from "pg";

import { GRANTS as AUTHORITY_GRANTS } from "../../src/auth/grants/pricing-authority.grants";
import { ioFromEnv } from "../../src/cli/pricing-cutover";
import { runCutoverCli } from "../../src/cli/pricing-cutover/cli";
import { runFromEnv as importFromEnv } from "../../src/cli/pricing-legacy-import";
import {
  APP_ROLE_NAME,
  APP_ROLE_PASSWORD,
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../_helpers/postgres-container";

const id = (tag: string): string => `0f000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("21ac");
const T = id("21a1");
const OTHER = id("21a2");
const S1 = id("21c1");
const S2 = id("21c2");
const DEVICE = id("21d1");
const P = { a: id("21f1"), b: id("21f2"), c: id("21f3") } as const;
const OPERATOR = "rt_operator";
const OPERATOR_PASSWORD = "rt_operator_pw";

let env: PgTestEnv | null = null;
let dockerSkipped = false;
let evidenceFile = "";

const admin = (): Pool => env!.admin;
const operatorUrl = (): string => env!.uriFor(OPERATOR, OPERATOR_PASSWORD);

async function createOperator(): Promise<void> {
  await admin().query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${OPERATOR}') THEN
        CREATE ROLE ${OPERATOR} LOGIN PASSWORD '${OPERATOR_PASSWORD}' NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$;
    GRANT pricing_projection_writer TO ${OPERATOR};
    GRANT USAGE ON SCHEMA public TO ${OPERATOR};
    GRANT ALL ON ALL TABLES IN SCHEMA public TO ${OPERATOR};
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${OPERATOR};
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${OPERATOR};
  `);
}

async function seedTenant(tenant: string, slug: string): Promise<void> {
  await admin().query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, $2, $2, 'EGP')`, [tenant, slug]);
}

async function seedProduct(tenant: string, product: string, price: string | null): Promise<void> {
  await admin().query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $1::text, 'standard', $3::numeric, CASE WHEN $3::numeric IS NULL THEN NULL ELSE 'EGP'::char(3) END, $4, $4)`,
    [product, tenant, price, ACTOR],
  );
}

async function seedOverride(store: string, product: string, price: string): Promise<void> {
  await admin().query(
    `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, price, currency_code, created_by, updated_by)
     VALUES (gen_random_uuid(), $1, $2, $3, $4::numeric, 'EGP', $5, $5)`,
    [T, store, product, price, ACTOR],
  );
}

async function seed(): Promise<void> {
  await admin().query(`INSERT INTO users (id, email) VALUES ($1, 'rtv21@test.invalid')`, [ACTOR]);
  await seedTenant(T, "rtv21-t");
  await seedTenant(OTHER, "rtv21-other");
  await admin().query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES
       ($1, $3, 'S1', 'S1', 'Africa/Cairo', true), ($2, $3, 'S2', 'S2', 'Africa/Cairo', false)`,
    [S1, S2, T],
  );
  await seedProduct(T, P.a, "10.00");
  await seedProduct(T, P.b, "20.00");
  await seedProduct(T, P.c, null);
  await seedProduct(OTHER, id("21f9"), "1.00");
  await seedOverride(S1, P.a, "9.00");
  await seedOverride(S1, P.c, "5.00");
  await admin().query(`INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1, $2, $3, '\\x01'::bytea)`, [DEVICE, T, S1]);
}

async function deviceRead(agoHours: number): Promise<void> {
  await admin().query(
    `INSERT INTO pricing_device_revision_state (tenant_id, store_id, device_id, last_check_at)
     VALUES ($1, $2, $3, now() - make_interval(hours => $4))
     ON CONFLICT (tenant_id, device_id) DO UPDATE SET last_check_at = EXCLUDED.last_check_at`,
    [T, S1, DEVICE, agoHours],
  );
}

const EVIDENCE_NAMES = ["census", "exceptionCensusZero", "importAndDelta", "releaseWithC1", "b6InForce"];

function writeEvidence(at: Date): string {
  const items = Object.fromEntries(EVIDENCE_NAMES.map((n) => [n, { ref: `test:${n}`, at: at.toISOString() }]));
  const file = join(mkdtempSync(join(tmpdir(), "rtv21-")), "evidence.json");
  writeFileSync(file, JSON.stringify({ level: "rehearsal", items }));
  return file;
}

async function cli(argv: string[]): Promise<{ code: number; result: Record<string, any> }> {
  const lines: string[] = [];
  const code = await runCutoverCli(argv, ioFromEnv({ DATABASE_URL: operatorUrl(), PRICING_REHEARSAL_TENANT_ID: T }, (l) => lines.push(l)));
  return { code, result: JSON.parse(lines[0]!) as Record<string, any> };
}

const cutover = (extra: string[] = ["--allow-idle-roles"]) =>
  cli(["cutover", "--tenant", T, "--actor", ACTOR, "--evidence", evidenceFile, "--runtime-roles", APP_ROLE_NAME, ...extra]);
const rollback = (extra: string[] = []) => cli(["rollback", "--tenant", T, "--actor", ACTOR, ...extra]);

const one = async <R>(sql: string, params: unknown[] = []): Promise<R> => (await admin().query(sql, params)).rows[0] as R;

const authority = async (tenant = T) =>
  one<{ authority: string; flip: string | null }>(
    `SELECT authority, authority_flip_sequence::text AS flip FROM tenant_pricing_authority WHERE tenant_id = $1`,
    [tenant],
  );
const runs = async () =>
  (await admin().query(`SELECT kind, outcome, report->>'reason' AS reason FROM pricing_cutover_runs WHERE tenant_id = $1 ORDER BY started_at`, [T])).rows;
const revisions = async () => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM pricing_revisions WHERE tenant_id = $1`, [T])).n);

async function legacyPrices() {
  const book = await admin().query(`SELECT id::text, default_price::text AS price FROM tenant_products WHERE tenant_id = $1 ORDER BY id`, [T]);
  const store = await admin().query(
    `SELECT store_id::text AS store, product_id::text AS product, price::text FROM store_product_overrides
      WHERE tenant_id = $1 AND retired_at IS NULL AND price IS NOT NULL ORDER BY product_id, store_id`,
    [T],
  );
  return { book: Object.fromEntries(book.rows.map((r) => [r.id, r.price])), store: store.rows };
}

/** A price authored under `pricing`, written past the triggers: the next revision, fanned out to both Stores. */
async function author(events: { scope: "book" | "store"; store: string | null; product: string; price: string; from: string; to?: string }[]): Promise<void> {
  const c = await admin().connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    const head = Number((await c.query(`SELECT max(revision_no) AS n FROM pricing_revisions WHERE tenant_id = $1`, [T])).rows[0].n);
    const rev = head + 1;
    const cs = (await c.query(`SELECT gen_random_uuid() AS id`)).rows[0].id as string;
    const book = (await c.query(`SELECT id FROM price_books WHERE tenant_id = $1`, [T])).rows[0].id as string;
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, published_by_user_id, published_at, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'authored', 'published', $3, $4, now(), $4, $4)`,
      [cs, T, rev, ACTOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id)
       VALUES (gen_random_uuid(), $1, $2, $3, 'legacy_import', $4, now(), $4)`,
      [T, rev, cs, ACTOR],
    );
    for (const e of events) {
      // A price from 2099 closes the running one at its start (a scheduled change, not a time limit).
      const future = e.from.startsWith("2099");
      await c.query(
        future
          ? `UPDATE price_events SET effective_to_local = $5::timestamp
              WHERE tenant_id = $1 AND product_id = $2 AND scope = $3 AND store_id IS NOT DISTINCT FROM $4::uuid AND state = 'active' AND effective_to_local IS NULL`
          : `UPDATE price_events SET state = 'superseded', ended_in_revision = $5::bigint
              WHERE tenant_id = $1 AND product_id = $2 AND scope = $3 AND store_id IS NOT DISTINCT FROM $4::uuid AND state = 'active'`,
        [T, e.product, e.scope, e.store, future ? e.from : rev],
      );
      await c.query(
        `INSERT INTO price_events (id, tenant_id, price_book_id, scope, store_id, product_id, sell_unit, price_kind, price, currency_code,
                                   time_basis, effective_from_local, effective_to_local, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'each', 'regular', $6, 'EGP', 'store_local', $7, $11, $8, $9, 'legacy_import', $10, $10)`,
        [T, book, e.scope, e.store, e.product, e.price, e.from, rev, cs, ACTOR, e.to ?? null],
      );
    }
    await c.query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id)
       SELECT $1, s, $2, $3, $3 FROM unnest($4::uuid[]) AS s`,
      [T, rev, ACTOR, [S1, S2]],
    );
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv({ isolated: true });
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      return;
    }
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
  const statements = ["tenant_pricing_authority", "pricing_import_runs", "pricing_cutover_runs"].map((t) => `REVOKE ALL ON ${t} FROM ${APP_ROLE_NAME}`);
  for (const [table, privilege] of AUTHORITY_GRANTS.domainRequired) statements.push(`GRANT ${privilege} ON ${table} TO ${APP_ROLE_NAME}`);
  await admin().query(statements.join(";\n"));
  await createOperator();
  await seed();
  evidenceFile = writeEvidence(new Date());
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dockerSkipped ? undefined : fn()), 120_000);

describe("pricing cutover and rollback", () => {
  maybe("refuses a tenant that was never imported, and records the refusal", async () => {
    const r = await cutover();
    expect([r.code, r.result["reason"]]).toEqual([3, "not_imported"]);
    expect(await runs()).toEqual([{ kind: "cutover", outcome: "aborted", reason: "not_imported" }]);
    await importFromEnv({ DATABASE_URL: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) })({
      tenantId: T,
      actorUserId: ACTOR,
      inputs: { currencyCode: "EGP", taxPriceBasis: "inclusive", referenceZone: null },
      dryRun: false,
      json: false,
    });
  });

  maybe("refuses a till that has not read the pricing manifest in 24 hours", async () => {
    await deviceRead(30);
    expect((await cutover()).result["reason"]).toBe("devices_not_ready");
    await deviceRead(0);
  });

  maybe("refuses while a runtime connection is not from a Pricing-capable release", async () => {
    expect((await cutover([])).result["reason"]).toBe("runtime_role_not_connected");
    const old = new Client({ connectionString: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) });
    await old.connect();
    try {
      expect((await cutover()).result["reason"]).toBe("runtime_not_pricing_capable");
    } finally {
      await old.end();
    }
    expect((await cutover(["--dry-run", "--allow-idle-roles"])).result["outcome"]).toBe("dry_run");
    const current = new Client({ connectionString: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD), application_name: PRICING_RUNTIME_APPLICATION_NAME });
    await current.connect();
    try {
      expect((await cutover(["--dry-run", "--allow-idle-roles"])).result["outcome"]).toBe("dry_run");
    } finally {
      await current.end();
    }
  });

  maybe("a dry run writes nothing", async () => {
    const before = { runs: (await runs()).length, revisions: await revisions(), authority: await authority() };
    const r = await cutover(["--dry-run", "--allow-idle-roles"]);
    expect([r.code, r.result["outcome"]]).toEqual([0, "dry_run"]);
    expect({ runs: (await runs()).length, revisions: await revisions(), authority: await authority() }).toEqual(before);
  });

  maybe("an import exception aborts both switch shapes and leaves the tenant on legacy", async () => {
    await admin().query(`UPDATE tenant_products SET default_price = 0 WHERE id = $1`, [P.b]);
    const single = await cutover();
    expect(single.result["reason"]).toBe("import_exceptions");
    expect(await authority()).toEqual({ authority: "legacy", flip: null });
    const two = await cutover(["--two-phase", "--allow-idle-roles"]);
    expect(two.result["reason"]).toBe("import_exceptions");
    const after = await authority();
    expect(after.authority).toBe("legacy");
    expect(after.flip).not.toBeNull();
    await admin().query(`UPDATE tenant_products SET default_price = 20 WHERE id = $1`, [P.b]);
  });

  maybe("cuts over: final delta, one revision for every Store, pricing authority, frozen legacy prices", async () => {
    await admin().query(`UPDATE tenant_products SET default_price = 21 WHERE id = $1`, [P.b]);
    const flipBefore = (await authority()).flip;
    const r = await cutover();
    expect([r.code, r.result["reason"], r.result["outcome"]]).toEqual([0, null, "succeeded"]);
    const after = await authority();
    expect(after.authority).toBe("pricing");
    expect(after.flip).not.toBe(flipBefore);
    const stores = await admin().query(
      `SELECT store_id::text AS s FROM pricing_revision_stores WHERE tenant_id = $1 AND revision_no = $2 ORDER BY s`,
      [T, r.result["report"].flipRevisionNo],
    );
    expect(stores.rows.map((x) => x.s)).toEqual([S1, S2]);
    expect((await runs()).at(-1)).toEqual({ kind: "cutover", outcome: "succeeded", reason: null });
    await expect(admin().query(`UPDATE tenant_products SET default_price = 99 WHERE id = $1`, [P.a])).rejects.toThrow(/pricing_authority_frozen/);
    expect((await authority(OTHER)).authority).toBe("legacy");
    expect((await cutover()).result["reason"]).toBe("authority_not_legacy");
  });

  maybe("the runtime role can neither change the authority nor run the reverse projection", async () => {
    const c = new Client({ connectionString: env!.uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) });
    await c.connect();
    try {
      await expect(c.query(`UPDATE tenant_pricing_authority SET authority = 'legacy'`)).rejects.toThrow(/permission denied/);
      await expect(c.query(`SELECT pricing_reverse_project($1, $2, NULL, 5, 'EGP', $3, $3)`, [T, P.a, ACTOR])).rejects.toThrow(/permission denied/);
    } finally {
      await c.end();
    }
  });

  maybe("rolls back: legacy shows what Pricing sold, a future price is cancelled and listed", async () => {
    await author([
      { scope: "book", store: null, product: P.a, price: "11.00", from: "2026-01-02 00:00:00" },
      { scope: "store", store: S2, product: P.b, price: "25.00", from: "2026-01-02 00:00:00" },
      { scope: "book", store: null, product: P.b, price: "30.00", from: "2099-01-01 00:00:00" },
    ]);
    const dry = await rollback(["--dry-run"]);
    expect([dry.result["reason"], dry.result["outcome"]]).toEqual([null, "dry_run"]);
    expect((await authority()).authority).toBe("pricing");

    const flipBefore = (await authority()).flip;
    const r = await rollback();
    expect([r.code, r.result["reason"], r.result["outcome"]]).toEqual([0, null, "succeeded"]);
    const after = await authority();
    expect(after.authority).toBe("legacy");
    expect(after.flip).not.toBe(flipBefore);
    expect(await legacyPrices()).toEqual({
      book: { [P.a]: "11.0000", [P.b]: "21.0000", [P.c]: null },
      store: [
        { store: S1, product: P.a, price: "9.0000" },
        { store: S2, product: P.b, price: "25.0000" },
        { store: S1, product: P.c, price: "5.0000" },
      ],
    });
    expect(r.result["report"].cancelledEventIds).toHaveLength(1);
    expect((await rollback()).result["reason"]).toBe("authority_not_pricing");
  });

  maybe("cuts over a second time, after a legacy change, with fresh evidence", async () => {
    expect((await cutover()).result["reason"]).toBe("evidence_stale");
    await admin().query(`UPDATE tenant_products SET default_price = 22 WHERE id = $1`, [P.b]);
    evidenceFile = writeEvidence(new Date(Date.now() + 60_000));
    const r = await cutover();
    expect([r.result["reason"], r.result["outcome"]]).toEqual([null, "succeeded"]);
    expect((await authority()).authority).toBe("pricing");
  });

  maybe("a publish holding the lock makes the rollback refuse at once", async () => {
    const holder = await admin().connect();
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2::text, 0))`, ["pricing-publish", T]);
      expect((await rollback()).result["reason"]).toBe("publish_lock_busy");
      await holder.query("ROLLBACK");
    } finally {
      holder.release();
    }
    expect((await authority()).authority).toBe("pricing");
  });

  maybe("a two-phase run freezes, then cuts over; resume finishes and abort ends a freeze that will not be resumed", async () => {
    expect((await rollback()).result["outcome"]).toBe("succeeded");
    evidenceFile = writeEvidence(new Date(Date.now() + 120_000));
    const two = await cutover(["--two-phase", "--allow-idle-roles"]);
    expect([two.result["reason"], two.result["outcome"]]).toEqual([null, "succeeded"]);
    expect((await rollback()).result["outcome"]).toBe("succeeded");
    // A freeze whose run died is finished by `resume`, with the same evidence checks.
    await admin().query(`UPDATE tenant_pricing_authority SET authority = 'cutover_in_progress' WHERE tenant_id = $1`, [T]);
    evidenceFile = writeEvidence(new Date(Date.now() + 150_000));
    const resumed = await cli(["resume", "--tenant", T, "--actor", ACTOR, "--evidence", evidenceFile, "--runtime-roles", APP_ROLE_NAME, "--allow-idle-roles"]);
    expect([resumed.result["reason"], resumed.result["outcome"]]).toEqual([null, "succeeded"]);
    expect((await rollback()).result["outcome"]).toBe("succeeded");
    await admin().query(`UPDATE tenant_pricing_authority SET authority = 'cutover_in_progress' WHERE tenant_id = $1`, [T]);
    const aborted = await cli(["abort", "--tenant", T, "--actor", ACTOR]);
    expect(aborted.result["outcome"]).toBe("succeeded");
    expect((await authority()).authority).toBe("legacy");
  });

  maybe("rollback refuses to make a time-limited price permanent unless told to", async () => {
    evidenceFile = writeEvidence(new Date(Date.now() + 180_000));
    expect((await cutover()).result["outcome"]).toBe("succeeded");
    await author([{ scope: "store", store: S2, product: P.a, price: "1.00", from: "2026-01-02 00:00:00", to: "2099-01-01 00:00:00" }]);
    // A later price that ends too does not take the time limit away.
    await author([{ scope: "store", store: S2, product: P.a, price: "2.00", from: "2099-01-01 00:00:00", to: "2099-06-01 00:00:00" }]);
    const refused = await rollback();
    expect(refused.result["reason"]).toBe("time_limits_would_be_lost");
    expect((await authority()).authority).toBe("pricing");
    const listed = await rollback(["--dry-run"]);
    expect(listed.result["report"].becomesPermanent).toMatchObject([{ kind: "price", storeId: S2, productId: P.a }]);
    const accepted = await rollback(["--accept-open-ended"]);
    expect([accepted.result["reason"], accepted.result["outcome"]]).toEqual([null, "succeeded"]);
    expect((await legacyPrices()).store).toContainEqual({ store: S2, product: P.a, price: "1.0000" });
  });

  maybe("status names the authority and the last runs", async () => {
    const r = await cli(["status", "--tenant", T]);
    expect(r.result["authority"]).toBe("legacy");
    expect(r.result["twoPhaseRequired"]).toBe(false);
    expect(r.result["runs"][0]).toMatchObject({ kind: "rollback", outcome: "succeeded" });
  });
});
