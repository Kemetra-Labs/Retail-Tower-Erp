/**
 * RTV-124 — `consoleSetProductDefaultPrice` over HTTP against real Postgres (Testcontainers, every migration, the
 * NOBYPASSRLS `app_test` pool) and the real module graph; only cookie authentication is faked (a header names the
 * session).
 *
 * What this proves:
 *   - an owner, a tenant_admin with access to every store and a platform admin only; a wrong role, a caller limited to some stores and another
 *     tenant's product are the identical 404;
 *   - a first and a changed price reach the POS snapshot and delta, and a store with its own price keeps it;
 *   - the price is exact and above zero, and never brings in a second currency;
 *   - `stale_write`, `product_retired`, and `pricing_authority_not_legacy` outside `legacy` pricing, a race with a
 *     cutover included;
 *   - one audit row per accepted change, committed or rolled back with it, and never a `price_history` row.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import request from "supertest";

import { isSellablePrice, setDefaultPriceIn } from "../../../src/catalog/console-catalog/console-catalog.price";
import { ConsoleCatalogModule } from "../../../src/catalog/console-catalog/console-catalog.module";
import { ReadDownService } from "../../../src/catalog/read-down/read-down.service";
import { PricingSellPathAdapter } from "../../../src/pricing/pricing-sell-path.adapter";
import { seedPlatformAdminSession } from "../../_helpers/platform-admin-session";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { SES_MANAGER, SES_STAFF } from "../../console-sales/__support__/console-sales-fixture";
import { STORE_A_X, STORE_A_Y, TENANT_A, TENANT_B } from "../__support__/isolation-harness";
import {
  bootScopedApp,
  NON_EXISTENT,
  registerTestSession,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
  SES_OWNER_SPEC,
} from "../erpnext-reconciliation/__support__/read-store-scope";
import { P_B, seedConsoleCatalogFixture } from "./__support__/console-catalog-fixture";

const ACTOR = "0a000000-0000-7000-8000-000000124e01";
const USER_ADMIN_ALL = "0a000000-0000-7000-8000-000000124e02";
const SES_ADMIN_ALL = "0a000000-0000-7000-8000-000000124e03";
const USER_PLATFORM = "0a000000-0000-7000-8000-000000124e04";
const SES_PLATFORM = "0a000000-0000-7000-8000-000000124e05";
const NOT_FOUND = { code: "not_found", message: "Not Found" };
const pricePath = (productId: string): string => `/api/v1/catalog/products/${productId}/default-price`;
const egp = (amount: string) => ({ amount, currencyCode: "EGP" });

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;
let seq = 0;

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    dockerSkipped = true;
    return;
  }
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleCatalogFixture(env);
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv124-actor@example.test')`, [ACTOR]);
  await seedPlatformAdminSession(env.admin, {
    userId: USER_PLATFORM,
    sessionId: SES_PLATFORM,
    email: "rtv124-platform@example.test",
    tenantId: TENANT_A,
  });
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv124-admin-all@example.test')`, [USER_ADMIN_ALL]);
  await env.admin.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
     SELECT gen_random_uuid(), tenant_id, $1, id, 'all' FROM roles WHERE tenant_id = $2 AND code = 'tenant_admin'`,
    [USER_ADMIN_ALL, TENANT_A],
  );
  await env.admin.query(
    `INSERT INTO sessions (id, user_id, active_tenant_id, absolute_expires_at, credential_hash)
     VALUES ($1, $2, $3, now() + interval '1 hour', decode(md5(random()::text), 'hex'))`,
    [SES_ADMIN_ALL, USER_ADMIN_ALL, TENANT_A],
  );
  registerTestSession(SES_ADMIN_ALL, USER_ADMIN_ALL);
  app = await bootScopedApp(env, ConsoleCatalogModule, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

const maybe = (name: string, fn: () => Promise<void>) => it(name, async () => (dockerSkipped ? undefined : fn()), 60_000);

interface Seed {
  readonly price?: string;
  readonly currency?: string;
  readonly retired?: boolean;
}

/** A fresh tenant-A product, so every test owns its rows. */
async function seedProduct({ price, currency = "EGP", retired = false }: Seed = {}): Promise<string> {
  seq += 1;
  const id = `0a000000-0000-7000-8000-000000124${seq.toString(16).padStart(3, "0")}`;
  await env!.admin.query(
    `INSERT INTO tenant_products
       (id, tenant_id, name, default_price, default_currency_code, tax_category, retired_at, created_by, updated_by)
     VALUES ($1, $2, $3, $4::numeric, CASE WHEN $4::numeric IS NULL THEN NULL ELSE $5 END, 'standard',
             CASE WHEN $6::boolean THEN now() END, $7, $7)`,
    [id, TENANT_A, `RTV124 product ${seq}`, price ?? null, currency, retired, ACTOR],
  );
  return id;
}

async function row(productId: string): Promise<{ price: string | null; currency: string | null; at: string }> {
  const r = await env!.admin.query<{ price: string | null; currency: string | null; updated_at: Date }>(
    `SELECT default_price::text AS price, default_currency_code AS currency, updated_at FROM tenant_products WHERE id = $1`,
    [productId],
  );
  const { price, currency, updated_at } = r.rows[0]!;
  return { price, currency, at: updated_at.toISOString() };
}

async function audits(productId: string): Promise<Record<string, unknown>[]> {
  const r = await env!.admin.query<Record<string, unknown>>(
    `SELECT action, actor_user_id::text AS actor, tenant_id::text AS tenant, store_id::text AS store, target_type, metadata
       FROM audit_events WHERE target_id = $1::uuid ORDER BY occurred_at, id`,
    [productId],
  );
  return r.rows;
}

function put(productId: string, body: unknown, session: string = SES_OWNER_ALL): request.Test {
  return request(app!.getHttpServer())
    .put(pricePath(productId))
    .set("Origin", "http://127.0.0.1")
    .set("x-test-session", session)
    .send(body as object);
}

/** Sets a price from the product's current `updatedAt`. */
async function setPrice(productId: string, price: unknown, session?: string): Promise<request.Response> {
  return await put(productId, { expectedUpdatedAt: (await row(productId)).at, price }, session);
}

function refused(res: request.Response, status: number, code: string): void {
  expect({ status: res.status, code: res.body?.error?.code }).toEqual({ status, code });
}

/** Expects the refusal, and that neither the product nor the audit log changed. */
async function refusesUntouched(productId: string, act: () => Promise<request.Response>, status: number, code: string): Promise<void> {
  const before = await row(productId);
  refused(await act(), status, code);
  expect(await row(productId)).toEqual(before);
  expect(await audits(productId)).toEqual([]);
}

/** Runs `fn` with tenant A's pricing authority set (0132 has no writer for it here), then restores `legacy`. */
async function withAuthority(authority: string | null, fn: () => Promise<void>): Promise<void> {
  const write = async (sql: string, values: unknown[]): Promise<void> => {
    const c = await env!.admin.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(sql, values);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  };
  if (authority === null) await write(`UPDATE tenant_pricing_authority SET tenant_id = $2 WHERE tenant_id = $1`, [TENANT_A, NON_EXISTENT]);
  else await write(`UPDATE tenant_pricing_authority SET authority = $2 WHERE tenant_id = $1`, [TENANT_A, authority]);
  try {
    await fn();
  } finally {
    await write(`UPDATE tenant_pricing_authority SET tenant_id = $1, authority = 'legacy' WHERE tenant_id IN ($1, $2)`, [TENANT_A, NON_EXISTENT]);
  }
}

describe("console default price — who may set it (RTV-124)", () => {
  maybe("answers a wrong role, a caller limited to some stores, and an unreachable product with the identical 404", async () => {
    const id = await seedProduct({ price: "5.0000" });
    const before = await row(id);
    const body = { expectedUpdatedAt: before.at, price: egp("6.00") };
    const answers = [
      ...(await Promise.all([SES_MANAGER, SES_STAFF, SES_OWNER_SPEC, SES_ADMIN_SPEC].map((session) => put(id, body, session)))),
      await put(P_B, body),
      await put(NON_EXISTENT, body),
    ];
    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject(NOT_FOUND);
    }
    expect(await row(id)).toEqual(before);
    expect(await audits(id)).toEqual([]);
    expect(await audits(P_B)).toEqual([]);
  });

  for (const [who, session, actor] of [
    ["a tenant_admin with access to every store", SES_ADMIN_ALL, USER_ADMIN_ALL],
    ["a platform admin with no membership", SES_PLATFORM, USER_PLATFORM],
  ] as const) {
    maybe(`lets ${who} set it, audited as them; another tenant's product stays the 404`, async () => {
      const id = await seedProduct({ price: "5.0000" });
      const res = await setPrice(id, egp("6.00"), session);
      expect(res.status).toBe(200);
      expect(res.body.summary.defaultPrice).toEqual(egp("6.00"));
      expect(await audits(id)).toEqual([expect.objectContaining({ actor, action: "catalog.product.price.set" })]);
      expect((await setPrice(P_B, egp("6.00"), session)).status).toBe(404);
    });
  }

  maybe("refuses a cookie write without a trusted Origin", async () => {
    const res = await request(app!.getHttpServer())
      .put(pricePath(P_B))
      .set("Cookie", "dp2_session=rtv124-not-a-session")
      .send({ expectedUpdatedAt: new Date().toISOString(), price: egp("1.00") });
    refused(res, 403, "origin_rejected");
  });
});

describe("console default price — the change (RTV-124)", () => {
  maybe("sets a first and a changed price, audited with old and new, and leaves price_history empty", async () => {
    const id = await seedProduct();
    const first = await setPrice(id, egp("125.5"));
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.body.summary.defaultPrice).toEqual(egp("125.50"));
    const second = await put(id, { expectedUpdatedAt: first.body.summary.updatedAt, price: egp("130.00") });
    expect(second.status).toBe(200);
    expect(Date.parse(second.body.summary.updatedAt)).toBeGreaterThan(Date.parse(first.body.summary.updatedAt));
    expect(await row(id)).toMatchObject({ price: "130.0000", currency: "EGP" });

    const actor = (await env!.admin.query<{ id: string }>(`SELECT user_id::text AS id FROM sessions WHERE id = $1`, [SES_OWNER_ALL])).rows[0]!.id;
    const change = (from: unknown, to: unknown) => ({
      action: "catalog.product.price.set",
      actor,
      tenant: TENANT_A,
      store: null,
      target_type: "tenant_product",
      metadata: { product_id: id, old: { defaultPrice: from }, new: { defaultPrice: to } },
    });
    expect(await audits(id)).toEqual([change(null, egp("125.50")), change(egp("125.50"), egp("130.00"))]);
    const history = await env!.admin.query(`SELECT 1 FROM price_history WHERE product_id = $1`, [id]);
    expect(history.rowCount).toBe(0);
  });

  maybe("reaches the POS snapshot and delta; a store with its own price keeps it", async () => {
    const pos = new ReadDownService(env!.app, new PricingSellPathAdapter());
    const id = await seedProduct();
    await env!.admin.query(
      `INSERT INTO product_aliases (tenant_id, product_id, identifier_type, value, created_by) VALUES ($1, $2, 'sku', 'RTV124-POS', $3)`,
      [TENANT_A, id, ACTOR],
    );
    await env!.admin.query(
      `INSERT INTO store_product_overrides (tenant_id, store_id, product_id, price, currency_code, created_by, updated_by)
       VALUES ($1, $2, $3, 7.00, 'EGP', $4, $4)`,
      [TENANT_A, STORE_A_Y, id, ACTOR],
    );
    const listed = async (store: string) => (await pos.getSnapshot(TENANT_A, store, { limit: 1000 })).items.find((i) => i.product_id === id)?.price;
    const before = await pos.getSnapshot(TENANT_A, STORE_A_X, { limit: 1000 });
    expect(before.items.some((i) => i.product_id === id)).toBe(false);
    // RT-1625: another spec's open transaction on the shared server can hold a committed change back, so re-read.
    // By product: another product in the page can have the same price.
    const deltaPrice = async (amount: string): Promise<unknown> => {
      const deadline = Date.now() + 15_000;
      for (;;) {
        const result = await pos.getDeltas(TENANT_A, STORE_A_X, before.cursor, { limit: 1000 });
        if (result.kind !== "ok") throw new Error(`the delta answered ${result.kind}`);
        const price = result.page.ops.find((op) => op.op === "upsert" && op.product_id === id)?.row?.price;
        if (price?.amount === amount || Date.now() > deadline) return price;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    for (const amount of ["9.00", "9.75"]) {
      expect((await setPrice(id, egp(amount))).status).toBe(200);
      expect(await listed(STORE_A_X)).toEqual({ amount, currency_code: "EGP" });
      expect(await deltaPrice(amount)).toEqual({ amount, currency_code: "EGP" });
    }
    expect(await listed(STORE_A_Y)).toEqual({ amount: "7.00", currency_code: "EGP" });
  });

  maybe("writes nothing for the price it already has", async () => {
    const id = await seedProduct({ price: "5.0000" });
    const before = await row(id);
    const res = await setPrice(id, egp("5.0"));
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({ defaultPrice: egp("5.00"), updatedAt: before.at });
    expect(await row(id)).toEqual(before);
    expect(await audits(id)).toEqual([]);
  });

  maybe("rolls the price back when its audit row cannot be written", async () => {
    const id = await seedProduct({ price: "5.0000" });
    const before = await row(id);
    await env!.admin.query(`
      CREATE FUNCTION rtv124_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rtv124'; END $$;
      CREATE TRIGGER rtv124_refuse BEFORE INSERT ON audit_events
        FOR EACH ROW WHEN (NEW.action = 'catalog.product.price.set') EXECUTE FUNCTION rtv124_refuse()`);
    try {
      expect((await setPrice(id, egp("6.00"))).status).toBe(500);
    } finally {
      await env!.admin.query(`DROP TRIGGER rtv124_refuse ON audit_events; DROP FUNCTION rtv124_refuse()`);
    }
    expect(await row(id)).toEqual(before);
  });
});

describe("console default price — conflicts (RTV-124)", () => {
  maybe("refuses a stale expectedUpdatedAt and a retired product", async () => {
    const id = await seedProduct({ price: "5.0000" });
    const stale = new Date(Date.parse((await row(id)).at) - 1).toISOString();
    await refusesUntouched(id, () => put(id, { expectedUpdatedAt: stale, price: egp("5.00") }), 409, "stale_write");
    const retired = await seedProduct({ price: "5.0000", retired: true });
    await refusesUntouched(retired, () => setPrice(retired, egp("6.00")), 409, "product_retired");
  });

  maybe("lets one of two changes made from the same read through", async () => {
    const id = await seedProduct({ price: "5.0000" });
    const { at } = await row(id);
    const answers = await Promise.all(["6.00", "7.00"].map((amount) => put(id, { expectedUpdatedAt: at, price: egp(amount) })));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await audits(id)).toHaveLength(1);
  });

  for (const authority of ["cutover_in_progress", "pricing", null]) {
    maybe(`refuses while the tenant's pricing authority is ${authority ?? "missing"}`, async () => {
      const id = await seedProduct({ price: "5.0000" });
      await withAuthority(authority, () => refusesUntouched(id, () => setPrice(id, egp("6.00")), 409, "pricing_authority_not_legacy"));
    });
  }

  maybe("outside legacy pricing a bad amount is still 422, and the price it already has is still a 200 that writes nothing", async () => {
    const id = await seedProduct({ price: "5.0000" });
    await withAuthority("pricing", async () => {
      await refusesUntouched(id, () => setPrice(id, egp("0")), 422, "price_not_allowed");
      const before = await row(id);
      expect((await setPrice(id, egp("5.00"))).status).toBe(200);
      expect(await row(id)).toEqual(before);
    });
    expect(await audits(id)).toEqual([]);
  });

  maybe("a change that waits for a cutover to commit is refused", async () => {
    const id = await seedProduct({ price: "5.0000" });
    const { at } = await row(id);
    const cutover = await env!.admin.connect();
    try {
      await cutover.query("BEGIN");
      await cutover.query("SET LOCAL session_replication_role = replica");
      await cutover.query(`UPDATE tenant_pricing_authority SET authority = 'cutover_in_progress' WHERE tenant_id = $1`, [TENANT_A]);
      let answered = false;
      const pending = put(id, { expectedUpdatedAt: at, price: egp("6.00") }).then((res) => {
        answered = true;
        return res;
      });
      for (;;) {
        const waiting = await env!.admin.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        if (waiting.rowCount !== 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(answered).toBe(false);
      await cutover.query("COMMIT");
      refused(await pending, 409, "pricing_authority_not_legacy");
    } finally {
      cutover.release();
      await withAuthority("legacy", async () => {});
    }
    expect(await row(id)).toMatchObject({ price: "5.0000", at });
    expect(await audits(id)).toEqual([]);
  });
});

describe("console default price — amount and currency (RTV-124)", () => {
  maybe("refuses a zero, sub-minor or too large amount, and a malformed one", async () => {
    const id = await seedProduct({ price: "5.0000" });
    for (const amount of ["0", "0.00", "1.005", "999999999999999.99"]) {
      await refusesUntouched(id, () => setPrice(id, egp(amount)), 422, "price_not_allowed");
    }
    for (const price of [egp("-1.00"), egp("1.00001"), egp("1e3"), { amount: 5, currencyCode: "EGP" }, { ...egp("1.00"), storeId: STORE_A_X }, null]) {
      await refusesUntouched(id, () => setPrice(id, price), 400, "validation_error");
    }
  });

  it.each([
    ["1.23", "EGP", true],
    ["1.2300", "EGP", true],
    ["1.234", "KWD", true],
    // ISO gives OMR three digits, the read-down and the till two: the till could not show it.
    ["1.234", "OMR", false],
    ["1.5", "JPY", false],
    ["100", "JPY", true],
    ["90071992547409.91", "EGP", true],
    ["90071992547409.92", "EGP", false],
    ["1.00", "XXX", false],
  ])("%s %s is sellable: %s", (amount, currencyCode, sellable) => {
    expect(isSellablePrice({ amount, currencyCode })).toBe(sellable);
  });

  maybe("keeps a product's own currency, and gives a first price the one currency of the live prices", async () => {
    const priced = await seedProduct({ price: "5.0000" });
    const unpriced = await seedProduct();
    for (const id of [priced, unpriced]) {
      await refusesUntouched(id, () => setPrice(id, { amount: "5.00", currencyCode: "USD" }), 422, "currency_not_allowed");
    }
    // A retired product's currency does not count; a live store price's does.
    await seedProduct({ price: "1.0000", currency: "USD", retired: true });
    expect((await setPrice(unpriced, egp("5.00"))).status).toBe(200);
    const another = await seedProduct();
    const holder = await seedProduct();
    await env!.admin.query(
      `INSERT INTO store_product_overrides (tenant_id, store_id, product_id, price, currency_code, created_by, updated_by)
       VALUES ($1, $2, $3, 1.00, 'USD', $4, $4)`,
      [TENANT_A, STORE_A_X, holder, ACTOR],
    );
    await refusesUntouched(another, () => setPrice(another, egp("5.00")), 422, "currency_not_allowed");
    await env!.admin.query(`DELETE FROM store_product_overrides WHERE product_id = $1`, [holder]);
  });

  maybe("refuses a first price in a tenant with no live price", async () => {
    await env!.admin.query(`UPDATE tenant_products SET default_price = NULL, default_currency_code = NULL WHERE tenant_id = $1`, [TENANT_B]);
    const expectedUpdatedAt = Date.parse((await row(P_B)).at);
    const set = runWithTenantContext(env!.app, { tenantId: TENANT_B, isPlatformAdmin: false }, (client) =>
      setDefaultPriceIn(client, { tenantId: TENANT_B, actorUserId: ACTOR, requestId: null }, { productId: P_B, expectedUpdatedAt, price: egp("5.00") }),
    );
    await expect(set).rejects.toMatchObject({ code: "currency_not_allowed" });
  });
});
