/**
 * store-access.http.integration.spec.ts — a role never widens a membership (RT-131).
 *
 * End to end on real PostgreSQL: an `owner` or `tenant_admin` whose membership names specific stores works
 * inside those stores, and company-wide actions need all-store access.
 *
 *   - RTV-98: editing a store and its time zone preview answer the same 404 as reading it;
 *   - RTV-99: the company-wide inventory settings;
 *   - RTV-104: creating a store, renaming the company;
 *   - RTV-105: changing or removing a member.
 *
 * CI runs Testcontainers. Locally without Docker this suite skips when MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { type INestApplication, Module } from "@nestjs/common";
import request from "supertest";

import { InventoryErpStockGapsModule } from "../../src/erp-sync/inventory-erp-stock-gaps.module";
import { TransferErpPortModule } from "../../src/erp-sync/erpnext-posting/transfer-erp-port.module";
import { InventoryModule } from "../../src/inventory/inventory.module";
import { MembershipsModule } from "../../src/memberships/memberships.module";
import { PricingStoreLifecycleModule } from "../../src/pricing/pricing-store-lifecycle.module";
import { InventoryPurchaseDatesModule } from "../../src/purchasing/inventory-purchase-dates.module";
import { PurchaseFeedPortModule } from "../../src/purchasing/purchase-feed-port.module";
import { SupplierReturnRequestsModule } from "../../src/purchasing/supplier-return-requests.module";
import { InventoryOpenQuarantineModule } from "../../src/sales/inventory-open-quarantine.module";
import { InventorySalesHistoryModule } from "../../src/sales/inventory-sales-history.module";
import { ProductSaleLinesPortModule } from "../../src/sales/product-sale-lines-port.module";
import { InventoryStoreDirectoryModule } from "../../src/stores/inventory-store-directory.module";
import { StoresModule } from "../../src/stores/stores.module";
import { TenantVatSourceModule } from "../../src/tenant-vat-setting/tenant-vat-source.module";
import { TenantsModule } from "../../src/tenants/tenants.module";
import { seedConsoleMember } from "../_helpers/console-members";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import {
  bootScopedApp,
  seedReadStoreScope,
  SES_ADMIN_SPEC,
} from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A } from "../catalog/__support__/isolation-harness";

@Module({
  imports: [
    // The ports InventoryModule reads, as the composition root binds them.
    InventoryStoreDirectoryModule,
    InventorySalesHistoryModule,
    InventoryOpenQuarantineModule,
    InventoryErpStockGapsModule,
    InventoryPurchaseDatesModule,
    TransferErpPortModule,
    PurchaseFeedPortModule,
    SupplierReturnRequestsModule,
    ProductSaleLinesPortModule,
    TenantVatSourceModule,
    PricingStoreLifecycleModule,
    StoresModule,
    TenantsModule,
    MembershipsModule,
    InventoryModule,
  ],
})
class StoreAccessTestModule {}

const id = (tail: string): string => `0a000000-0000-7000-8000-${tail.padStart(12, "0")}`;

/** A tenant_admin with every store. `SES_ADMIN_SPEC` is one limited to STORE_A_X. */
const SES_ALL = id("98a5a1");
const MEMBER_ALL = id("98a3a2");
const MEMBER_Y = id("98a3a3");
const MEMBER_XY = id("98a3a4");
const MEMBER_X = id("98a3a5");
const MEMBER_X2 = id("98a3a6");

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;

type Method = "get" | "post" | "put" | "patch" | "delete";

async function call(method: Method, path: string, session: string, body?: object): Promise<request.Response> {
  const req = request(app!.getHttpServer())
    [method](path)
    .set("x-test-session", session)
    .set("Origin", "http://127.0.0.1");
  return body ? await req.send(body) : await req;
}

async function one<T>(sql: string, values: unknown[]): Promise<T> {
  return (await env!.admin.query(sql, values)).rows[0] as T;
}

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-98 store access");
  if (!env) return;
  await seedReadStoreScope(env);
  const member = async (
    n: string,
    roleCode: string,
    stores: "all" | string[],
    sessions: Record<string, null> = {},
  ): Promise<void> => {
    await seedConsoleMember(env!.admin, {
      tenantId: TENANT_A,
      userId: id(`98a2${n}`),
      email: `rtv98-${n}@example.test`,
      membershipId: id(`98a3${n}`),
      roleId: id(`98a1${n}`),
      roleCode,
      stores,
      sessions,
    });
  };
  await member("a1", "tenant_admin", "all", { [SES_ALL]: null });
  await member("a2", "tenant_admin", "all");
  await member("a3", "store_manager", [STORE_A_Y]);
  await member("a4", "store_manager", [STORE_A_X, STORE_A_Y]);
  await member("a5", "store_manager", [STORE_A_X]);
  await member("a6", "store_manager", [STORE_A_X]);
  app = await bootScopedApp(env, StoreAccessTestModule, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

const PREVIEW = "timezone-change-preview?timezone=Africa/Cairo";

describe("RTV-98 one store", () => {
  const read = async (store: string): Promise<{ name: string; is_active: boolean }> =>
    await one("SELECT name, is_active FROM stores WHERE id = $1", [store]);

  it("another store of the company is the same 404 to read, edit and preview, and nothing changes", async () => {
    if (!env) return;
    const before = await read(STORE_A_Y);
    const answers = [
      await call("get", `/api/v1/stores/${STORE_A_Y}`, SES_ADMIN_SPEC),
      await call("patch", `/api/v1/stores/${STORE_A_Y}`, SES_ADMIN_SPEC, { name: "Changed" }),
      await call("patch", `/api/v1/stores/${STORE_A_Y}`, SES_ADMIN_SPEC, { is_active: false }),
      await call("patch", `/api/v1/stores/${STORE_A_Y}`, SES_ADMIN_SPEC, {
        timezone: "Africa/Cairo",
        expected_current_timezone: "UTC",
        timezone_impact_reviewed: true,
      }),
      await call("get", `/api/v1/stores/${STORE_A_Y}/${PREVIEW}`, SES_ADMIN_SPEC),
    ];
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    expect(await read(STORE_A_Y)).toEqual(before);
  });

  it("their own store is theirs to edit and preview; an all-store admin edits any", async () => {
    if (!env) return;
    expect((await call("patch", `/api/v1/stores/${STORE_A_X}`, SES_ADMIN_SPEC, { name: "X" })).status).toBe(200);
    expect((await call("get", `/api/v1/stores/${STORE_A_X}/${PREVIEW}`, SES_ADMIN_SPEC)).status).toBe(200);
    expect((await call("patch", `/api/v1/stores/${STORE_A_Y}`, SES_ALL, { name: "Y" })).status).toBe(200);
  });

  it("another company's store is a 404 for everyone", async () => {
    if (!env) return;
    expect((await call("patch", `/api/v1/stores/${STORE_B_X}`, SES_ALL, { name: "B" })).status).toBe(404);
  });
});

describe("RTV-99 company-wide inventory settings", () => {
  const SETTINGS: [string, object, object][] = [
    ["shipment-transfers", { enabled: false }, { enabled: false }],
    ["return-landing", { returnLandingStatus: "return_inspection" }, { returnLandingStatus: "sellable" }],
    ["safety-ttl", { safetyTtlSeconds: 300 }, { safetyTtlSeconds: 600 }],
  ];

  it.each(SETTINGS)("%s: an all-store admin sets it, one limited to specific stores is a 403", async (name, value, other) => {
    if (!env) return;
    const path = `/api/inventory/v1/settings/${name}`;
    expect((await call("put", path, SES_ALL, value)).status).toBe(200);
    expect((await call("put", path, SES_ADMIN_SPEC, other)).status).toBe(403);
    const now = await call("get", path, SES_ALL);
    expect(now.body).toMatchObject(value);
  });
});

describe("RTV-104 company-wide actions", () => {
  it("creating a store needs all-store access", async () => {
    if (!env) return;
    const refused = await call("post", "/api/v1/stores", SES_ADMIN_SPEC, { code: "RTV104-NO", name: "No" });
    expect(refused.status).toBe(403);
    expect(await one("SELECT count(*)::int AS n FROM stores WHERE code = 'RTV104-NO'", [])).toEqual({ n: 0 });
    expect((await call("post", "/api/v1/stores", SES_ALL, { code: "RTV104", name: "New" })).status).toBe(201);
  });

  it("renaming the company needs all-store access", async () => {
    if (!env) return;
    expect((await call("patch", `/api/v1/tenants/${TENANT_A}`, SES_ALL, { name: "Company" })).status).toBe(200);
    expect((await call("patch", `/api/v1/tenants/${TENANT_A}`, SES_ADMIN_SPEC, { name: "Other" })).status).toBe(403);
    expect(await one("SELECT name FROM tenants WHERE id = $1", [TENANT_A])).toEqual({ name: "Company" });
  });
});

describe("RTV-105 members", () => {
  const ONLY_X = { store_access_kind: "specific", store_ids: [STORE_A_X] };

  it.each([
    ["every store", MEMBER_ALL],
    ["another store", MEMBER_Y],
    ["another store beside a shared one", MEMBER_XY],
  ])("a member of %s: change and removal are a 403, audited, and nothing changes", async (_label, member) => {
    if (!env) return;
    const row = async (): Promise<unknown> =>
      await one(
        `SELECT m.store_access_kind, m.revoked_at,
                (SELECT count(*)::int FROM store_access s WHERE s.membership_id = m.id) AS stores
           FROM memberships m WHERE m.id = $1`,
        [member],
      );
    const before = await row();
    expect((await call("patch", `/api/v1/memberships/${member}`, SES_ADMIN_SPEC, ONLY_X)).status).toBe(403);
    expect((await call("delete", `/api/v1/memberships/${member}`, SES_ADMIN_SPEC)).status).toBe(403);
    expect(await row()).toEqual(before);
    expect(
      await one(
        `SELECT count(*)::int AS n FROM audit_events
          WHERE target_id = $1 AND action = 'membership.change_refused' AND metadata->>'reason' = 'member_beyond_actor'`,
        [member],
      ),
    ).toEqual({ n: 2 });
  });

  it("a member of their own stores only is theirs to change and remove", async () => {
    if (!env) return;
    const changed = await call("patch", `/api/v1/memberships/${MEMBER_X}`, SES_ADMIN_SPEC, ONLY_X);
    expect(changed.status).toBe(200);
    expect((await call("delete", `/api/v1/memberships/${MEMBER_X2}`, SES_ADMIN_SPEC)).status).toBe(204);
  });

  it("an all-store admin still removes anyone but an owner", async () => {
    if (!env) return;
    expect((await call("delete", `/api/v1/memberships/${MEMBER_Y}`, SES_ALL)).status).toBe(204);
  });
});
