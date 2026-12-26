/**
 * RTV-162 — a tenant created through `TenantsRepository.create` (the path of `createTenant` and of
 * self-signup) is in EGP, so its first goods receipt and voucher carry EGP. Real Postgres, the
 * NOBYPASSRLS app pool.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import type { MembershipRepository, ResolvedContext } from "../../src/context";
import { PurchasingService, type PurchasingCaller } from "../../src/purchasing/purchasing.service";
import { TenantsRepository } from "../../src/tenants/tenants.repository";
import { VouchersAdminService } from "../../src/vouchers-admin/vouchers-admin.service";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

let env: PgTestEnv | null = null;
let admin: Pool;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-162 tenant currency");
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end();
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RTV-162 the currency of a new tenant", () => {
  it("is EGP, and so are its first goods receipt and voucher", async () => {
    if (env === null) return;
    const [tenantId, storeId, userId, productId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await runWithTenantContext(env.app, { tenantId, isPlatformAdmin: true }, (client) =>
      new TenantsRepository().create(client, { id: tenantId, slug: "rtv162-new", name: "New shop" }),
    );
    expect((await admin.query(`SELECT default_currency_code AS c FROM tenants WHERE id = $1`, [tenantId])).rows).toEqual([
      { c: "EGP" },
    ]);
    await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv162@fixture.invalid')`, [userId]);
    await admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'main', 'Main')`, [storeId, tenantId]);
    await admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
       VALUES ($1, $2, 'P', 'standard', $3, $3)`,
      [productId, tenantId, userId],
    );

    const memberships = { findRoleCodeForUserInTenant: async () => "owner" } as unknown as MembershipRepository;
    const context = {
      userId,
      tenantId,
      storeId: null,
      isPlatformAdmin: false,
      source: "session",
      storeAccess: { kind: "all" },
    } as ResolvedContext;
    const caller: PurchasingCaller = { tenantId, userId, context, requestId: null };
    const purchasing = new PurchasingService(env.app, memberships);
    const supplier = await purchasing.createSupplier(caller, { name: "Nile Foods" });
    const receipt = await purchasing.createReceipt(caller, storeId, {
      supplierId: supplier["supplierId"] as string,
      businessDate: new Date().toISOString().slice(0, 10),
      lines: [{ tenantProductRef: productId, quantity: "1", stockingUnit: "each", unitCost: "2.50" }],
    });
    expect(receipt).toMatchObject({ currencyCode: "EGP" });

    const issued = await new VouchersAdminService(env.app, memberships).issue({
      tenantId,
      actorUserId: userId,
      requestId: null,
      context,
      body: { count: 1, amount_minor: 100, applies_to_all_stores: true },
    } as unknown as Parameters<VouchersAdminService["issue"]>[0]);
    expect(issued.vouchers.map((v) => v.currency_code)).toEqual(["EGP"]);
  });
});
