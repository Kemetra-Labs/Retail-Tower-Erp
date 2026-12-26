/**
 * RTV-20 B5 — `pricing/pricing-health.yaml` over HTTP against real Postgres (Testcontainers, every
 * migration, the NOBYPASSRLS `app_test` pool) and the real module graph. Only cookie authentication is
 * faked. Revisions and till reports are seeded past the triggers; the states themselves are unit tested.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import request from "supertest";

import { PricingHealthModule } from "../../src/pricing/health/health.module";
import { allContracts, contractDocument } from "../_helpers/openapi-contract";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A } from "../catalog/__support__/isolation-harness";
import { bootScopedApp, NON_EXISTENT, SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { SES_MANAGER, SES_MANAGER_ACTIVE, SES_STAFF, seedConsoleSalesFixture } from "../console-sales/__support__/console-sales-fixture";

const CONTRACT = "pricing-health";
const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const TILL_CURRENT = id("5f01");
const TILL_SILENT = id("5f02");
const TILL_REVOKED = id("5f03");
const TILL_TROUBLED = id("5f04");
const TILL_RECOVERED = id("5f05");
const AUTHOR = id("5fa1");
const path = (store: string): string => `/api/v1/stores/${store}/pricing-health`;

let env: PgTestEnv | null = null;
let app: INestApplication;

const ajv = addFormats(new Ajv2020({ strict: false, allErrors: true }));

/** A critical revision and a later one that reached STORE_A_X, and the tills' reports, written past the triggers. */
async function seedPricing(admin: PgTestEnv["admin"]): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv20-health@example.test')`, [AUTHOR]);
    for (const [till, label] of [[TILL_CURRENT, "current"], [TILL_SILENT, "silent"], [TILL_REVOKED, "gone"], [TILL_TROUBLED, "troubled"], [TILL_RECOVERED, "recovered"]]) {
      await c.query(
        `INSERT INTO devices (id, tenant_id, store_id, token_hash, label, created_at, revoked_at)
         VALUES ($1, $2, $3, decode(md5($4::text), 'hex'), $4::text, now(), CASE WHEN $4::text = 'gone' THEN now() END)`,
        [till, TENANT_A, STORE_A_X, label],
      );
    }
    const changeSet = id("5fc1");
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, published_by_user_id, published_at, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'seed', 'published', 1, $3, now(), $3, $3)`,
      [changeSet, TENANT_A, AUTHOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id, critical)
       VALUES (gen_random_uuid(), $1, 1, $2, 'emergency', $3, now(), $3, true)`,
      [TENANT_A, changeSet, AUTHOR],
    );
    await c.query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 1, $3, $3)`,
      [TENANT_A, STORE_A_X, AUTHOR],
    );
    // Revision 1 changed a price here yesterday. Revision 2 reaches this Store too, but its price here starts
    // tomorrow; only the other Store's row is already in effect.
    const second = id("5fc2");
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, published_by_user_id, published_at, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'seed 2', 'published', 2, $3, now(), $3, $3)`,
      [second, TENANT_A, AUTHOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id)
       VALUES (gen_random_uuid(), $1, 2, $2, 'legacy_import', $3, now() - interval '1 day', $3)`,
      [TENANT_A, second, AUTHOR],
    );
    await c.query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 2, $3, $3)`,
      [TENANT_A, STORE_A_X, AUTHOR],
    );
    for (const [set, line, store, days] of [
      [changeSet, 1, STORE_A_X, -1],
      [second, 1, STORE_A_X, 1],
      [second, 2, STORE_A_Y, -1],
    ] as const) {
      await c.query(
        `INSERT INTO price_change_set_lines (tenant_id, change_set_id, change_set_version, line_no, item_list_version, item_position,
                                             op, scope, price_book_id, product_id, sell_unit, time_basis, effective_from, new_price, class, created_by_user_id, correlation_id)
         SELECT $1, $2, c.version, $3, 1, $3, 'set_price', 'book', gen_random_uuid(), gen_random_uuid(), 'each', 'absolute',
                now() + make_interval(days => $4), 1, 'new', $5, $5 FROM change_sets c WHERE c.id = $2`,
        [TENANT_A, set, line, days, AUTHOR],
      );
      await c.query(
        `INSERT INTO price_change_set_preview_lines (tenant_id, change_set_id, change_set_version, line_no, row_no, store_id, product_id,
                                                     sell_unit, effective_from, class, devices)
         SELECT $1, $2, c.version, $3, $3, $4, gen_random_uuid(), 'each', now() + make_interval(days => $5), 'new', 0
           FROM change_sets c WHERE c.id = $2`,
        [TENANT_A, set, line, store, days],
      );
    }
    await c.query(
      `INSERT INTO pricing_device_revision_state (tenant_id, store_id, device_id, last_applied_revision, last_applied_epoch,
                                                  device_applied_at, last_applied_ack_at, last_clock_state, last_check_at)
       VALUES ($1, $2, $3, 1, 0, now(), now(), 'anchored', now())`,
      [TENANT_A, STORE_A_X, TILL_CURRENT],
    );
    // Received revision 1 and failed on it, with a suspect clock and a rollback yesterday.
    await c.query(
      `INSERT INTO pricing_device_revision_state (tenant_id, store_id, device_id, last_received_revision, last_received_epoch, last_received_at,
                                                  last_failed_revision, last_failed_epoch, last_failure_code, last_failed_at, last_clock_state, last_check_at)
       VALUES ($1, $2, $3, 1, 0, now(), 1, 0, 'hash_mismatch', now(), 'suspect', now())`,
      [TENANT_A, STORE_A_X, TILL_TROUBLED],
    );
    // Up to date, with a rollback too old to show.
    await c.query(
      `INSERT INTO pricing_device_revision_state (tenant_id, store_id, device_id, last_applied_revision, last_applied_epoch,
                                                  device_applied_at, last_applied_ack_at, last_clock_state, last_check_at)
       VALUES ($1, $2, $3, 1, 0, now(), now(), 'anchored', now())`,
      [TENANT_A, STORE_A_X, TILL_RECOVERED],
    );
    for (const [till, days] of [[TILL_TROUBLED, 1], [TILL_RECOVERED, 8], [TILL_SILENT, 1]] as const) {
      await c.query(
        `INSERT INTO pricing_device_clock_incidents (tenant_id, store_id, device_id, kind, untrusted_episode, by_ms, trusted_floor, from_at, anchored_at, reported_at)
         VALUES ($1, $2, $3, 'rolled_back', 1, 1000, now(), now(), now(), now() - make_interval(days => $4))`,
        [TENANT_A, STORE_A_X, till, days],
      );
    }
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), CONTRACT) as object, CONTRACT);
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") return;
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleSalesFixture(env);
  await seedPricing(env.admin);
  app = await bootScopedApp(env, PricingHealthModule, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (env === null) return;
  try {
    await app?.close();
  } finally {
    await stopPgEnv(env);
  }
}, 60_000);

/** A test that needs the database; skipped only under MIGRATION_TEST_ALLOW_SKIP=1. */
function when(name: string, fn: () => Promise<void>): void {
  it(name, async () => {
    if (env === null) return;
    await fn();
  });
}

const get = (url: string, session: string | null = SES_OWNER_ALL): request.Test => {
  const req = request(app.getHttpServer()).get(url);
  return session === null ? req : req.set("x-test-session", session);
};

async function read(session?: string): Promise<{ authority: string; storeRevision: number | null; devices: Array<{ deviceId: string; states: string[] }> }> {
  const res = await get(path(STORE_A_X), session).expect(200);
  const validate = ajv.getSchema(`${CONTRACT}#/components/schemas/StorePricingHealth`)!;
  validate(res.body);
  expect(validate.errors ?? null).toBeNull();
  expect(res.headers["cache-control"]).toBe("no-store");
  return res.body;
}
const statesOf = (body: Awaited<ReturnType<typeof read>>) =>
  Object.fromEntries(body.devices.filter((d) => [TILL_CURRENT, TILL_SILENT, TILL_REVOKED, TILL_TROUBLED, TILL_RECOVERED].includes(d.deviceId)).map((d) => [d.deviceId, d.states]));

describe("GET /api/v1/stores/{store_id}/pricing-health", () => {
  when("lists the Store's working tills with no states while the tenant sells legacy prices", async () => {
    const body = await read();
    expect([body.authority, body.storeRevision]).toEqual(["legacy", 2]);
    expect(statesOf(body)).toEqual({ [TILL_CURRENT]: [], [TILL_SILENT]: [], [TILL_TROUBLED]: [], [TILL_RECOVERED]: [] });
  });

  when("judges each till once the tenant is on pricing, for a manager of the Store too", async () => {
    await env!.admin.query(`UPDATE tenant_pricing_authority SET authority = 'pricing' WHERE tenant_id = $1`, [TENANT_A]);
    expect(statesOf(await read(SES_MANAGER))).toEqual({
      [TILL_CURRENT]: ["pending"],
      [TILL_SILENT]: ["never_applied", "stale", "clock_rolled_back", "critical_not_applied", "missed_pre_delivery"],
      [TILL_TROUBLED]: ["never_applied", "failed", "clock_suspect", "clock_rolled_back", "critical_not_applied", "missed_pre_delivery"],
      [TILL_RECOVERED]: ["pending"],
    });
  });

  when("answers one 404 for another tenant's Store, an absent one, one outside the scope and a staff session", async () => {
    for (const [url, session] of [
      [path(STORE_B_X), SES_OWNER_ALL],
      [path(NON_EXISTENT), SES_OWNER_ALL],
      [path(STORE_A_X), SES_MANAGER_ACTIVE],
      [path(STORE_A_X), SES_STAFF],
    ] as const) {
      const res = await get(url, session);
      expect([res.status, res.body.error?.code, res.body.error?.message]).toEqual([404, "not_found", "Not Found"]);
    }
  });

  when("refuses a query parameter, a bad id and no session", async () => {
    await get(`${path(STORE_A_X)}?x=1`).expect(400);
    await get(path("not-a-uuid")).expect(400);
    await get(path(STORE_A_X), null).expect(401);
  });

  when("flags pre_delivery_at_risk when an upcoming revision activates within the warn lead", async () => {
    const third = id("5fc3");
    const c = await env!.admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(
        `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, published_by_user_id, published_at, created_by_user_id, correlation_id)
         VALUES ($1, $2, 'pricing', 'legacy_import', 'seed 3', 'published', 3, $3, now(), $3, $3)`,
        [third, TENANT_A, AUTHOR],
      );
      await c.query(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id)
         VALUES (gen_random_uuid(), $1, 3, $2, 'legacy_import', $3, now() + interval '1 hour', $3)`,
        [TENANT_A, third, AUTHOR],
      );
      await c.query(
        `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, 3, $3, $3)`,
        [TENANT_A, STORE_A_X, AUTHOR],
      );
      await c.query(
        `INSERT INTO price_change_set_lines (tenant_id, change_set_id, change_set_version, line_no, item_list_version, item_position,
                                             op, scope, price_book_id, product_id, sell_unit, time_basis, effective_from, new_price, class, created_by_user_id, correlation_id)
         SELECT $1, $2, c.version, 1, 1, 1, 'set_price', 'book', gen_random_uuid(), gen_random_uuid(), 'each', 'absolute',
                now() + interval '1 hour', 1, 'new', $3, $3 FROM change_sets c WHERE c.id = $2`,
        [TENANT_A, third, AUTHOR],
      );
      await c.query(
        `INSERT INTO price_change_set_preview_lines (tenant_id, change_set_id, change_set_version, line_no, row_no, store_id, product_id,
                                                     sell_unit, effective_from, class, devices)
         SELECT $1, $2, c.version, 1, 1, $3, gen_random_uuid(), 'each', now() + interval '1 hour', 'new', 0
           FROM change_sets c WHERE c.id = $2`,
        [TENANT_A, third, STORE_A_X],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    const states = statesOf(await read(SES_MANAGER));
    expect(states[TILL_CURRENT]).toEqual(["pending", "pre_delivery_at_risk"]);
    expect(states[TILL_RECOVERED]).toEqual(["pending", "pre_delivery_at_risk"]);
  });

  when("lists sale price revalidation findings with microsecond pagination, filtering and cursor binding", async () => {
    const empty = await get(`${path(STORE_A_X)}/findings`).expect(200);
    const validate = ajv.getSchema(`${CONTRACT}#/components/schemas/StorePricingFindingsPage`)!;
    validate(empty.body);
    expect(validate.errors ?? null).toBeNull();
    expect(empty.body).toEqual({ storeId: STORE_A_X, findings: [], nextCursor: null });

    const F1 = id("6f01");
    const F2 = id("6f02");
    const F3 = id("6f03");
    const c = await env!.admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      for (const [fid, deviceId, kind, detectedAt] of [
        [F1, TILL_CURRENT, "price_mismatch", "2026-12-10T10:00:00.123456Z"],
        [F2, TILL_CURRENT, "price_mismatch", "2026-12-10T10:00:00.123100Z"],
        [F3, TILL_TROUBLED, "device_clock_ahead", "2026-12-09T10:00:00.000000Z"],
      ] as const) {
        await c.query(
          `INSERT INTO pricing_sale_line_findings
             (id, tenant_id, store_id, sale_id, sale_line_id, device_id, sell_unit, kind,
              pricing_revision, sold_unit_price, expected_unit_price, expected_status,
              priced_at, priced_at_upper, sale_received_at, detected_at)
           VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), $4, 'each', $5,
                   1, 90.0000, 100.0000, 'priced', $6, $6, $6, $6)`,
          [fid, TENANT_A, STORE_A_X, deviceId, kind, detectedAt],
        );
      }
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // Paginate limit=1 across two rows that share the exact same millisecond (diff only in microseconds).
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 3; i += 1) {
      const url: string = `${path(STORE_A_X)}/findings?limit=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
      const res: request.Response = await get(url).expect(200);
      validate(res.body);
      expect(validate.errors ?? null).toBeNull();
      expect(res.body.findings).toHaveLength(1);
      seen.push(res.body.findings[0].id);
      cursor = res.body.nextCursor;
      if (i === 0) expect(cursor).not.toBeNull();
      if (i === 2) expect(cursor).toBeNull();
    }
    expect(seen).toEqual([F1, F2, F3]);

    // Filter by kind and device_id.
    const byKind = await get(`${path(STORE_A_X)}/findings?kind=device_clock_ahead`).expect(200);
    expect(byKind.body.findings.map((f: { id: string }) => f.id)).toEqual([F3]);
    const byDevice = await get(`${path(STORE_A_X)}/findings?device_id=${TILL_CURRENT}`).expect(200);
    expect(byDevice.body.findings.map((f: { id: string }) => f.id)).toEqual([F1, F2]);

    // Reusing a cursor with changed filter or another store returns 400 validation_error.
    const p1 = await get(`${path(STORE_A_X)}/findings?limit=1&kind=price_mismatch`).expect(200);
    const cur = encodeURIComponent(p1.body.nextCursor);
    const changedKind = await get(`${path(STORE_A_X)}/findings?limit=1&kind=device_clock_ahead&cursor=${cur}`).expect(400);
    expect(changedKind.body.error?.code).toBe("validation_error");
    const changedDevice = await get(`${path(STORE_A_X)}/findings?limit=1&kind=price_mismatch&device_id=${TILL_CURRENT}&cursor=${cur}`).expect(400);
    expect(changedDevice.body.error?.code).toBe("validation_error");
    const otherStore = await get(`${path(STORE_A_Y)}/findings?limit=1&kind=price_mismatch&cursor=${cur}`).expect(400);
    expect(otherStore.body.error?.code).toBe("validation_error");

    await get(`${path(STORE_B_X)}/findings`).expect(404);
    await get(`${path(NON_EXISTENT)}/findings`).expect(404);
    await get(`${path(STORE_A_X)}/findings`, SES_MANAGER_ACTIVE).expect(404);
    await get(`${path(STORE_A_X)}/findings`, SES_STAFF).expect(404);
    await get(`${path(STORE_A_X)}/findings?kind=not_a_kind`).expect(400);
    await get(`${path(STORE_A_X)}/findings`, null).expect(401);
  });
});
