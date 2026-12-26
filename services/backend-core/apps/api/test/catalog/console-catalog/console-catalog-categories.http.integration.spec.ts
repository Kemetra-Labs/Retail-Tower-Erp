/**
 * RTV-165 — catalog categories over HTTP against real Postgres (Testcontainers,
 * the NOBYPASSRLS `app_test` pool holding only the production grants of
 * `tenant-product-categories.grants.ts`) and the real module graph. Only cookie
 * authentication is faked.
 *
 * What this proves: create, rename and retire; an active name is unique per
 * tenant; retiring is refused while a product that is not retired, or an offer
 * that is not ended or archived, names the category; the writes need owner /
 * tenant_admin with access to every store; another tenant's category is the
 * non-disclosing 404; a create replays on its Idempotency-Key; one audit row per
 * accepted write; an import refused for a missing category passes once it exists.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { Module } from "@nestjs/common";
import type request from "supertest";

import { CatalogImportModule } from "../../../src/catalog/catalog-import/catalog-import.module";
import { importUploadPassthrough } from "../../../src/catalog/catalog-import/import-upload-intake.guard";
import { ConsoleCatalogModule } from "../../../src/catalog/console-catalog/console-catalog.module";
import { scopedHttpHarness } from "../../_helpers/scoped-http-harness";
import { SES_MANAGER, SES_STAFF } from "../../console-sales/__support__/console-sales-fixture";
import { idempotencyProviders } from "../catalog-import/__support__/idempotency-fakes";
import { TENANT_A, TENANT_B } from "../__support__/isolation-harness";
import { SES_ADMIN_SPEC, SES_OWNER_ALL } from "../erpnext-reconciliation/__support__/read-store-scope";
import { seedConsoleCatalogFixture } from "./__support__/console-catalog-fixture";

const CATEGORIES = "/api/v1/catalog/categories";
const categoryPath = (id: string): string => `${CATEGORIES}/${id}`;
const retirePath = (id: string): string => `${categoryPath(id)}/retire`;
const PRODUCTS = "/api/v1/catalog/products";
const IMPORTS = "/api/v1/catalog/imports";
const ORIGIN = "http://127.0.0.1";
const NOT_FOUND = { code: "not_found", message: "Not Found" };

const a = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const b = (tag: string): string => `0b000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = a("165e01");
const CATEGORY_B = b("165c01");
const CATEGORY_RETIRED = a("165c0f");
const ABSENT = a("165c99");

@Module({ imports: [ConsoleCatalogModule, CatalogImportModule] })
class CategoryAndImportModule {}

async function seed(env: Parameters<typeof seedConsoleCatalogFixture>[0]): Promise<void> {
  await seedConsoleCatalogFixture(env);
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv165-actor@example.test')`, [ACTOR]);
  await env.admin.query(
    `INSERT INTO tenant_product_categories (id, tenant_id, name, retired_at, created_by) VALUES
       ($1, $3, 'RTV165 B category', NULL, $4),
       ($2, $5, 'RTV165 Retired category', now(), $4)`,
    [CATEGORY_B, CATEGORY_RETIRED, TENANT_B, ACTOR, TENANT_A],
  );
}

const h = scopedHttpHarness({
  label: "RTV-165 console-catalog categories",
  contractId: "console-catalog",
  module: CategoryAndImportModule,
  seed,
  providers: idempotencyProviders(),
  beforeInit: (app) => app.use(importUploadPassthrough),
});
const skip = (): boolean => h.skipped();

interface Category {
  categoryId: string;
  name: string;
  updatedAt: string;
}

let seq = 0;
const key = (): string => {
  seq += 1;
  return `rtv165-key-${String(seq).padStart(8, "0")}-${Date.now()}`;
};
const unique = (label: string): string => {
  seq += 1;
  return `RTV165 ${label} ${seq}`;
};
const admin = () => h.env().admin;

function write(method: "post" | "patch" | "put", path: string, session: string | null, body: object): request.Test {
  const req = method === "patch" ? h.patch(path, session, body) : h[method](path, session, body);
  return req.set("Origin", ORIGIN);
}
const create = (name: string, session: string | null = SES_OWNER_ALL, k = key()): request.Test =>
  write("post", CATEGORIES, session, { name }).set("Idempotency-Key", k);
const rename = (c: Category, name: string, session: string | null = SES_OWNER_ALL): request.Test =>
  write("patch", categoryPath(c.categoryId), session, { expectedUpdatedAt: c.updatedAt, name });
const retire = (c: Category, session: string | null = SES_OWNER_ALL): request.Test =>
  write("post", retirePath(c.categoryId), session, { expectedUpdatedAt: c.updatedAt });

async function created(label: string): Promise<Category> {
  const res = await create(unique(label)).expect(201);
  h.conforms("ConsoleCatalogCategory", res.body);
  return res.body as Category;
}

function expectError(res: request.Response, status: number, code: string): void {
  expect({ status: res.status, code: (res.body as { error?: { code?: string } }).error?.code }).toEqual({ status, code });
  h.conforms("Error", res.body);
}

async function listedIds(): Promise<string[]> {
  const res = await h.get(CATEGORIES, SES_OWNER_ALL).expect(200);
  return (res.body as { items: Category[] }).items.map((c) => c.categoryId);
}

async function audits(categoryId: string): Promise<{ action: string; metadata: Record<string, unknown> }[]> {
  const r = await admin().query(
    `SELECT action, metadata FROM audit_events
      WHERE action LIKE 'catalog.category.%' AND target_id = $1::uuid ORDER BY occurred_at, id`,
    [categoryId],
  );
  return r.rows as { action: string; metadata: Record<string, unknown> }[];
}

async function seedProduct(categoryId: string | null, extra: { retired?: boolean; active?: boolean } = {}): Promise<string> {
  seq += 1;
  const id = a(`165${seq.toString(16).padStart(4, "0")}`);
  await admin().query(
    `INSERT INTO tenant_products (id, tenant_id, name, category_id, is_active, retired_at, default_price, default_currency_code, tax_category, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, 1.0000, 'EGP', 'standard', $7, $7)`,
    [id, TENANT_A, unique("product"), categoryId, extra.active ?? true, extra.retired === true ? new Date() : null, ACTOR],
  );
  return id;
}

/** An offer that names the category, as a draft or as a published all-stores version. */
async function seedOffer(categoryId: string, state: "draft" | "published" | "ended" | "expired"): Promise<void> {
  seq += 1;
  const offerId = a(`1650f${seq.toString(16).padStart(3, "0")}`);
  const client = await admin().connect();
  try {
    await client.query("BEGIN");
    if (state === "draft") {
      await client.query(
        `INSERT INTO offers (id, tenant_id, draft_revision, draft_definition, draft_updated_at, draft_updated_by_user_id, created_by_user_id)
         VALUES ($1, $2, 1, $3::jsonb, now(), $4, $4)`,
        [offerId, TENANT_A, JSON.stringify({ eligibility: { include: { categoryIds: [categoryId] } } }), ACTOR],
      );
    } else {
      await client.query(`INSERT INTO offers (id, tenant_id, created_by_user_id) VALUES ($1, $2, $3)`, [offerId, TENANT_A, ACTOR]);
      const [starts, ends] = state === "expired" ? ["2000-01-01T00:00:00Z", "2000-02-01T00:00:00Z"] : ["2000-01-01T00:00:00Z", null];
      await client.query(
        `INSERT INTO offer_versions (tenant_id, offer_id, version, name_ar, offer_type, buy_quantity, get_quantity, percent_off,
           reward_selection, price_basis, all_stores, time_basis, starts_at, ends_at, eligible_set_count, published_by_user_id)
         VALUES ($1, $2, 1, 'RTV165', 'buy_x_get_y_percent', 1, 1, 50, 'cheapest', 'resolved_store_price', true, 'absolute', $3, $4, 0, $5)`,
        [TENANT_A, offerId, starts, ends, ACTOR],
      );
      await client.query(
        `INSERT INTO offer_version_rules (tenant_id, offer_id, version, effect, category_id) VALUES ($1, $2, 1, 'include', $3)`,
        [TENANT_A, offerId, categoryId],
      );
      if (state === "ended") {
        await client.query(`UPDATE offers SET ended_at = now(), ended_by_user_id = $2 WHERE id = $1`, [offerId, ACTOR]);
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

describe("console catalog categories — auth and roles", () => {
  it("limits the writes to owner / tenant_admin with every store: others get the identical 404 and nothing changes", async () => {
    if (skip()) return;
    const category = await created("Roles");
    for (const session of [SES_MANAGER, SES_STAFF, SES_ADMIN_SPEC]) {
      for (const res of [await create(unique("Denied"), session), await rename(category, "x", session), await retire(category, session)]) {
        expect({ session, status: res.status, error: res.body.error }).toEqual({ session, status: 404, error: expect.objectContaining(NOT_FOUND) });
      }
    }
    expect((await admin().query(`SELECT 1 FROM tenant_product_categories WHERE name LIKE 'RTV165 Denied%'`)).rowCount).toBe(0);
    expect(await audits(category.categoryId)).toHaveLength(1);
    expect(await listedIds()).toContain(category.categoryId);
  });

  it("answers another tenant's, a retired and an absent category with the identical 404", async () => {
    if (skip()) return;
    for (const categoryId of [CATEGORY_B, CATEGORY_RETIRED, ABSENT]) {
      const target = { categoryId, name: "", updatedAt: new Date().toISOString() };
      for (const res of [await rename(target, unique("Hijack")), await retire(target)]) {
        expect({ categoryId, status: res.status, error: res.body.error }).toEqual({ categoryId, status: 404, error: expect.objectContaining(NOT_FOUND) });
      }
    }
    const row = await admin().query(`SELECT name, retired_at FROM tenant_product_categories WHERE id = $1`, [CATEGORY_B]);
    expect(row.rows).toEqual([{ name: "RTV165 B category", retired_at: null }]);
  });
});

describe("console catalog categories — create and rename", () => {
  it("creates once per Idempotency-Key with one audit row, and needs the key", async () => {
    if (skip()) return;
    const k = key();
    const name = unique("Drinks");
    const first = await create(name, SES_OWNER_ALL, k).expect(201);
    const replay = await create(name, SES_OWNER_ALL, k).expect(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    expect(first.body).toMatchObject({ name, description: null });
    const category = first.body as Category;
    expect(await audits(category.categoryId)).toEqual([
      { action: "catalog.category.create", metadata: { category_id: category.categoryId, new: { name } } },
    ]);
    expectError(await write("post", CATEGORIES, SES_OWNER_ALL, { name: unique("No key") }), 400, "idempotency_key_required");
    expectError(await create("   "), 400, "validation_error");
    expectError(await create("x".repeat(201)), 400, "validation_error");
  });

  it("refuses an active duplicate name; another tenant's and a retired name are free", async () => {
    if (skip()) return;
    const category = await created("Dup");
    expectError(await create(category.name), 409, "category_name_conflict");
    await create("RTV165 B category").expect(201);
    await create("RTV165 Retired category").expect(201);
  });

  it("renames under expectedUpdatedAt, refusing a taken name, and products show the new name", async () => {
    if (skip()) return;
    const category = await created("Old");
    const other = await created("Taken");
    const productId = await seedProduct(category.categoryId);
    expectError(await rename(category, other.name), 409, "category_name_conflict");
    const name = unique("New");
    const res = await rename(category, name).expect(200);
    h.conforms("ConsoleCatalogCategory", res.body);
    expect(Date.parse((res.body as Category).updatedAt)).toBeGreaterThan(Date.parse(category.updatedAt));
    expectError(await rename(category, name), 409, "stale_write");
    const detail = await h.get(`${PRODUCTS}/${productId}`, SES_OWNER_ALL).expect(200);
    expect(detail.body.summary).toMatchObject({ categoryId: category.categoryId, categoryName: name });
    expect((await audits(category.categoryId)).map((x) => x.action)).toEqual(["catalog.category.create", "catalog.category.rename"]);
  });
});

describe("console catalog categories — retire", () => {
  it("retires an unused category: it leaves the list, takes no product, frees its name, and a repeat is the 404", async () => {
    if (skip()) return;
    const category = await created("Unused");
    const retiredProduct = await seedProduct(category.categoryId, { retired: true });
    expectError(await retire({ ...category, updatedAt: new Date(0).toISOString() }), 409, "stale_write");
    const res = await retire(category).expect(200);
    h.conforms("ConsoleCatalogCategory", res.body);
    expect(await listedIds()).not.toContain(category.categoryId);
    expect((await retire(res.body as Category)).status).toBe(404);
    const refused = await write("post", PRODUCTS, SES_OWNER_ALL, { name: unique("Late"), taxCategory: "standard", categoryId: category.categoryId })
      .set("Idempotency-Key", key());
    expectError(refused, 422, "category_unavailable");
    // The retired product still names it.
    const detail = await h.get(`${PRODUCTS}/${retiredProduct}`, SES_OWNER_ALL).expect(200);
    expect(detail.body.summary).toMatchObject({ categoryName: category.name });
    await create(category.name).expect(201);
    expect((await audits(category.categoryId)).map((x) => x.action)).toEqual(["catalog.category.create", "catalog.category.retire"]);
  });

  it.each([
    ["an active product", (id: string) => seedProduct(id)],
    ["an inactive product", (id: string) => seedProduct(id, { active: false })],
    ["a draft offer", (id: string) => seedOffer(id, "draft")],
    ["a published offer", (id: string) => seedOffer(id, "published")],
  ])("refuses to retire a category used by %s with 409 category_in_use and writes nothing", async (_label, use) => {
    if (skip()) return;
    const category = await created("Used");
    await use(category.categoryId);
    expectError(await retire(category), 409, "category_in_use");
    expect(await listedIds()).toContain(category.categoryId);
    expect(await audits(category.categoryId)).toHaveLength(1);
  });

  it.each(["ended", "expired"] as const)("retires a category named only by an %s offer", async (state) => {
    if (skip()) return;
    const category = await created("Old offer");
    await seedOffer(category.categoryId, state);
    await retire(category).expect(200);
  });
});

describe("console catalog categories — the import", () => {
  it("validates a file refused for a missing category once the category is created", async () => {
    if (skip()) return;
    const name = unique("Imported");
    const upload = await h
      .post(`${IMPORTS}?mode=upsert`, SES_OWNER_ALL, Buffer.from(`sku,name,category,tax category\nRTV165-1,RTV165 Tea,${name},standard\n`, "utf8"))
      .set("Content-Type", "application/octet-stream")
      .serialize((body: unknown) => body as string)
      .set("Origin", ORIGIN)
      .set("Idempotency-Key", key())
      .expect(201);
    const batch = upload.body as { batchId: string; suggestedMapping: object[] };
    const base = `${IMPORTS}/${batch.batchId}`;
    await write("put", `${base}/mapping`, SES_OWNER_ALL, { expectedVersion: 1, columns: batch.suggestedMapping }).expect(200);
    const refused = await write("post", `${base}/validate`, SES_OWNER_ALL, { expectedVersion: 2 }).expect(200);
    expect(refused.body.counts).toMatchObject({ error: 1 });
    await create(name).expect(201);
    const passed = await write("post", `${base}/validate`, SES_OWNER_ALL, { expectedVersion: (refused.body as { version: number }).version }).expect(200);
    expect(passed.body.counts).toMatchObject({ error: 0, ready_create: 1 });
  });
});
