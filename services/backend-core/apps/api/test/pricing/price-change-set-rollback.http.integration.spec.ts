/**
 * RT-1484 PR-6 (RT-282 PR-10c) — Price Change Set rollback over HTTP against real Postgres
 * (Testcontainers, every migration including 0121 and 0123, the NOBYPASSRLS `app_test` pool holding
 * only the production pricing grants) and the real module graph (`SessionOnlyAdminGuard`,
 * `TenantContextGuard`, `RolesGuard`, `PricingAuthoringGuard`, the shared `IdempotencyInterceptor`
 * over a fake Redis). Only cookie authentication is faked. Revision 1 (the tenant's legacy import,
 * no events) is seeded by the superuser; every later revision is written by the runtime under
 * 0121 / 0123's triggers and COMMIT-time checks (deferred, never forced with SET CONSTRAINTS).
 *
 * What this proves (`consoleRollbackPriceChangeSet`; spec 042 §3, §5, §7, §8, §10):
 *   - a rollback is a NEW `kind: rollback` set whose generated items restore the timeline the
 *     target revision superseded from `from` on; it runs validate → submit → approve (four eyes,
 *     always sensitive) → publish, which writes exactly ONE `rollback` revision naming the
 *     target's, ends the target's rows, re-creates the prior prices (or their remainders), records
 *     every line and fans out; the target becomes `rolled_back`; the resolver shows the prior price
 *     after `from`, the target's price before it, and the as-of-revision history unchanged;
 *   - an `end_price` target is undone by a `set_price`, a target that priced an empty interval by
 *     an `end_price`, a Zone move by a move restoring the prior Zone, a `store_local` key from a
 *     wall-clock instant no Store sees before `from`;
 *   - `409 rollback_blocked` (a later revision superseded the target's rows, or priced a key the
 *     target touched) with its blocking revisions, at create and at validate; at publish a blocked
 *     rollback is `stale_validation` (reason `rollback_blocked`); `409 change_set_invalid_state`
 *     for a target that is a draft, superseded, rolled back, the legacy import, or already has a
 *     live rollback; `422 change_set_empty` when nothing differs from `from` on;
 *   - a rollback is exempt from the lead time and the past-dated recheck (it publishes past-dated
 *     lines);
 *   - a rollback publish and a concurrent publish of the same key serialize under the publish lock;
 *   - the authority refusal, roles, two-tenant RLS including direct SQL under a mismatched GUC;
 *     idempotent replay; AJV on every body; one audit row per transition.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication, Provider } from "@nestjs/common";
import { APP_INTERCEPTOR, Reflector } from "@nestjs/core";
import { runWithTenantContext } from "@data-pulse-2/db";
import { IdempotencyKeyStore } from "@data-pulse-2/shared";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import type { Pool } from "pg";
import request from "supertest";

import type { GrantFragment } from "../../src/auth/grant-fragment";
import { GRANTS as CONTENT_GRANTS } from "../../src/auth/grants/price-change-set-content.grants";
import { GRANTS as AUTHORITY_GRANTS } from "../../src/auth/grants/pricing-authority.grants";
import { GRANTS as PRICING_GRANTS } from "../../src/auth/grants/pricing.grants";
import { MembershipRepository } from "../../src/context/membership.repository";
import type { ResolvedContext } from "../../src/context/types";
import { IDEMPOTENCY_KEY_STORE, IdempotencyInterceptor } from "../../src/idempotency/idempotency.interceptor";
import { INFLIGHT_REDIS, InProgressMarker } from "../../src/idempotency/in-progress-marker";
import { PriceChangeSetsModule } from "../../src/pricing/change-sets/price-change-sets.module";
import { PriceChangeSetsService } from "../../src/pricing/change-sets/price-change-sets.service";
import { loadResolutionData } from "../../src/pricing/inquiry/price-inquiry.repository";
import { resolvePrice } from "../../src/pricing/resolution/resolve";
import { StoresRepository } from "../../src/stores/stores.repository";
import { StoresService } from "../../src/stores/stores.service";
import { PricingStoreLifecycleAdapter } from "../../src/pricing/store-lifecycle/pricing-store-lifecycle.adapter";
import { seedConsoleMember } from "../_helpers/console-members";
import { allContracts, contractDocument } from "../_helpers/openapi-contract";
import { APP_ROLE_NAME, applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { bootScopedApp, SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { SES_MANAGER, seedConsoleSalesFixture } from "../console-sales/__support__/console-sales-fixture";
import { seedAllStorePeople, SES_ADMIN_ALL, SES_PUBLISHER_ALL, USER_ADMIN_ALL } from "./__support__/all-store-people";

type Session = string;

const CS = "/api/v1/pricing/change-sets";
const ORIGIN = "http://127.0.0.1";
const CONTRACT = "price-change-sets";

const a = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const b = (tag: string): string => `0b000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const USER_OWNER_ALL = "0a000000-0000-7000-8000-0000019202a3";
const SES_OWNER_B = b("16b5a2");
const ACTOR = a("16b5e2");
const BOOK = a("16b5b0");
const ZONE_DEFAULT = a("16b5d0");
const ZONE_NORTH = a("16b5d1");
const CS_LEGACY = a("16b5c1");
const B_BOOK = b("16b5b0");
const B_ZONE = b("16b5d0");
/** One product per case, so each case starts from its own timeline. */
const P = {
  basic: a("16b5f1"),
  empty: a("16b5f2"),
  ended: a("16b5f3"),
  blocked: a("16b5f4"),
  later: a("16b5f5"),
  local: a("16b5f6"),
  race: a("16b5f7"),
  past: a("16b5f8"),
  gate: a("16b5f9"),
  stale: a("16b5fa"),
  nothing: a("16b5fb"),
  superseded: a("16b5fc"),
  // Review round 1 (m1, m3, m6) and the owner decision on m2.
  zone: a("16b5fd"),
  store: a("16b5fe"),
  multi: a("16b5ff"),
  older: a("16b5f100"),
  mz: a("16b5f101"),
  unsup: a("16b5f102"),
  publish: a("16b5f103"),
  late: a("16b5f104"),
  tokyo: a("16b5f105"),
  added: a("16b5f106"),
  // Delta review (round 2): B-1, m-d and the publish guard.
  promo: a("16b5f107"),
  missing: a("16b5f108"),
  guard: a("16b5f109"),
  direct: a("16b5f10a"),
  // RT-1533: validate error precedence.
  precedence: a("16b5f10b"),
  precedenceOk: a("16b5f10c"),
  // RT-1532: the start is read from the set's columns, not the audit row.
  columnsExplicit: a("16b5f10d"),
  columnsDefaulted: a("16b5f10e"),
  columnsNull: a("16b5f10f"),
};

/** CodeRabbit 4642366476: the service clock is pinned for the whole suite, before the first fixture. */
const PINNED = "2026-12-01T00:00:00Z";

const at = (instant: string) => ({ timeBasis: "absolute", effectiveFrom: instant });
const items = (productIds: string[]) => ({ kind: "items", productIds });
const bookPrice = (product: string, price: string, from: string, to?: string) => ({
  op: "set_price",
  scope: { kind: "book" },
  products: items([product]),
  price,
  ...at(from),
  ...(to === undefined ? {} : { effectiveTo: to }),
});

class FakeRedis {
  private readonly s = new Map<string, { value: string; expiresAt: number }>();
  async get(k: string): Promise<string | null> {
    const e = this.s.get(k);
    if (!e || Date.now() > e.expiresAt) return null;
    return e.value;
  }
  async set(k: string, v: string, o: { px: number }): Promise<unknown> {
    this.s.set(k, { value: v, expiresAt: Date.now() + o.px });
    return "OK";
  }
}
class FakeMarker {
  async trySet(): Promise<boolean> {
    return true;
  }
  async del(): Promise<void> {}
}

interface Header {
  id: string;
  kind: string;
  state: string;
  version: number;
  previewHash: string | null;
  revisionNo: number | null;
  sensitive: boolean | null;
  sensitivityReasons: string[];
  rollsBackChangeSetId: string | null;
  rolledBackByChangeSetId: string | null;
}
interface ChangeSet {
  header: Header;
  items: Record<string, unknown>[];
  summary: Record<string, unknown> | null;
}

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;
let seq = 0;
/** Flip a tenant's price authority as the superuser (the cutover writer, PR-16b, does not exist yet); null deletes the row. */
async function setAuthority(tenantId: string, authority: "legacy" | "cutover_in_progress" | "pricing" | null): Promise<void> {
  if (authority === null) {
    await env!.admin.query(`DELETE FROM tenant_pricing_authority WHERE tenant_id = $1`, [tenantId]);
    return;
  }
  await env!.admin.query(
    `INSERT INTO tenant_pricing_authority (tenant_id, authority) VALUES ($1, $2)
     ON CONFLICT (tenant_id) DO UPDATE SET authority = EXCLUDED.authority`,
    [tenantId, authority],
  );
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
let schema: (name: string) => ValidateFunction;

/** Production grants only: the fragment's table privileges and UPDATE columns, nothing else. */
async function restrictToPricingGrants(admin: Pool): Promise<void> {
  const statements: string[] = [];
  for (const fragment of [PRICING_GRANTS, CONTENT_GRANTS, AUTHORITY_GRANTS] as readonly GrantFragment[]) {
    const tables = new Map<string, string[]>();
    for (const [table, privilege] of fragment.domainRequired) tables.set(table, [...(tables.get(table) ?? []), privilege]);
    for (const [table, privileges] of tables) {
      statements.push(`REVOKE ALL ON ${table} FROM ${APP_ROLE_NAME}`, `GRANT ${privileges.join(", ")} ON ${table} TO ${APP_ROLE_NAME}`);
    }
    for (const [table, column, privilege] of fragment.domainRequiredColumns ?? []) {
      statements.push(`GRANT ${privilege} (${column}) ON ${table} TO ${APP_ROLE_NAME}`);
    }
  }
  await admin.query(statements.join(";\n"));
}

/** Revision 1: the tenant's legacy import (Book and Zones, no event), seeded with triggers off. */
async function seedPricing(): Promise<void> {
  await env!.admin.query(`UPDATE stores SET timezone = 'UTC' WHERE id = $1`, [STORE_A_X]);
  await env!.admin.query(`UPDATE stores SET timezone = 'America/New_York' WHERE id = $1`, [STORE_A_Y]);
  for (const [name, id] of Object.entries(P)) {
    await env!.admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, $3, 'standard', $4, $4)`,
      [id, TENANT_A, `RT-1484 rollback ${name}`, ACTOR],
    );
  }
  const c = await env!.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', $3, $1), ($4, $5, 'RETAIL', 'Retail', 'EGP', 'inclusive', $3, $4)`,
      [BOOK, TENANT_A, ACTOR, B_BOOK, TENANT_B],
    );
    await c.query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, $3, 'DEFAULT', 'Default', true, $4, $1), ($5, $2, $3, 'NORTH', 'North', false, $4, $5),
              ($6, $7, $8, 'DEFAULT', 'Default', true, $4, $6)`,
      [ZONE_DEFAULT, TENANT_A, BOOK, ACTOR, ZONE_NORTH, B_ZONE, TENANT_B, B_BOOK],
    );
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, created_by_user_id, correlation_id,
                                published_by_user_id, published_at)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'legacy', 'published', 1, $3, $1, $3, now())`,
      [CS_LEGACY, TENANT_A, ACTOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
       VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $2)`,
      [TENANT_A, CS_LEGACY, ACTOR],
    );
    await c.query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id)
       VALUES ($1, $2, 1, $4, $4), ($1, $3, 1, $4, $4)`,
      [TENANT_A, STORE_A_X, STORE_A_Y, ACTOR],
    );
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), CONTRACT) as object, CONTRACT);
  schema = (name) => {
    const v = ajv.getSchema(`${CONTRACT}#/components/schemas/${name}`);
    if (!v) throw new Error(`ajv cannot resolve ${name}`);
    return v;
  };
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[RT-1484 rollback] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleSalesFixture(env);
  await seedAllStorePeople(env.admin);
  await restrictToPricingGrants(env.admin);
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rt1484-rollback-actor@example.test')`, [ACTOR]);
  await seedConsoleMember(env.admin, {
    tenantId: TENANT_B,
    userId: b("16b5b2"),
    email: "rt1484-rollback-owner-b@example.test",
    membershipId: b("16b5c2"),
    roleId: b("16b5d2"),
    roleCode: "owner",
    stores: "all",
    sessions: { [SES_OWNER_B]: null },
  });
  await seedPricing();
  const redis = new FakeRedis();
  const marker = new FakeMarker();
  const store = new IdempotencyKeyStore({
    redis,
    pgWriter: { async insert(): Promise<void> {} },
    pgReader: { async find(): Promise<null> { return null; } },
    defaultTtlMs: 72 * 60 * 60 * 1000,
  });
  const providers: Provider[] = [
    { provide: IDEMPOTENCY_KEY_STORE, useValue: store },
    { provide: INFLIGHT_REDIS, useValue: redis },
    { provide: InProgressMarker, useValue: marker },
    { provide: APP_INTERCEPTOR, useValue: new IdempotencyInterceptor(new Reflector(), store, marker as unknown as InProgressMarker) },
  ];
  // Authoring is gated on the authority row (spec 044 §6.1): both tenants are on Pricing.
  await setAuthority(TENANT_A, "pricing");
  await setAuthority(TENANT_B, "pricing");
  app = await bootScopedApp(env, PriceChangeSetsModule, undefined, { authLookupPool: env.admin, providers });
  app.get(PriceChangeSetsService).clock = () => Date.parse(PINNED);
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

function skip(): boolean {
  if (dockerSkipped) {
    // eslint-disable-next-line no-console
    console.warn("[RT-1484 rollback] skipping — Docker unavailable");
    return true;
  }
  return false;
}

function expectValid(name: string, body: unknown): void {
  const v = schema(name);
  if (!v(body)) throw new Error(`${name} contract violation: ${JSON.stringify(v.errors)} in ${JSON.stringify(body)}`);
}

const key = (): string => {
  seq += 1;
  return `rt1484-rollback-${String(seq).padStart(8, "0")}-${Date.now()}`;
};

function send(path: string, session: Session, body: unknown, idemKey = key()): request.Test {
  return request(app!.getHttpServer()).post(path).set("Origin", ORIGIN).set("Idempotency-Key", idemKey).set("x-test-session", session).send(body as object);
}

function status(res: request.Response, code: number): void {
  if (res.status !== code) throw new Error(`expected ${code}, got ${res.status}: ${JSON.stringify(res.body)}`);
}

function refused(res: request.Response, code: number, errorCode: string): void {
  status(res, code);
  expect((res.body as { error: { code: string } }).error.code).toBe(errorCode);
}

const op = (id: string, action: string): string => `${CS}/${id}/${action}`;

function ok(res: request.Response): ChangeSet {
  status(res, 200);
  expect(res.headers["cache-control"]).toBe("no-store");
  expectValid("PriceChangeSet", res.body);
  return res.body as ChangeSet;
}

/** Runs `work` with the service clock at `iso`; the pinned clock is restored in `finally`. */
async function atClock<T>(iso: string, work: () => Promise<T>): Promise<T> {
  const service = app!.get(PriceChangeSetsService);
  service.clock = () => Date.parse(iso);
  try {
    return await work();
  } finally {
    service.clock = () => Date.parse(PINNED);
  }
}

/** A Store of the tenant in `timezone`, created through the Store lifecycle (it takes the publish lock). */
async function newStore(code: string, timezone: string): Promise<{ id: string }> {
  const stores = new StoresService(env!.app, new StoresRepository(), new MembershipRepository(env!.app), new PricingStoreLifecycleAdapter());
  const ctx = { tenantId: TENANT_A, userId: USER_OWNER_ALL, storeId: null, isPlatformAdmin: false, source: "session" } as ResolvedContext;
  return stores.create(ctx, { code, name: `RT-1484 rollback ${code}`, timezone });
}

const dropStore = async (id: string): Promise<void> => {
  await env!.admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [id]);
};

async function approvedSet(created: ChangeSet, author: Session = SES_OWNER_ALL): Promise<ChangeSet> {
  const v = ok(await send(op(created.header.id, "validate"), author, { expectedVersion: created.header.version }));
  const s = ok(await send(op(v.header.id, "submit"), author, { expectedVersion: v.header.version }));
  return ok(
    await send(op(s.header.id, "approve"), SES_ADMIN_ALL, {
      expectedVersion: s.header.version,
      previewHash: s.header.previewHash,
      acknowledgedFindings: ["replaces", "invalidates_dependent"],
    }),
  );
}

async function approved(body: Record<string, unknown>): Promise<ChangeSet> {
  const res = await send(CS, SES_OWNER_ALL, { kind: "standard", title: "RT-1484 rollback", ...body });
  status(res, 201);
  return approvedSet(res.body as ChangeSet);
}

function publish(set: ChangeSet, session: Session = SES_OWNER_ALL): request.Test {
  return send(op(set.header.id, "publish"), session, { expectedVersion: set.header.version });
}

/** Approve and publish `items`; the set and its revision number. */
async function published(body: Record<string, unknown>): Promise<{ revisionNo: number; set: ChangeSet }> {
  const set = await approved(body);
  const res = await publish(set);
  status(res, 200);
  return { revisionNo: (res.body as { revisionNo: number }).revisionNo, set };
}

/** POST rollback; the raw response. */
function rollback(target: string, body: Record<string, unknown> = { reason: "Undo" }, session: Session = SES_OWNER_ALL, idemKey?: string): request.Test {
  return send(op(target, "rollback"), session, body, idemKey);
}

function createdRollback(res: request.Response): ChangeSet {
  status(res, 201);
  expectValid("PriceChangeSet", res.body);
  return res.body as ChangeSet;
}

async function scalar(sql: string, params: unknown[]): Promise<string | null> {
  const r = await env!.admin.query<{ v: string | null }>(sql, params);
  return r.rows[0]?.v ?? null;
}

const head = async (): Promise<number> => Number(await scalar(`SELECT max(revision_no)::text AS v FROM pricing_revisions WHERE tenant_id = $1`, [TENANT_A]));
const stateOf = async (id: string): Promise<string | null> => scalar(`SELECT state AS v FROM change_sets WHERE id = $1`, [id]);

/** The resolver's price of `product` at `store` (UTC zone unless given) at `instant`, as known at `revision` (default head). */
async function priceAt(product: string, instant: string, revision?: number, store = STORE_A_X, timezone = "UTC"): Promise<string | null> {
  const rev = revision ?? (await head());
  return runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
    const data = await loadResolutionData(client, { tenantId: TENANT_A, storeId: store, productId: product, sellUnit: "each", revision: rev });
    const r = resolvePrice(product, "each", { id: store, tenantId: TENANT_A, timezone }, new Date(instant), rev, data);
    if (r.status === "error") throw new Error(`resolution error ${r.reason}`);
    return r.status === "priced" ? r.price : null;
  });
}

describe("RT-1484 PR-6 price Change Set rollback over HTTP", () => {
  it("restores the prior price from `from` on as exactly one new rollback revision; four eyes; the target is rolled_back", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.basic, "100", "2030-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.basic, "120", "2031-01-01T00:00:00Z", "2031-06-01T00:00:00Z")] });
    expect(await priceAt(P.basic, "2031-04-01T00:00:00Z")).toBe("120.0000");

    // Create: a new draft rollback set with generated items; idempotent replay; one live rollback.
    const k = key();
    const res = await rollback(target.set.header.id, { from: "2031-03-01T00:00:00Z", reason: "Wrong price" }, SES_OWNER_ALL, k);
    const rb = createdRollback(res);
    expect(rb.header).toMatchObject({ kind: "rollback", state: "draft", version: 1, rollsBackChangeSetId: target.set.header.id, revisionNo: null });
    expect(rb.items).toEqual([
      {
        op: "set_price",
        scope: { kind: "book" },
        products: items([P.basic]),
        sellUnit: "each",
        price: "100.0000",
        timeBasis: "absolute",
        effectiveFrom: "2031-03-01T00:00:00.000000Z",
        // Review round 1 (m1): only the interval where the head differs is restored.
        effectiveTo: "2031-06-01T00:00:00.000000Z",
      },
    ]);
    const replay = await rollback(target.set.header.id, { from: "2031-03-01T00:00:00Z", reason: "Wrong price" }, SES_OWNER_ALL, k);
    status(replay, 201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body).toEqual(res.body);
    refused(await rollback(target.set.header.id), 409, "change_set_invalid_state");
    // A rollback set's items are generated: they cannot be replaced.
    refused(await request(app!.getHttpServer()).patch(`${CS}/${rb.header.id}`).set("Origin", ORIGIN).set("Idempotency-Key", key()).set("x-test-session", SES_OWNER_ALL).send({ expectedVersion: 1, items: [] }), 409, "change_set_invalid_state");

    // Validate → sensitive (rollback); submit; four eyes; publish.
    const v = ok(await send(op(rb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 }));
    expect(v.header).toMatchObject({ state: "validated", sensitive: true });
    expect(v.header.sensitivityReasons).toContain("rollback");
    const s = ok(await send(op(rb.header.id, "submit"), SES_OWNER_ALL, { expectedVersion: 1 }));
    expect(s.header.state).toBe("pending_approval");
    const approveBody = { expectedVersion: 1, previewHash: s.header.previewHash, acknowledgedFindings: ["replaces"] };
    refused(await send(op(rb.header.id, "approve"), SES_OWNER_ALL, approveBody), 403, "self_approval_forbidden");
    refused(await publish(s), 409, "change_set_invalid_state");
    const appr = ok(await send(op(rb.header.id, "approve"), SES_ADMIN_ALL, approveBody));
    const before = await head();
    const pub = await publish(appr, SES_PUBLISHER_ALL);
    status(pub, 200);
    expectValid("PublishPriceChangeSetResponse", pub.body);
    const body = pub.body as { revisionNo: number; changeSet: ChangeSet };
    expect(body.revisionNo).toBe(before + 1);
    expect(body.changeSet.header).toMatchObject({ kind: "rollback", state: "published", revisionNo: before + 1 });

    // Exactly one new revision, of kind rollback, naming the target's.
    expect(await head()).toBe(before + 1);
    const rev = await env!.admin.query<{ kind: string; rolls_back: string }>(
      `SELECT kind, rolls_back_revision_no::text AS rolls_back FROM pricing_revisions WHERE tenant_id = $1 AND revision_no = $2`,
      [TENANT_A, before + 1],
    );
    expect(rev.rows).toEqual([{ kind: "rollback", rolls_back: String(target.revisionNo) }]);
    expect(await scalar(`SELECT string_agg(DISTINCT source, ',') AS v FROM price_events WHERE tenant_id = $1 AND published_in_revision = $2`, [TENANT_A, before + 1])).toBe("rollback");

    // The target is rolled_back and names its rollback; it is not superseded.
    const t = (await request(app!.getHttpServer()).get(`${CS}/${target.set.header.id}`).set("x-test-session", SES_OWNER_ALL)).body as ChangeSet;
    expectValid("PriceChangeSet", t);
    expect(t.header).toMatchObject({ state: "rolled_back", rolledBackByChangeSetId: rb.header.id });

    // Resolver: before the target, during it before `from` (history kept), after `from`, and far after.
    expect(await priceAt(P.basic, "2030-06-01T00:00:00Z")).toBe("100.0000");
    expect(await priceAt(P.basic, "2031-02-01T00:00:00Z")).toBe("120.0000");
    expect(await priceAt(P.basic, "2031-04-01T00:00:00Z")).toBe("100.0000");
    expect(await priceAt(P.basic, "2033-01-01T00:00:00Z")).toBe("100.0000");
    // As known at the target's revision, nothing changed (no history is rewritten).
    expect(await priceAt(P.basic, "2031-04-01T00:00:00Z", target.revisionNo)).toBe("120.0000");
    // Review round 1 (m6): the same at a Store in another time zone (absolute key: exact instant).
    expect(await priceAt(P.basic, "2031-02-28T23:59:59Z", undefined, STORE_A_Y, "America/New_York")).toBe("120.0000");
    expect(await priceAt(P.basic, "2031-03-01T00:00:00Z", undefined, STORE_A_Y, "America/New_York")).toBe("100.0000");

    // The per-line record and the fan-out (a Book line: every live Store).
    const lines = await env!.admin.query<{ event: boolean; results: number }>(
      `SELECT new_event_id IS NOT NULL AS event, cardinality(result_ids) AS results FROM price_change_set_lines WHERE change_set_id = $1`,
      [rb.header.id],
    );
    expect(lines.rows).toEqual([{ event: true, results: 1 }]);
    // Review round 1 (t1): a rollback set is not rolled back.
    const again = await rollback(rb.header.id);
    refused(again, 409, "change_set_invalid_state");
    expect((again.body as { error: { message: string } }).error.message).toMatch(/corrective/);
    const fan = await env!.admin.query<{ store: string }>(
      `SELECT store_id::text AS store FROM pricing_revision_stores WHERE tenant_id = $1 AND revision_no = $2`,
      [TENANT_A, before + 1],
    );
    const live = await env!.admin.query<{ id: string }>(`SELECT id::text FROM stores WHERE tenant_id = $1 AND deleted_at IS NULL`, [TENANT_A]);
    expect(fan.rows.map((r) => r.store).sort()).toEqual(live.rows.map((r) => r.id).sort());

    // One audit row per transition, no free text; the target's rolled_back row.
    const audit = await env!.admin.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_events WHERE target_id = $1 ORDER BY occurred_at, id`,
      [rb.header.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      "pricing.change_set.created",
      "pricing.change_set.validated",
      "pricing.change_set.submitted",
      "pricing.change_set.approved",
      "pricing.change_set.published",
    ]);
    expect(audit.rows[0]!.metadata).toMatchObject({ kind: "rollback", rolls_back_change_set_id: target.set.header.id, rolls_back_revision_no: target.revisionNo });
    expect(audit.rows[4]!.metadata).toMatchObject({ kind: "rollback", revision_no: before + 1, rolls_back_revision_no: target.revisionNo });
    expect(JSON.stringify(audit.rows)).not.toContain("Wrong price");
    const rolled = await env!.admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE target_id = $1 AND action = 'pricing.change_set.rolled_back'`,
      [target.set.header.id],
    );
    expect(rolled.rows).toHaveLength(1);
    expect(rolled.rows[0]!.metadata).toMatchObject({ rolled_back_by_change_set_id: rb.header.id, rolled_back_in_revision: before + 1 });

    // A rolled-back target is not rolled back again.
    refused(await rollback(target.set.header.id), 409, "change_set_invalid_state");
  });

  it("an end_price target is undone by a set_price; a target that priced an empty interval by an end_price", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.ended, "30", "2050-01-01T00:00:00Z")] });
    const end = await published({ items: [{ op: "end_price", scope: { kind: "book" }, products: items([P.ended]), ...at("2052-01-01T00:00:00Z") }] });
    expect(await priceAt(P.ended, "2053-01-01T00:00:00Z")).toBeNull();
    const undoEnd = createdRollback(await rollback(end.set.header.id));
    expect(undoEnd.items).toEqual([
      { op: "set_price", scope: { kind: "book" }, products: items([P.ended]), sellUnit: "each", price: "30.0000", timeBasis: "absolute", effectiveFrom: "2052-01-01T00:00:00.000000Z" },
    ]);
    status(await publish(await approvedSet(undoEnd)), 200);
    expect(await priceAt(P.ended, "2053-01-01T00:00:00Z")).toBe("30.0000");
    expect(await priceAt(P.ended, "2051-01-01T00:00:00Z")).toBe("30.0000");

    await published({ items: [bookPrice(P.empty, "50", "2040-01-01T00:00:00Z", "2041-01-01T00:00:00Z")] });
    const priced = await published({ items: [bookPrice(P.empty, "60", "2042-01-01T00:00:00Z")] });
    const undoPrice = createdRollback(await rollback(priced.set.header.id));
    expect(undoPrice.items).toEqual([
      { op: "end_price", scope: { kind: "book" }, products: items([P.empty]), sellUnit: "each", timeBasis: "absolute", effectiveFrom: "2042-01-01T00:00:00.000000Z" },
    ]);
    status(await publish(await approvedSet(undoPrice)), 200);
    expect(await priceAt(P.empty, "2043-01-01T00:00:00Z")).toBeNull();
    expect(await priceAt(P.empty, "2040-06-01T00:00:00Z")).toBe("50.0000");
    expect(await stateOf(priced.set.header.id)).toBe("rolled_back");
  });

  it("a Zone move is undone by a move restoring the prior Zone (the default Zone fallback), fanned out to the Store", async () => {
    if (skip()) return;
    const stores = new StoresService(env!.app, new StoresRepository(), new MembershipRepository(env!.app), new PricingStoreLifecycleAdapter());
    const ctx = { tenantId: TENANT_A, userId: USER_OWNER_ALL, storeId: null, isPlatformAdmin: false, source: "session" } as ResolvedContext;
    const s = await stores.create(ctx, { code: "RT1484RBZ", name: "RT-1484 rollback zone" });
    try {
      const move = await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2044-01-01T00:00:00Z" }] });
      const rb = createdRollback(await rollback(move.set.header.id));
      expect(rb.items).toEqual([{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_DEFAULT, effectiveFrom: "2044-01-01T00:00:00.000000Z" }]);
      const res = await publish(await approvedSet(rb));
      status(res, 200);
      const revisionNo = (res.body as { revisionNo: number }).revisionNo;
      const m = await env!.admin.query<{ zone: string; f: string }>(
        `SELECT price_zone_id::text AS zone, to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS f
           FROM price_zone_memberships WHERE tenant_id = $1 AND store_id = $2 AND state = 'active'`,
        [TENANT_A, s.id],
      );
      expect(m.rows).toEqual([{ zone: ZONE_DEFAULT, f: "2044-01-01" }]);
      const fan = await env!.admin.query<{ store: string }>(`SELECT store_id::text AS store FROM pricing_revision_stores WHERE tenant_id = $1 AND revision_no = $2`, [TENANT_A, revisionNo]);
      expect(fan.rows.map((r) => r.store)).toContain(s.id);
      expect(await stateOf(move.set.header.id)).toBe("rolled_back");

      // A move out of a non-default Zone is undone by a move back into it (the carried head stays).
      await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2046-01-01T00:00:00Z" }] });
      const out = await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_DEFAULT, effectiveFrom: "2047-01-01T00:00:00Z" }] });
      const back = createdRollback(await rollback(out.set.header.id));
      expect(back.items).toEqual([{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2047-01-01T00:00:00.000000Z" }]);
      status(await publish(await approvedSet(back)), 200);
      const after = await env!.admin.query<{ zone: string; f: string; t: string | null }>(
        `SELECT price_zone_id::text AS zone, to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS f,
                to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS t
           FROM price_zone_memberships WHERE tenant_id = $1 AND store_id = $2 AND state = 'active' ORDER BY effective_from`,
        [TENANT_A, s.id],
      );
      expect(after.rows).toEqual([
        { zone: ZONE_DEFAULT, f: "2044-01-01", t: "2046-01-01" },
        { zone: ZONE_NORTH, f: "2046-01-01", t: "2047-01-01" },
        { zone: ZONE_NORTH, f: "2047-01-01", t: null },
      ]);
    } finally {
      await env!.admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [s.id]);
    }
  });

  it("a store_local key restores from a wall-clock instant no Store sees before `from`", async () => {
    if (skip()) return;
    const local = (price: string, from: string) => ({ op: "set_price", scope: { kind: "book" }, products: items([P.local]), price, timeBasis: "store_local", effectiveFrom: from });
    await published({ items: [local("50", "2070-01-01T00:00")] });
    const target = await published({ items: [local("55", "2071-01-01T00:00")] });
    const rb = createdRollback(await rollback(target.set.header.id, { from: "2071-06-01T00:00:00.5Z", reason: "Undo" }));
    expect(rb.items).toHaveLength(1);
    const item = rb.items[0] as { op: string; timeBasis: string; price: string; effectiveFrom: string };
    expect(item).toMatchObject({ op: "set_price", timeBasis: "store_local", price: "50.0000" });
    // The latest wall clock of the tenant's live Stores at `from`, rounded up to the second.
    const latest = await scalar(
      `SELECT to_char(max(date_trunc('second', ('2071-06-01T00:00:00.5Z'::timestamptz AT TIME ZONE timezone)) + interval '1 second'), 'YYYY-MM-DD"T"HH24:MI:SS') AS v
         FROM stores WHERE tenant_id = $1 AND deleted_at IS NULL`,
      [TENANT_A],
    );
    expect(item.effectiveFrom).toBe(latest);
    expect(item.effectiveFrom >= "2071-06-01T00:00:01").toBe(true);
    status(await publish(await approvedSet(rb)), 200);
    expect(await priceAt(P.local, "2072-01-01T00:00:00Z")).toBe("50.0000");
    expect(await priceAt(P.local, "2071-03-01T00:00:00Z")).toBe("55.0000");
    // Review round 1 (m6) and CodeRabbit 4642366494: each Store activates at the shared wall clock
    // in its own zone, never before `from` (UTC exactly at it; New York, west, four hours later).
    const wall = Date.parse(`${item.effectiveFrom}Z`);
    const utc = (ms: number): string => new Date(ms).toISOString();
    expect(await priceAt(P.local, utc(wall - 1000), undefined, STORE_A_X, "UTC")).toBe("55.0000");
    expect(await priceAt(P.local, utc(wall), undefined, STORE_A_X, "UTC")).toBe("50.0000");
    expect(await priceAt(P.local, utc(wall + 4 * 3_600_000 - 1000), undefined, STORE_A_Y, "America/New_York")).toBe("55.0000");
    expect(await priceAt(P.local, utc(wall + 4 * 3_600_000), undefined, STORE_A_Y, "America/New_York")).toBe("50.0000");
  });

  it("rollback_blocked: a later revision superseded the target's rows or priced a key it touched; the later set itself rolls back", async () => {
    if (skip()) return;
    const first = await published({ items: [bookPrice(P.blocked, "70", "2060-01-01T00:00:00Z")] });
    // `second` supersedes every row of `first`: `first` is `superseded`, and its rollback is blocked.
    const second = await published({ items: [bookPrice(P.blocked, "71", "2061-01-01T00:00:00Z")] });
    const sets = await scalar(`SELECT count(*)::text AS v FROM change_sets WHERE tenant_id = $1`, [TENANT_A]);
    expect(await stateOf(first.set.header.id)).toBe("superseded");
    const blocked = await rollback(first.set.header.id);
    refused(blocked, 409, "rollback_blocked");
    expect((blocked.body as { blockingRevisionNos: number[] }).blockingRevisionNos).toEqual([second.revisionNo]);
    const conflict = ajv.compile({ $ref: `${CONTRACT}#/components/responses/RollbackConflict/content/application~1json/schema` });
    expect(conflict(blocked.body)).toBe(true);
    expectValid("RollbackBlocked", blocked.body);
    expect(await scalar(`SELECT count(*)::text AS v FROM change_sets WHERE tenant_id = $1`, [TENANT_A])).toBe(sets);
    // The later set itself rolls back. The earlier one stays blocked even after that rollback is
    // published (CodeRabbit 4642366445): the remedy is a corrective standard set.
    status(await publish(await approvedSet(createdRollback(await rollback(second.set.header.id)))), 200);
    refused(await rollback(first.set.header.id), 409, "rollback_blocked");

    // A later revision that prices an interval the target ended (no row of the target superseded).
    await published({ items: [bookPrice(P.later, "80", "2060-01-01T00:00:00Z")] });
    const end = await published({ items: [{ op: "end_price", scope: { kind: "book" }, products: items([P.later]), ...at("2062-01-01T00:00:00Z") }] });
    const after = await published({ items: [bookPrice(P.later, "81", "2063-01-01T00:00:00Z")] });
    const res = await rollback(end.set.header.id);
    refused(res, 409, "rollback_blocked");
    expect((res.body as { blockingRevisionNos: number[] }).blockingRevisionNos).toEqual([after.revisionNo]);
  });

  it("rollback_blocked at validate; a blocked or superseded target at publish is stale_validation (reason rollback_blocked)", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.stale, "90", "2064-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.stale, "91", "2065-01-01T00:00:00Z")] });
    const rb = createdRollback(await rollback(target.set.header.id));
    const later = await published({ items: [bookPrice(P.stale, "92", "2066-01-01T00:00:00Z")] });
    const res = await send(op(rb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 });
    refused(res, 409, "rollback_blocked");
    expect((res.body as { blockingRevisionNos: number[] }).blockingRevisionNos).toEqual([later.revisionNo]);
    expect(await stateOf(rb.header.id)).toBe("draft");

    // Approved, then its target leaves `published` (outside the API): publish is stale, nothing written.
    const target2 = await published({ items: [bookPrice(P.superseded, "93", "2067-01-01T00:00:00Z")] });
    const rb2 = await approvedSet(createdRollback(await rollback(target2.set.header.id)));
    await env!.admin.query(`UPDATE change_sets SET state = 'superseded' WHERE id = $1`, [target2.set.header.id]);
    const h = await head();
    refused(await publish(rb2), 409, "stale_validation");
    expect(await head()).toBe(h);
    expect(await scalar(`SELECT state || ':' || version AS v FROM change_sets WHERE id = $1`, [rb2.header.id])).toBe("draft:2");
    const stale = await env!.admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE target_id = $1 AND action = 'pricing.change_set.stale'`,
      [rb2.header.id],
    );
    expect(stale.rows).toHaveLength(1);
    expect(stale.rows[0]!.metadata).toMatchObject({ reason: "rollback_blocked" });
    // A superseded target is not rollbackable.
    refused(await rollback(target2.set.header.id), 409, "change_set_invalid_state");
  });

  it("RT-1533: validate answers a blocked or non-published target (rollback_blocked / change_set_invalid_state) before price_book_missing", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.precedence, "95", "2070-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.precedence, "96", "2071-01-01T00:00:00Z")] });
    const blockedRb = createdRollback(await rollback(target.set.header.id));
    const later = await published({ items: [bookPrice(P.precedence, "97", "2072-01-01T00:00:00Z")] });
    const target2 = await published({ items: [bookPrice(P.precedence, "98", "2073-01-01T00:00:00Z")] });
    const notPublishedRb = createdRollback(await rollback(target2.set.header.id));
    await env!.admin.query(`UPDATE change_sets SET state = 'superseded' WHERE id = $1`, [target2.set.header.id]);
    // Positive control: a rollback whose target is fine, on a key nothing touched afterwards.
    await published({ items: [bookPrice(P.precedenceOk, "10", "2075-01-01T00:00:00Z")] });
    const okTarget = await published({ items: [bookPrice(P.precedenceOk, "11", "2076-01-01T00:00:00Z")] });
    const okRb = createdRollback(await rollback(okTarget.set.header.id));

    // v1 has no Book retirement (a trigger refuses it), so the fixture bypasses triggers, as the other tamper helpers do.
    const setRetired = async (retired: boolean): Promise<void> => {
      const c = await env!.admin.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(`UPDATE price_books SET retired_at = ${retired ? "now()" : "NULL"} WHERE id = $1`, [BOOK]);
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK");
        throw err;
      } finally {
        c.release();
      }
    };
    await setRetired(true);
    try {
      // With the retail Book gone, the target's refusal still comes first.
      const blocked = await send(op(blockedRb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 });
      refused(blocked, 409, "rollback_blocked");
      expect((blocked.body as { blockingRevisionNos: number[] }).blockingRevisionNos).toContain(later.revisionNo);
      refused(await send(op(notPublishedRb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 }), 409, "change_set_invalid_state");
      // A fine target reaches the Book check.
      refused(await send(op(okRb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 }), 409, "price_book_missing");
    } finally {
      await setRetired(false);
    }
    for (const rb of [blockedRb, notPublishedRb, okRb]) expect(await stateOf(rb.header.id)).toBe("draft");
  });

  it("refuses a draft target, the legacy import, an absent or foreign id; nothing to restore is 422 change_set_empty", async () => {
    if (skip()) return;
    const draft = await send(CS, SES_OWNER_ALL, { kind: "standard", title: "draft" });
    refused(await rollback((draft.body as ChangeSet).header.id), 409, "change_set_invalid_state");
    refused(await rollback(CS_LEGACY), 409, "change_set_invalid_state");
    refused(await rollback(a("16b5ffff")), 404, "not_found");
    refused(await rollback("not-a-uuid"), 400, "validation_error");
    refused(await rollback(CS_LEGACY, {}), 400, "validation_error");
    refused(await rollback(CS_LEGACY, { reason: "x", from: "2030-01-01" }), 400, "validation_error");
    // The target changed only before `from`: nothing to restore.
    const target = await published({ items: [bookPrice(P.nothing, "10", "2068-01-01T00:00:00Z", "2068-02-01T00:00:00Z")] });
    refused(await rollback(target.set.header.id, { from: "2069-01-01T00:00:00Z", reason: "late" }), 422, "change_set_empty");
  });

  // Owner decision (m2, 2026-11-20): a rollback takes effect from PUBLISH time.
  it("owner decision: a default-from rollback takes effect at publish; the sold window keeps the old price; an explicit past from is 422", async () => {
    if (skip()) return;
    const T0 = "2032-01-01T00:00:00Z";
    const plus = (min: number): string => new Date(Date.parse(T0) + min * 60_000).toISOString();
    const target = await atClock("2029-01-01T00:00:00Z", async () => {
      await published({ items: [bookPrice(P.past, "15", "2030-01-01T00:00:00Z")] });
      return published({ items: [bookPrice(P.past, "16", "2031-01-01T00:00:00Z")] });
    });
    const rb = await atClock(T0, async () => createdRollback(await rollback(target.set.header.id)));
    expect((rb.items[0] as { effectiveFrom: string }).effectiveFrom).toBe("2032-01-01T00:00:00.000000Z");
    const created = await env!.admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE target_id = $1 AND action = 'pricing.change_set.created'`,
      [rb.header.id],
    );
    expect(created.rows[0]!.metadata).toMatchObject({ rollback_from_defaulted: true });
    // Validated five minutes later: the items are regenerated from now (a new draft version).
    const ready = await atClock(plus(5), async () => approvedSet(rb));
    expect(ready.header.version).toBe(2);
    expect((ready.items[0] as { effectiveFrom: string }).effectiveFrom).toBe(`${plus(5).slice(0, 19)}.000000Z`);
    expect(ready.summary).toMatchObject({ blocking: false });
    expect((ready.summary as { findings: Record<string, number> }).findings["past_dated"] ?? 0).toBe(0);
    // Published within the window: the restore starts at about publish time; the sold window keeps 16.
    await atClock(plus(10), async () => status(await publish(ready), 200));
    expect(await priceAt(P.past, plus(4))).toBe("16.0000");
    expect(await priceAt(P.past, plus(6))).toBe("15.0000");
    expect(await priceAt(P.past, "2031-06-01T00:00:00Z")).toBe("16.0000");
    expect(await priceAt(P.past, plus(6), target.revisionNo)).toBe("16.0000");

    // An explicit `from` more than 15 minutes in the past is refused; near-now is accepted.
    const other = await atClock("2029-01-01T00:00:00Z", async () => {
      await published({ items: [bookPrice(P.publish, "25", "2030-01-01T00:00:00Z")] });
      return published({ items: [bookPrice(P.publish, "26", "2031-01-01T00:00:00Z")] });
    });
    await atClock(plus(60), async () => {
      refused(await rollback(other.set.header.id, { from: plus(40), reason: "late" }), 422, "rollback_from_past");
      createdRollback(await rollback(other.set.header.id, { from: plus(50), reason: "near now" }));
    });
  });

  it("owner decision: a rollback published more than 15 minutes after its restore start is stale (rollback_from_past); re-validated, it publishes", async () => {
    if (skip()) return;
    const T0 = "2033-01-01T00:00:00Z";
    const plus = (min: number): string => new Date(Date.parse(T0) + min * 60_000).toISOString();
    const target = await atClock("2029-01-01T00:00:00Z", async () => {
      await published({ items: [bookPrice(P.late, "35", "2030-01-01T00:00:00Z")] });
      return published({ items: [bookPrice(P.late, "36", "2031-01-01T00:00:00Z")] });
    });
    const ready = await atClock(T0, async () => approvedSet(createdRollback(await rollback(target.set.header.id))));
    const h = await head();
    await atClock(plus(20), async () => refused(await publish(ready), 409, "stale_validation"));
    expect(await head()).toBe(h);
    const stale = await env!.admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE target_id = $1 AND action = 'pricing.change_set.stale'`,
      [ready.header.id],
    );
    expect(stale.rows.map((r) => r.metadata["reason"])).toEqual(["rollback_from_past"]);
    // Re-validated at +20 min: regenerated from now, approved again by a second person, published.
    const again = await atClock(plus(20), async () => approvedSet({ ...ready, header: { ...ready.header, version: ready.header.version + 1 } }));
    expect((again.items[0] as { effectiveFrom: string }).effectiveFrom).toBe(`${plus(20).slice(0, 19)}.000000Z`);
    await atClock(plus(21), async () => status(await publish(again), 200));
    expect(await priceAt(P.late, plus(19))).toBe("36.0000");
    expect(await priceAt(P.late, plus(21))).toBe("35.0000");
  });

  it("a rollback publish and a publish of the same key serialize: one wins, the other is stale", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.race, "20", "2080-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.race, "21", "2081-01-01T00:00:00Z")] });
    const rb = await approvedSet(createdRollback(await rollback(target.set.header.id)));
    const other = await approved({ items: [bookPrice(P.race, "22", "2082-01-01T00:00:00Z")] });
    const start = await head();
    const race = await Promise.all([publish(rb), publish(other)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((race.find((r) => r.status === 409)!.body as { error: { code: string } }).error.code).toBe("stale_validation");
    expect(await head()).toBe(start + 1);
  });

  it("m6: a Zone-scope key and a Store-scope key restore per Store; other Stores are unaffected", async () => {
    if (skip()) return;
    const s = await newStore("RBZS", "UTC");
    try {
      await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2099-01-01T00:00:00Z" }] });
      const zone = (price: string, from: string, to?: string) => ({
        op: "set_price",
        scope: { kind: "zone", zoneId: ZONE_NORTH },
        products: items([P.zone]),
        price,
        ...at(from),
        ...(to === undefined ? {} : { effectiveTo: to }),
      });
      await published({ items: [zone("40", "2100-01-01T00:00:00Z")] });
      const zt = await published({ items: [zone("45", "2101-01-01T00:00:00Z", "2102-01-01T00:00:00Z")] });
      const zr = createdRollback(await rollback(zt.set.header.id, { from: "2101-06-01T00:00:00Z", reason: "Undo" }));
      expect(zr.items).toEqual([
        { op: "set_price", scope: { kind: "zone", zoneId: ZONE_NORTH }, products: items([P.zone]), sellUnit: "each", price: "40.0000", timeBasis: "absolute", effectiveFrom: "2101-06-01T00:00:00.000000Z", effectiveTo: "2102-01-01T00:00:00.000000Z" },
      ]);
      status(await publish(await approvedSet(zr)), 200);
      expect(await priceAt(P.zone, "2101-05-31T23:59:59Z", undefined, s.id, "UTC")).toBe("45.0000");
      expect(await priceAt(P.zone, "2101-06-01T00:00:00Z", undefined, s.id, "UTC")).toBe("40.0000");
      expect(await priceAt(P.zone, "2101-06-01T00:00:00Z", undefined, STORE_A_X, "UTC")).toBeNull();

      const storeScope = { kind: "stores", storeIds: [STORE_A_X] };
      const own = (price: string, from: string, to?: string) => ({ op: "set_price", scope: storeScope, products: items([P.store]), price, ...at(from), ...(to === undefined ? {} : { effectiveTo: to }) });
      await published({ items: [own("50", "2104-01-01T00:00:00Z")] });
      const st = await published({ items: [own("55", "2105-01-01T00:00:00Z", "2106-01-01T00:00:00Z")] });
      const sr = createdRollback(await rollback(st.set.header.id, { from: "2105-06-01T00:00:00Z", reason: "Undo" }));
      expect(sr.items).toEqual([
        { op: "set_price", scope: storeScope, products: items([P.store]), sellUnit: "each", price: "50.0000", timeBasis: "absolute", effectiveFrom: "2105-06-01T00:00:00.000000Z", effectiveTo: "2106-01-01T00:00:00.000000Z" },
      ]);
      status(await publish(await approvedSet(sr)), 200);
      expect(await priceAt(P.store, "2105-05-31T23:59:59Z", undefined, STORE_A_X, "UTC")).toBe("55.0000");
      expect(await priceAt(P.store, "2105-06-01T00:00:00Z", undefined, STORE_A_X, "UTC")).toBe("50.0000");
      expect(await priceAt(P.store, "2105-06-01T00:00:00Z", undefined, STORE_A_Y, "America/New_York")).toBeNull();
    } finally {
      await dropStore(s.id);
    }
  });

  it("m1/m6: several events per key; an older set's later row is left alone where avoidable, re-written only behind an open end_price", async () => {
    if (skip()) return;
    // Avoidable: R re-prices part of an older row; a later row of another older set stays its own.
    await published({ items: [bookPrice(P.older, "30", "2130-01-01T00:00:00Z", "2131-01-01T00:00:00Z")] });
    const later = await published({ items: [bookPrice(P.older, "32", "2133-01-01T00:00:00Z")] });
    const r = await published({
      items: [bookPrice(P.older, "31", "2130-06-01T00:00:00Z", "2131-01-01T00:00:00Z"), bookPrice(P.older, "33", "2132-01-01T00:00:00Z", "2132-06-01T00:00:00Z")],
    });
    const undo = createdRollback(await rollback(r.set.header.id));
    expect(undo.items).toEqual([
      { op: "end_price", scope: { kind: "book" }, products: items([P.older]), sellUnit: "each", timeBasis: "absolute", effectiveFrom: "2130-06-01T00:00:00.000000Z" },
      { op: "set_price", scope: { kind: "book" }, products: items([P.older]), sellUnit: "each", price: "30.0000", timeBasis: "absolute", effectiveFrom: "2130-06-01T00:00:00.000000Z", effectiveTo: "2131-01-01T00:00:00.000000Z" },
      { op: "set_price", scope: { kind: "book" }, products: items([P.older]), sellUnit: "each", price: "32.0000", timeBasis: "absolute", effectiveFrom: "2133-01-01T00:00:00.000000Z" },
    ]);
    // R priced [2132-01, 2132-06), empty before it: an open end_price is unavoidable, so the later
    // row is re-written at its own price (known v1 limitation) and its set becomes superseded.
    status(await publish(await approvedSet(undo)), 200);
    expect(await priceAt(P.older, "2130-03-01T00:00:00Z")).toBe("30.0000");
    expect(await priceAt(P.older, "2130-09-01T00:00:00Z")).toBe("30.0000");
    expect(await priceAt(P.older, "2132-03-01T00:00:00Z")).toBeNull();
    expect(await priceAt(P.older, "2134-01-01T00:00:00Z")).toBe("32.0000");
    expect(await stateOf(later.set.header.id)).toBe("superseded");

    // Avoidable: no empty interval priced, so only the differing interval is restored.
    await published({ items: [bookPrice(P.multi, "10", "2110-01-01T00:00:00Z", "2111-01-01T00:00:00Z")] });
    const keep = await published({ items: [bookPrice(P.multi, "12", "2113-01-01T00:00:00Z")] });
    const r2 = await published({
      items: [bookPrice(P.multi, "11", "2110-03-01T00:00:00Z", "2110-06-01T00:00:00Z"), bookPrice(P.multi, "13", "2110-09-01T00:00:00Z", "2111-01-01T00:00:00Z")],
    });
    const undo2 = createdRollback(await rollback(r2.set.header.id));
    expect(undo2.items.map((i) => [(i as { op: string }).op, (i as { effectiveFrom: string }).effectiveFrom, (i as { effectiveTo?: string }).effectiveTo])).toEqual([
      ["set_price", "2110-03-01T00:00:00.000000Z", "2110-06-01T00:00:00.000000Z"],
      ["set_price", "2110-09-01T00:00:00.000000Z", "2111-01-01T00:00:00.000000Z"],
    ]);
    status(await publish(await approvedSet(undo2)), 200);
    for (const [instant, price] of [["2110-02-01", "10.0000"], ["2110-04-01", "10.0000"], ["2110-07-01", "10.0000"], ["2110-10-01", "10.0000"], ["2114-01-01", "12.0000"]] as const) {
      expect({ instant, price: await priceAt(P.multi, `${instant}T00:00:00Z`) }).toEqual({ instant, price });
    }
    expect(await stateOf(keep.set.header.id)).toBe("published");
  });

  it("m1/m6: a membership rollback re-writes only the differing interval (a mid-timeline gap back to the default Zone); a later older membership is left alone", async () => {
    if (skip()) return;
    const s = await newStore("RBMG", "UTC");
    try {
      const m1 = await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2140-01-01T00:00:00Z", effectiveTo: "2141-01-01T00:00:00Z" }] });
      await published({ items: [bookPrice(P.mz, "70", "2139-01-01T00:00:00Z"), { op: "set_price", scope: { kind: "zone", zoneId: ZONE_NORTH }, products: items([P.mz]), price: "77", ...at("2139-01-01T00:00:00Z") }] });
      const m2 = await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2143-01-01T00:00:00Z" }] });
      const r = await published({ items: [{ op: "move_store_zone", storeId: s.id, zoneId: ZONE_NORTH, effectiveFrom: "2141-01-01T00:00:00Z", effectiveTo: "2142-01-01T00:00:00Z" }] });
      expect(await priceAt(P.mz, "2141-06-01T00:00:00Z", undefined, s.id, "UTC")).toBe("77.0000");
      const undo = createdRollback(await rollback(r.set.header.id));
      expect(undo.items).toEqual([
        { op: "move_store_zone", storeId: s.id, zoneId: ZONE_DEFAULT, effectiveFrom: "2141-01-01T00:00:00.000000Z", effectiveTo: "2142-01-01T00:00:00.000000Z" },
      ]);
      status(await publish(await approvedSet(undo)), 200);
      expect(await priceAt(P.mz, "2140-06-01T00:00:00Z", undefined, s.id, "UTC")).toBe("77.0000");
      expect(await priceAt(P.mz, "2140-12-31T23:59:59Z", undefined, s.id, "UTC")).toBe("77.0000");
      expect(await priceAt(P.mz, "2141-01-01T00:00:00Z", undefined, s.id, "UTC")).toBe("70.0000");
      expect(await priceAt(P.mz, "2142-06-01T00:00:00Z", undefined, s.id, "UTC")).toBe("70.0000");
      expect(await priceAt(P.mz, "2143-06-01T00:00:00Z", undefined, s.id, "UTC")).toBe("77.0000");
      expect(await stateOf(m1.set.header.id)).toBe("published");
      expect(await stateOf(m2.set.header.id)).toBe("published");
    } finally {
      await dropStore(s.id);
    }
  });

  it("m3: a key the items cannot express exactly is 422 rollback_unsupported; nothing is written", async () => {
    if (skip()) return;
    const target = await published({ items: [{ op: "set_price", scope: { kind: "book" }, products: items([P.unsup]), price: "60", timeBasis: "store_local", effectiveFrom: "2150-01-01T00:00" }] });
    // A sub-second store_local bound (no item can carry one), written with triggers off.
    const c = await env!.admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(`UPDATE price_events SET effective_from_local = '2150-01-01T00:00:00.5' WHERE tenant_id = $1 AND product_id = $2 AND state = 'active'`, [TENANT_A, P.unsup]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
    const sets = await scalar(`SELECT count(*)::text AS v FROM change_sets WHERE tenant_id = $1`, [TENANT_A]);
    refused(await rollback(target.set.header.id), 422, "rollback_unsupported");
    expect(await scalar(`SELECT count(*)::text AS v FROM change_sets WHERE tenant_id = $1`, [TENANT_A])).toBe(sets);
  });

  it("CodeRabbit 4642366466: a Store added after the draft is reached at validate (no activation before `from`); one added after validate stales publish", async () => {
    if (skip()) return;
    const local = (price: string, from: string) => ({ op: "set_price", scope: { kind: "book" }, products: items([P.tokyo]), price, timeBasis: "store_local", effectiveFrom: from });
    await published({ items: [local("80", "2160-01-01T00:00")] });
    const target = await published({ items: [local("85", "2161-01-01T00:00")] });
    const from = "2161-06-01T00:00:00Z";
    const draft = createdRollback(await rollback(target.set.header.id, { from, reason: "Undo" }));
    const tokyo = await newStore("RBTYO", "Asia/Tokyo");
    try {
      const v = ok(await send(op(draft.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 }));
      // Tokyo is the most eastern live Store now: the items were regenerated against it.
      expect(v.header.version).toBe(2);
      const earliest = await scalar(
        `SELECT to_char(min(effective_from) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS v FROM price_change_set_preview_lines WHERE change_set_id = $1 AND change_set_version = 2`,
        [draft.header.id],
      );
      expect(Date.parse(earliest!)).toBeGreaterThanOrEqual(Date.parse(from));
      expect(await scalar(`SELECT count(*)::text AS v FROM price_change_set_preview_lines WHERE change_set_id = $1 AND change_set_version = 2 AND store_id = $2`, [draft.header.id, tokyo.id])).toBe("1");
    } finally {
      await dropStore(tokyo.id);
    }

    // A Store added after validation makes the set stale at publish (Q-B8).
    await published({ items: [bookPrice(P.added, "90", "2170-01-01T00:00:00Z")] });
    const t2 = await published({ items: [bookPrice(P.added, "91", "2171-01-01T00:00:00Z")] });
    const ready = await approvedSet(createdRollback(await rollback(t2.set.header.id)));
    const added = await newStore("RBADD", "UTC");
    try {
      refused(await publish(ready), 409, "stale_validation");
    } finally {
      await dropStore(added.id);
    }
  });

  it("delta review B-1: a bounded R - 1 promo under an open R price: the rollback ends R's price after the promo (fallback, not R)", async () => {
    if (skip()) return;
    const store = { kind: "stores", storeIds: [STORE_A_X] };
    const own = (price: string, from: string, to?: string) => ({ op: "set_price", scope: store, products: items([P.promo]), price, ...at(from), ...(to === undefined ? {} : { effectiveTo: to }) });
    await published({ items: [bookPrice(P.promo, "10", "2179-01-01T00:00:00Z")] });
    await published({ items: [own("9", "2180-01-01T00:00:00Z", "2180-02-01T00:00:00Z")] });
    const r = await published({ items: [own("11", "2180-01-15T00:00:00Z")] });
    expect(await priceAt(P.promo, "2180-02-05T00:00:00Z")).toBe("11.0000");
    const undo = createdRollback(await rollback(r.set.header.id, { from: "2180-01-20T00:00:00Z", reason: "Undo" }));
    expect(undo.items).toEqual([
      { op: "end_price", scope: store, products: items([P.promo]), sellUnit: "each", timeBasis: "absolute", effectiveFrom: "2180-01-20T00:00:00.000000Z" },
      { op: "set_price", scope: store, products: items([P.promo]), sellUnit: "each", price: "9.0000", timeBasis: "absolute", effectiveFrom: "2180-01-20T00:00:00.000000Z", effectiveTo: "2180-02-01T00:00:00.000000Z" },
    ]);
    status(await publish(await approvedSet(undo)), 200);
    expect(await priceAt(P.promo, "2180-01-10T00:00:00Z", undefined, STORE_A_X, "UTC")).toBe("9.0000");
    expect(await priceAt(P.promo, "2180-01-18T00:00:00Z", undefined, STORE_A_X, "UTC")).toBe("11.0000");
    expect(await priceAt(P.promo, "2180-01-25T00:00:00Z", undefined, STORE_A_X, "UTC")).toBe("9.0000");
    // After the promo: the Book fallback, NOT R's 11.
    expect(await priceAt(P.promo, "2180-02-05T00:00:00Z", undefined, STORE_A_X, "UTC")).toBe("10.0000");
    for (const at2 of ["2180-01-18T00:00:00Z", "2180-02-05T00:00:00Z"]) {
      expect(await priceAt(P.promo, at2, undefined, STORE_A_Y, "America/New_York")).toBe("10.0000");
    }
  });

  /** Deletes a set's audit rows with triggers bypassed (audit rows are append-only for every role). */
  async function deleteAuditRowsOf(setId: string): Promise<void> {
    const c = await env!.admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(`DELETE FROM audit_events WHERE target_id = $1`, [setId]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  }

  const columnsOf = async (id: string): Promise<{ from: string | null; defaulted: boolean | null }> => {
    const r = await env!.admin.query<{ from: string | null; defaulted: boolean | null }>(
      `SELECT to_char(rollback_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "from", rollback_from_defaulted AS defaulted FROM change_sets WHERE id = $1`,
      [id],
    );
    return r.rows[0]!;
  };

  it("RT-1532: create stores the requested start in the set's own columns (explicit, and defaulted to the creation instant)", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.columnsExplicit, "20", "2187-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.columnsExplicit, "21", "2188-01-01T00:00:00Z")] });
    const explicit = createdRollback(await rollback(target.set.header.id, { from: "2188-06-01T00:00:00Z", reason: "Undo" }));
    expect(await columnsOf(explicit.header.id)).toEqual({ from: "2188-06-01T00:00:00.000000Z", defaulted: false });
    // A cancelled rollback frees the target; the next one omits `from`: both columns still set, defaulted = true.
    status(await send(op(explicit.header.id, "cancel"), SES_OWNER_ALL, { expectedVersion: explicit.header.version }), 200);
    const defaulted = createdRollback(await rollback(target.set.header.id));
    expect(await columnsOf(defaulted.header.id)).toEqual({ from: `${PINNED.slice(0, 19)}.000000Z`, defaulted: true });
    // The audit row keeps recording the same facts (provenance); nothing reads them back for validate.
    const created = await env!.admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE target_id = $1 AND action = 'pricing.change_set.created'`,
      [explicit.header.id],
    );
    expect(created.rows[0]!.metadata).toMatchObject({ rollback_from: "2188-06-01T00:00:00Z", rollback_from_defaulted: false });
  });

  it("RT-1532: validate reads an explicit `from` from the columns; with the created audit row deleted it still validates from `from`", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.missing, "20", "2185-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.missing, "21", "2186-01-01T00:00:00Z")] });
    const rb = createdRollback(await rollback(target.set.header.id, { from: "2186-06-01T00:00:00Z", reason: "Undo" }));
    await deleteAuditRowsOf(rb.header.id);
    expect(await scalar(`SELECT count(*)::text AS v FROM audit_events WHERE target_id = $1`, [rb.header.id])).toBe("0");
    const v = ok(await send(op(rb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 }));
    expect(v.header.state).toBe("validated");
    expect(v.header.version).toBe(1);
    expect((v.items[0] as { effectiveFrom: string }).effectiveFrom).toBe("2186-06-01T00:00:00.000000Z");
  });

  it("RT-1532: a defaulted `from` validates from now (max(created start, now)) with the created audit row deleted", async () => {
    if (skip()) return;
    const T0 = "2034-01-01T00:00:00Z";
    const plus = (min: number): string => new Date(Date.parse(T0) + min * 60_000).toISOString();
    const target = await atClock("2029-01-01T00:00:00Z", async () => {
      await published({ items: [bookPrice(P.columnsDefaulted, "30", "2030-01-01T00:00:00Z")] });
      return published({ items: [bookPrice(P.columnsDefaulted, "31", "2031-01-01T00:00:00Z")] });
    });
    const rb = await atClock(T0, async () => createdRollback(await rollback(target.set.header.id)));
    expect(await columnsOf(rb.header.id)).toEqual({ from: `${T0.slice(0, 19)}.000000Z`, defaulted: true });
    await deleteAuditRowsOf(rb.header.id);
    // Validated 5 minutes later: regenerated from now (a new draft version), exactly as with the audit row present.
    const v = await atClock(plus(5), async () => ok(await send(op(rb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 })));
    expect(v.header.version).toBe(2);
    expect((v.items[0] as { effectiveFrom: string }).effectiveFrom).toBe(`${plus(5).slice(0, 19)}.000000Z`);
  });

  it("RT-1532 fail closed: a rollback set whose columns are NULL (created before 0127, never backfilled) refuses validate", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.columnsNull, "20", "2189-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.columnsNull, "21", "2190-01-01T00:00:00Z")] });
    const rb = createdRollback(await rollback(target.set.header.id, { from: "2190-06-01T00:00:00Z", reason: "Undo" }));
    // The 0127 guard makes the pair immutable once set, so the fixture bypasses triggers (a set created before 0127).
    const c = await env!.admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(`UPDATE change_sets SET rollback_from = NULL, rollback_from_defaulted = NULL WHERE id = $1`, [rb.header.id]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
    const res = await send(op(rb.header.id, "validate"), SES_OWNER_ALL, { expectedVersion: 1 });
    refused(res, 409, "change_set_invalid_state");
    expect((res.body as { error: { message: string } }).error.message).toMatch(/start time is unavailable/);
    expect(await scalar(`SELECT state || ':' || version AS v FROM change_sets WHERE id = $1`, [rb.header.id])).toBe("draft:1");
  });

  it("CodeRabbit 4642497268: the publish guard refuses an activation before `from` or a target Store with no preview row (rollback_store_population_changed)", async () => {
    if (skip()) return;
    const store = { kind: "stores", storeIds: [STORE_A_X] };
    const own = (price: string, from: string) => ({ op: "set_price", scope: store, products: items([P.guard]), price, ...at(from) });
    await published({ items: [own("30", "2190-01-01T00:00:00Z")] });
    const target = await published({ items: [own("31", "2191-01-01T00:00:00Z")] });
    // (a) A preview row moved to before the stored `from` (but inside the 15-minute window).
    const a1 = await approvedSet(createdRollback(await rollback(target.set.header.id, { from: PINNED, reason: "Undo" })));
    const early = new Date(Date.parse(PINNED) - 5 * 60_000).toISOString();
    const tamper = async (sql: string, params: unknown[]): Promise<void> => {
      const c = await env!.admin.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(sql, params);
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK");
        throw err;
      } finally {
        c.release();
      }
    };
    const reasons = async (id: string): Promise<unknown[]> =>
      (await env!.admin.query<{ metadata: Record<string, unknown> }>(`SELECT metadata FROM audit_events WHERE target_id = $1 AND action = 'pricing.change_set.stale' ORDER BY occurred_at, id`, [id])).rows.map((r) => r.metadata["reason"]);
    // The line itself starts at its own instant; only the stored preview row is moved earlier.
    const line = await scalar(`SELECT min(effective_from)::text AS v FROM price_change_set_preview_lines WHERE change_set_id = $1`, [a1.header.id]);
    expect(line).not.toBeNull();
    await tamper(`UPDATE price_change_set_preview_lines SET effective_from = $2 WHERE change_set_id = $1`, [a1.header.id, early]);
    const h = await head();
    refused(await publish(a1), 409, "stale_validation");
    expect(await head()).toBe(h);
    expect(await reasons(a1.header.id)).toEqual(["rollback_store_population_changed"]);

    // (b) A Store of the stored target population without a preview row.
    await send(op(a1.header.id, "cancel"), SES_OWNER_ALL, { expectedVersion: 2 });
    const b1 = await approvedSet(createdRollback(await rollback(target.set.header.id, { from: PINNED, reason: "Undo" })));
    await tamper(
      `UPDATE price_change_set_validations SET target_stores = target_stores || jsonb_build_array(jsonb_build_object('storeId', $2::text, 'timezone', 'UTC'))
        WHERE change_set_id = $1`,
      [b1.header.id, STORE_A_Y],
    );
    refused(await publish(b1), 409, "stale_validation");
    expect(await reasons(b1.header.id)).toEqual(["rollback_store_population_changed"]);
  });

  it("CodeRabbit 4642497268: a Store inserted after validate without the lifecycle API makes publish stale", async () => {
    if (skip()) return;
    await published({ items: [bookPrice(P.direct, "40", "2195-01-01T00:00:00Z")] });
    const target = await published({ items: [bookPrice(P.direct, "41", "2196-01-01T00:00:00Z")] });
    const ready = await approvedSet(createdRollback(await rollback(target.set.header.id)));
    const storeId = a("16b5e5f1");
    await env!.admin.query(`INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES ($1, $2, 'RBDIRECT', 'RT-1484 direct', 'Asia/Tokyo')`, [storeId, TENANT_A]);
    try {
      const h = await head();
      refused(await publish(ready), 409, "stale_validation");
      expect(await head()).toBe(h);
    } finally {
      await dropStore(storeId);
    }
  });

  it("the authoring gate, roles and two-tenant RLS (HTTP and direct SQL under a mismatched GUC)", async () => {
    if (skip()) return;
    const target = await published({ items: [bookPrice(P.gate, "40", "2090-01-01T00:00:00Z")] });
    refused(await rollback(target.set.header.id, { reason: "x" }, SES_MANAGER), 404, "not_found");
    refused(await rollback(target.set.header.id, { reason: "x" }, SES_OWNER_B), 404, "not_found");
    await setAuthority(TENANT_A, "legacy");
    try {
      refused(await rollback(target.set.header.id), 409, "pricing_authority_legacy");
    } finally {
      await setAuthority(TENANT_A, "pricing");
    }
    const rb = createdRollback(await rollback(target.set.header.id));
    // Direct SQL as the NOBYPASSRLS app role under tenant B's GUC: A's sets are invisible, and a
    // rollback set for A is refused.
    const c = await env!.app.connect();
    let failure: Error | undefined;
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_tenant', $1, true), set_config('app.is_platform_admin', 'false', true)`, [TENANT_B]);
      const seen = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM change_sets WHERE id = ANY($1::uuid[])`, [[rb.header.id, target.set.header.id]]);
      expect(seen.rows[0]!.n).toBe(0);
      const upd = await c.query(`UPDATE change_sets SET state = 'rolled_back' WHERE id = $1`, [target.set.header.id]);
      expect(upd.rowCount).toBe(0);
      await c.query("SAVEPOINT w");
      await expect(
        c.query(
          `INSERT INTO change_sets (id, tenant_id, domain, kind, title, reason, rolls_back_change_set_id, created_by_user_id, correlation_id)
           VALUES (gen_random_uuid(), $1, 'pricing', 'rollback', 'x', 'x', $2, $3, gen_random_uuid())`,
          [TENANT_A, target.set.header.id, ACTOR],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await c.query("ROLLBACK TO SAVEPOINT w");
    } finally {
      try {
        await c.query("ROLLBACK");
      } catch (err) {
        failure = err as Error;
      }
      c.release(failure);
    }
    // Under its own tenant the rollback still publishes.
    status(await publish(await approvedSet(rb)), 200);
    expect(await stateOf(target.set.header.id)).toBe("rolled_back");
  });
});
