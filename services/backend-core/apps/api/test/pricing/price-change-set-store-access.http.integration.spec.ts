/**
 * RTV-96 — a Price Change Set follows the caller's store access (RT-131: a role never widens a
 * membership), over HTTP against real Postgres with the real module graph; only cookie
 * authentication is faked.
 *
 * The rule: a caller whose membership names specific stores works only on a set whose every target
 * is one of those stores. A Book or Zone item, another store, a set with no items by someone else,
 * the legacy import, and a rollback of a wider set are the 404 of an absent id. All-store owners
 * and tenant_admins, and the second-person approval, are unchanged.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication, Provider } from "@nestjs/common";
import { APP_INTERCEPTOR, Reflector } from "@nestjs/core";
import { IdempotencyKeyStore } from "@data-pulse-2/shared";
import request from "supertest";

import { IDEMPOTENCY_KEY_STORE, IdempotencyInterceptor } from "../../src/idempotency/idempotency.interceptor";
import { INFLIGHT_REDIS, InProgressMarker } from "../../src/idempotency/in-progress-marker";
import { PriceChangeSetsModule } from "../../src/pricing/change-sets/price-change-sets.module";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { PRODUCT_A_ACTIVE, STORE_A_X, STORE_A_Y, TENANT_A } from "../catalog/__support__/isolation-harness";
import {
  bootScopedApp,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
  SES_OWNER_ALL_ACTIVE,
  SES_OWNER_SPEC,
} from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { seedConsoleSalesFixture } from "../console-sales/__support__/console-sales-fixture";
import { seedAllStorePeople, SES_ADMIN_ALL } from "./__support__/all-store-people";

const CS = "/api/v1/pricing/change-sets";
const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ABSENT = id("96ffff");
const ACTOR = id("96e2");
const BOOK = id("96b0");
const ZONE_DEFAULT = id("96d0");
const ZONE_NORTH = id("96d1");
const LEGACY = id("96c1");
const PRODUCTS = Array.from({ length: 12 }, (_, i) => id(`96f${(i + 1).toString(16).padStart(2, "0")}`));

interface ChangeSet {
  readonly header: { id: string; state: string; version: number; title: string; previewHash: string | null };
  readonly items: Record<string, unknown>[];
}

const products = (...productIds: string[]) => ({ kind: "items", productIds });
const price = (scope: object, product: string, from = "2031-01-01T00:00:00Z") => ({
  op: "set_price",
  scope,
  products: products(product),
  price: "10",
  timeBasis: "absolute",
  effectiveFrom: from,
});
const stores = (...storeIds: string[]) => ({ kind: "stores", storeIds });
const move = (storeId: string) => ({ op: "move_store_zone", storeId, zoneId: ZONE_NORTH, effectiveFrom: "2031-01-01T00:00:00Z" });

/** Item lists that reach beyond STORE_A_X, the one store of the limited callers. */
const WIDER: ReadonlyArray<readonly [string, object[]]> = [
  ["another store", [price(stores(STORE_A_Y), PRODUCT_A_ACTIVE)]],
  ["an own and another store in one item", [price(stores(STORE_A_X, STORE_A_Y), PRODUCT_A_ACTIVE)]],
  ["an own store, then another store", [price(stores(STORE_A_X), PRODUCT_A_ACTIVE), price(stores(STORE_A_Y), PRODUCT_A_ACTIVE)]],
  ["the whole Book", [price({ kind: "book" }, PRODUCT_A_ACTIVE)]],
  ["a Zone", [price({ kind: "zone", zoneId: ZONE_NORTH }, PRODUCT_A_ACTIVE)]],
  ["another store's Zone move", [move(STORE_A_Y)]],
  [
    "another store's override reset",
    [{ op: "reset_store_override", scope: stores(STORE_A_Y), products: products(PRODUCT_A_ACTIVE), timeBasis: "absolute", effectiveFrom: "2031-01-01T00:00:00Z" }],
  ],
  ["a store that does not exist", [price(stores(ABSENT), PRODUCT_A_ACTIVE)]],
];

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let seq = 0;

class FakeRedis {
  private readonly s = new Map<string, string>();
  async get(k: string): Promise<string | null> {
    return this.s.get(k) ?? null;
  }
  async set(k: string, v: string): Promise<unknown> {
    this.s.set(k, v);
    return "OK";
  }
}

async function seedPricing(): Promise<void> {
  const admin = env!.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv96-actor@example.test')`, [ACTOR]);
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     SELECT p, $2, 'RTV-96 ' || p, 'standard', $3, $3 FROM unnest($1::uuid[]) AS p`,
    [PRODUCTS, TENANT_A, ACTOR],
  );
  await admin.query(
    `INSERT INTO tenant_pricing_authority (tenant_id, authority) VALUES ($1, 'pricing')
     ON CONFLICT (tenant_id) DO UPDATE SET authority = EXCLUDED.authority`,
    [TENANT_A],
  );
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', $3, $1)`,
      [BOOK, TENANT_A, ACTOR],
    );
    await c.query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, $3, 'DEFAULT', 'Default', true, $4, $1), ($5, $2, $3, 'NORTH', 'North', false, $4, $5)`,
      [ZONE_DEFAULT, TENANT_A, BOOK, ACTOR, ZONE_NORTH],
    );
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, created_by_user_id, correlation_id,
                                published_by_user_id, published_at)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'legacy', 'published', 1, $3, $1, $3, now())`,
      [LEGACY, TENANT_A, ACTOR],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
       VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $2)`,
      [TENANT_A, LEGACY, ACTOR],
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
  env = await startPgEnvOrSkip("RTV-96 change set store access");
  if (env === null) return;
  await seedConsoleSalesFixture(env);
  await seedAllStorePeople(env.admin);
  await seedPricing();
  const redis = new FakeRedis();
  const marker = { trySet: async () => true, del: async () => undefined } as unknown as InProgressMarker;
  const store = new IdempotencyKeyStore({
    redis,
    pgWriter: { async insert(): Promise<void> {} },
    pgReader: { async find(): Promise<null> { return null; } },
    defaultTtlMs: 60_000,
  });
  const providers: Provider[] = [
    { provide: IDEMPOTENCY_KEY_STORE, useValue: store },
    { provide: INFLIGHT_REDIS, useValue: redis },
    { provide: InProgressMarker, useValue: marker },
    { provide: APP_INTERCEPTOR, useValue: new IdempotencyInterceptor(new Reflector(), store, marker) },
  ];
  app = await bootScopedApp(env, PriceChangeSetsModule, undefined, { authLookupPool: env.admin, providers });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

const maybe = (name: string, run: () => Promise<void>): void =>
  it(name, async () => {
    if (env !== null) await run();
  });

const read = (path: string, session: string): request.Test => request(app!.getHttpServer()).get(path).set("x-test-session", session);

function write(method: "post" | "patch", path: string, session: string, body: object): request.Test {
  seq += 1;
  return request(app!.getHttpServer())
    [method](path)
    .set("Origin", "http://127.0.0.1")
    .set("Idempotency-Key", `rtv96-key-${String(seq).padStart(8, "0")}-${Date.now()}`)
    .set("x-test-session", session)
    .send(body);
}

function ok<T = ChangeSet>(res: request.Response, status = 200): T {
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}

/** The refusal of an absent id, word for word: an out-of-reach set is not disclosed. */
function notFound(res: request.Response): void {
  if (res.status !== 404) throw new Error(`expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  expect((res.body as { error: object }).error).toMatchObject({ code: "not_found", message: "Not Found" });
}

const create = async (session: string, items: object[], extra: object = {}): Promise<ChangeSet> =>
  ok(await write("post", CS, session, { kind: "standard", title: "RTV-96", items, ...extra }), 201);

const act = (set: ChangeSet, action: string, session: string, body: object = {}): request.Test =>
  write("post", `${CS}/${set.header.id}/${action}`, session, { expectedVersion: set.header.version, ...body });

const approval = (set: ChangeSet) => ({ previewHash: set.header.previewHash, acknowledgedFindings: ["replaces", "invalidates_dependent"] });

type Stage = "draft" | "validated" | "pending_approval" | "approved" | "published";

/** A set brought to `stage` by `author`, approved by `approver`. */
async function at(stage: Stage, items: object[], author = SES_OWNER_ALL, approver = SES_ADMIN_ALL, extra: object = {}): Promise<ChangeSet> {
  let set = await create(author, items, extra);
  if (stage === "draft") return set;
  set = ok(await act(set, "validate", author));
  if (stage === "validated") return set;
  set = ok(await act(set, "submit", author, { acknowledgedFindings: ["replaces", "invalidates_dependent"] }));
  if (stage === "pending_approval") return set;
  set = ok(await act(set, "approve", approver, approval(set)));
  if (stage === "approved") return set;
  return ok<{ changeSet: ChangeSet }>(await act(set, "publish", author)).changeSet;
}

async function listed(session: string, query = ""): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | null = null;
  do {
    const next: string = cursor === null ? "" : `&cursor=${cursor}`;
    const page: { items: { id: string }[]; nextCursor: string | null } = ok(await read(`${CS}?page_size=2${query}${next}`, session));
    out.push(...page.items.map((h) => h.id));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return out;
}

/** Every stored fact about the tenant's sets that a refused call must leave alone. */
async function stored(): Promise<unknown> {
  const r = await env!.admin.query(
    `SELECT (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM change_sets c WHERE c.tenant_id = $1) AS sets,
            (SELECT count(*)::int FROM price_change_set_item_lists WHERE tenant_id = $1) AS lists,
            (SELECT count(*)::int FROM pricing_revisions WHERE tenant_id = $1) AS revisions,
            (SELECT count(*)::int FROM audit_events WHERE tenant_id = $1 AND action LIKE 'pricing.change_set.%') AS audits`,
    [TENANT_A],
  );
  return r.rows[0];
}

describe("RTV-96 a Price Change Set follows the caller's store access", () => {
  describe.each([
    ["owner", SES_OWNER_SPEC],
    ["tenant_admin", SES_ADMIN_SPEC],
  ])("a %s limited to one store", (_role, limited) => {
    describe.each(WIDER)("a set with %s", (_name, items) => {
      maybe("is not created, and nothing is written", async () => {
        const before = await stored();
        notFound(await write("post", CS, limited, { kind: "standard", title: "Wider", items }));
        notFound(await write("post", CS, limited, { kind: "emergency", reason: "Now", title: "Wider", items }));
        expect(await stored()).toEqual(before);
      });

      maybe("is not read, listed, edited or cancelled, whatever version is sent", async () => {
        const set = await create(SES_OWNER_ALL, items);
        const before = await stored();
        const path = `${CS}/${set.header.id}`;
        notFound(await read(path, limited));
        notFound(await read(`${path}/preview`, limited));
        expect(await listed(limited)).not.toContain(set.header.id);
        for (const expectedVersion of [1, 9]) {
          notFound(await write("patch", path, limited, { expectedVersion, title: "Mine" }));
          notFound(await write("patch", path, limited, { expectedVersion, items: [price(stores(STORE_A_X), PRODUCT_A_ACTIVE)] }));
          notFound(await write("post", `${path}/validate`, limited, { expectedVersion }));
          notFound(await write("post", `${path}/cancel`, limited, { expectedVersion }));
        }
        expect(await stored()).toEqual(before);
      });
    });
  });

  maybe("a wider set is not previewed, submitted, approved, rejected, published, cancelled or rolled back", async () => {
    const wide = (product: string) => [price(stores(STORE_A_X, STORE_A_Y), product)];
    const validated = await at("validated", wide(PRODUCTS[0]!));
    const pending = await at("pending_approval", wide(PRODUCTS[1]!));
    const approved = await at("approved", wide(PRODUCTS[2]!));
    const published = await at("published", wide(PRODUCTS[3]!));
    const before = await stored();
    for (const limited of [SES_OWNER_SPEC, SES_ADMIN_SPEC]) {
      notFound(await read(`${CS}/${validated.header.id}/preview`, limited));
      notFound(await act(validated, "submit", limited));
      notFound(await act(pending, "approve", limited, approval(pending)));
      notFound(await act(pending, "reject", limited, { reason: "No" }));
      notFound(await act(approved, "publish", limited));
      for (const set of [validated, pending, approved]) notFound(await act(set, "cancel", limited));
      notFound(await write("post", `${CS}/${published.header.id}/rollback`, limited, { reason: "Undo" }));
      const seen = await listed(limited);
      for (const set of [validated, pending, approved, published]) expect(seen).not.toContain(set.header.id);
    }
    expect(await stored()).toEqual(before);
    // The all-store admin still does each of them.
    ok(await act(pending, "approve", SES_ADMIN_ALL, approval(pending)));
    ok(await act(approved, "publish", SES_ADMIN_ALL));
    ok(await write("post", `${CS}/${published.header.id}/rollback`, SES_ADMIN_ALL, { reason: "Undo" }), 201);
  });

  maybe("two callers of one store run a set of that store from draft to publish and roll it back", async () => {
    const own = (product: string) => [price(stores(STORE_A_X), product)];
    const draft = await create(SES_ADMIN_SPEC, own(PRODUCTS[4]!));
    const edited = ok(
      await write("patch", `${CS}/${draft.header.id}`, SES_OWNER_SPEC, {
        expectedVersion: 1,
        // The id's case does not matter.
        items: [price(stores(STORE_A_X.toUpperCase()), PRODUCTS[4]!), move(STORE_A_X)],
      }),
    );
    const validated = ok(await act(edited, "validate", SES_ADMIN_SPEC));
    ok(await read(`${CS}/${draft.header.id}/preview`, SES_OWNER_SPEC));
    expect(await listed(SES_OWNER_SPEC, "&state=validated")).toContain(draft.header.id);
    const pending = ok(await act(validated, "submit", SES_ADMIN_SPEC));

    // The second-person rule is unchanged: the author never approves.
    expect((await act(pending, "approve", SES_ADMIN_SPEC, approval(pending))).status).toBe(403);
    const rejected = ok(await act(pending, "reject", SES_OWNER_SPEC, { reason: "Again" }));
    const again = ok(await act(ok(await act(rejected, "validate", SES_ADMIN_SPEC)), "submit", SES_ADMIN_SPEC));
    const approved = ok(await act(again, "approve", SES_OWNER_SPEC, approval(again)));
    const { changeSet } = ok<{ changeSet: ChangeSet }>(await act(approved, "publish", SES_ADMIN_SPEC));
    expect(changeSet.header.state).toBe("published");

    const rollback = ok(await write("post", `${CS}/${draft.header.id}/rollback`, SES_ADMIN_SPEC, { reason: "Undo" }), 201);
    const undo = ok(await act(rollback, "validate", SES_ADMIN_SPEC));
    ok(await act(undo, "cancel", SES_OWNER_SPEC));
  });

  maybe("an own set cannot be widened; the edit leaves it as it was", async () => {
    const set = await create(SES_ADMIN_SPEC, [price(stores(STORE_A_X), PRODUCT_A_ACTIVE)]);
    const before = await stored();
    for (const [, items] of WIDER) notFound(await write("patch", `${CS}/${set.header.id}`, SES_ADMIN_SPEC, { expectedVersion: 1, items }));
    expect(await stored()).toEqual(before);
    // Once an all-store owner widens it, its author no longer reaches it.
    ok(await write("patch", `${CS}/${set.header.id}`, SES_OWNER_ALL, { expectedVersion: 1, items: WIDER[1]![1] }));
    notFound(await read(`${CS}/${set.header.id}`, SES_ADMIN_SPEC));
  });

  maybe("a call that waited for another edit is judged on the items that edit left", async () => {
    const set = await create(SES_OWNER_ALL, [price(stores(STORE_A_X), PRODUCT_A_ACTIVE)]);
    const other = await env!.admin.connect();
    try {
      const pid = (await other.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0]!.pid;
      await other.query("BEGIN");
      await other.query(`UPDATE change_sets SET version = 2 WHERE id = $1`, [set.header.id]);
      await other.query(
        `INSERT INTO price_change_set_item_lists (tenant_id, change_set_id, change_set_version, item_count, created_by_user_id, correlation_id)
         VALUES ($1, $2, 2, 1, $3, $2)`,
        [TENANT_A, set.header.id, ACTOR],
      );
      await other.query(
        `INSERT INTO price_change_set_items (tenant_id, change_set_id, change_set_version, position, op, item, created_by_user_id, correlation_id)
         VALUES ($1, $2, 2, 1, 'set_price', $3::jsonb, $4, $2)`,
        [TENANT_A, set.header.id, JSON.stringify(price({ kind: "book" }, PRODUCT_A_ACTIVE)), ACTOR],
      );
      const waiting = write("post", `${CS}/${set.header.id}/cancel`, SES_ADMIN_SPEC, { expectedVersion: 2 }).then((res) => res);
      // The cancel must be waiting on this edit's row lock before the edit commits.
      const deadline = Date.now() + 10_000;
      for (;;) {
        const r = await env!.admin.query(`SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`, [pid]);
        if (r.rows.length > 0) break;
        if (Date.now() > deadline) throw new Error("the cancel never waited on the edit's lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await other.query("COMMIT");
      notFound(await waiting);
    } finally {
      other.release();
    }
    expect(ok(await read(`${CS}/${set.header.id}`, SES_OWNER_ALL)).header.state).toBe("draft");
  });

  maybe("a set with no items is reached by its author and all-store callers only", async () => {
    const mine = await create(SES_ADMIN_SPEC, []);
    ok(await read(`${CS}/${mine.header.id}`, SES_ADMIN_SPEC));
    ok(await read(`${CS}/${mine.header.id}`, SES_OWNER_ALL));
    notFound(await read(`${CS}/${mine.header.id}`, SES_OWNER_SPEC));
    notFound(await act(mine, "cancel", SES_OWNER_SPEC));
    ok(await act(mine, "cancel", SES_ADMIN_SPEC));
  });

  maybe("a rollback of a wider set is out of reach even when what it restores is one own store", async () => {
    // The other store's price had already ended, so undoing the set touches STORE_A_X alone.
    const target = await at(
      "published",
      [
        price(stores(STORE_A_X), PRODUCTS[5]!),
        { ...price(stores(STORE_A_Y), PRODUCTS[5]!, "2025-01-01T00:00:00Z"), effectiveTo: "2025-02-01T00:00:00Z" },
      ],
      SES_OWNER_ALL,
      SES_ADMIN_ALL,
      { kind: "emergency", reason: "Past price" },
    );
    const rollback = ok(await write("post", `${CS}/${target.header.id}/rollback`, SES_OWNER_ALL, { reason: "Undo" }), 201);
    const named = rollback.items.flatMap((i) => (i["scope"] as { storeIds: string[] }).storeIds);
    expect(new Set(named)).toEqual(new Set([STORE_A_X]));
    notFound(await read(`${CS}/${rollback.header.id}`, SES_ADMIN_SPEC));
    notFound(await act(rollback, "validate", SES_ADMIN_SPEC));
    notFound(await act(rollback, "cancel", SES_ADMIN_SPEC));
  });

  maybe("the legacy import is out of reach, and an all-store caller sees every set, an active store or not", async () => {
    notFound(await read(`${CS}/${LEGACY}`, SES_ADMIN_SPEC));
    expect(await listed(SES_ADMIN_SPEC)).not.toContain(LEGACY);
    const total = (await env!.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM change_sets WHERE tenant_id = $1`, [TENANT_A])).rows[0]!.n;
    for (const session of [SES_OWNER_ALL, SES_OWNER_ALL_ACTIVE, SES_ADMIN_ALL]) expect(await listed(session)).toHaveLength(total);
  });
});
