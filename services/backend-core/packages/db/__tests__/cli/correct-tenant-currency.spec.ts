/**
 * RTV-162 — the support command that moves a USD tenant to EGP. Real Postgres (full schema); the
 * command runs as the non-superuser app role, so FORCE RLS decides what it can see. Proves: a dry
 * run writes nothing; an apply corrects a tenant without money records and audits it; prices already
 * in EGP do not block it, prices in another currency (the store overrides included) do; a voucher or
 * a goods document blocks it; another tenant's records do not count and are never touched.
 */
import { randomUUID } from "node:crypto";

import { Client } from "pg";

import {
  correctTenantCurrency,
  parseArgs,
  TenantCurrencyRefusedError,
  tenantCurrencyColumns,
  type CorrectTenantCurrencyResult,
} from "../../src/cli/correct-tenant-currency";
import {
  APP_ROLE_NAME,
  APP_ROLE_PASSWORD,
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../_helpers/postgres-container";

let env: PgTestEnv | null = null;
let seq = 0;
const actor = randomUUID();

function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}
const skip = (): boolean => env === null;

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    env = null;
  }
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

/** A tenant in the column default (USD) with one store. */
async function usdTenant(): Promise<{ tenantId: string; storeId: string }> {
  seq += 1;
  const tenantId = randomUUID();
  const storeId = randomUUID();
  await pg().admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'RTV-162')`, [tenantId, `rtv162-${seq}`]);
  await pg().admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'main', 'Main')`, [storeId, tenantId]);
  return { tenantId, storeId };
}

async function product(tenantId: string, currency: string): Promise<string> {
  const id = randomUUID();
  await pg().admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by)
     VALUES ($1, $2, 'P', 'standard', 10, $3, $4, $4)`,
    [id, tenantId, currency, actor],
  );
  return id;
}

async function voucher(tenantId: string): Promise<void> {
  await pg().admin.query(
    `INSERT INTO vouchers (id, tenant_id, batch_id, code_hash, amount_minor, currency_code, applies_to_all_stores, issued_by_user_id)
     VALUES ($1, $2, $3, $4, 100, 'USD', true, $5)`,
    [randomUUID(), tenantId, randomUUID(), randomUUID().replace(/-/g, "").repeat(2), actor],
  );
}

/** One run as the CLI does it: a fresh session as the app role. */
async function run(tenantId: string, apply: boolean): Promise<CorrectTenantCurrencyResult> {
  const { host, port } = pg();
  const client = new Client({ connectionString: `postgres://${APP_ROLE_NAME}:${APP_ROLE_PASSWORD}@${host}:${port}/test` });
  await client.connect();
  try {
    return await correctTenantCurrency(client, { tenantId, apply });
  } finally {
    await client.end();
  }
}

async function currencyOf(tenantId: string): Promise<string> {
  const r = await pg().admin.query<{ c: string }>(`SELECT default_currency_code AS c FROM tenants WHERE id = $1`, [tenantId]);
  return r.rows[0]!.c;
}

const audits = async (tenantId: string): Promise<unknown[]> =>
  (
    await pg().admin.query(`SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'tenant.currency_corrected'`, [
      tenantId,
    ])
  ).rows;

async function refusal(work: Promise<unknown>): Promise<TenantCurrencyRefusedError> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof TenantCurrencyRefusedError)) throw new Error(`expected a refusal, got ${String(err)}`);
  return err;
}

describe("correct-tenant-currency", () => {
  it("is a dry run by default and needs a tenant id", () => {
    const tenantId = randomUUID();
    expect(parseArgs(["--tenant", tenantId])).toEqual({ tenantId, apply: false });
    expect(parseArgs(["--tenant", tenantId, "--apply"])).toEqual({ tenantId, apply: true });
    for (const bad of [[], ["--apply"], ["--tenant", "x"], ["--tenant", tenantId, "--dryrun"]]) {
      expect(() => parseArgs(bad)).toThrow(/usage/);
    }
  });

  it("writes nothing in a dry run, then corrects an empty tenant once and audits it", async () => {
    if (skip()) return;
    const { tenantId } = await usdTenant();
    expect(await run(tenantId, false)).toEqual({ tenantId, from: "USD", to: "EGP", outcome: "would_correct" });
    expect(await currencyOf(tenantId)).toBe("USD");
    expect(await audits(tenantId)).toEqual([]);

    expect((await run(tenantId, true)).outcome).toBe("corrected");
    expect(await currencyOf(tenantId)).toBe("EGP");
    expect((await run(tenantId, true)).outcome).toBe("already_correct");
    expect(await audits(tenantId)).toEqual([{ metadata: { from: "USD", to: "EGP" } }]);
  });

  it("is not blocked by prices already in EGP, nor by another tenant's records", async () => {
    if (skip()) return;
    const other = await usdTenant();
    await voucher(other.tenantId);
    const { tenantId } = await usdTenant();
    await product(tenantId, "EGP");
    expect((await run(tenantId, true)).outcome).toBe("corrected");
    expect(await currencyOf(other.tenantId)).toBe("USD");
  });

  it("refuses a price in another currency, a store override included", async () => {
    if (skip()) return;
    const { tenantId, storeId } = await usdTenant();
    const productId = await product(tenantId, "EGP");
    await pg().admin.query(
      `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, price, currency_code, created_by, updated_by)
       VALUES ($1, $2, $3, $4, 9, 'USD', $5, $5)`,
      [randomUUID(), tenantId, storeId, productId, actor],
    );
    expect((await refusal(run(tenantId, true))).tables).toEqual(["store_product_overrides"]);
    expect(await currencyOf(tenantId)).toBe("USD");
  });

  it("refuses a tenant with a money document, in a dry run too", async () => {
    if (skip()) return;
    const { tenantId } = await usdTenant();
    await voucher(tenantId);
    for (const apply of [false, true]) {
      expect(await refusal(run(tenantId, apply))).toMatchObject({ code: "tenant_has_stored_currency", tables: ["vouchers"] });
    }
    expect(await currencyOf(tenantId)).toBe("USD");
    expect(await audits(tenantId)).toEqual([]);
  });

  it("refuses a quarantined sale even when its currency could not be read", async () => {
    if (skip()) return;
    const { tenantId, storeId } = await usdTenant();
    const deviceId = randomUUID();
    await pg().admin.query(`INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'Till', $4)`, [
      deviceId,
      tenantId,
      storeId,
      randomUUID(),
    ]);
    await pg().admin.query(
      `INSERT INTO sale_quarantine_items (tenant_id, store_id, device_id, source_system, external_id, idempotency_key,
         reason_kind, till_recorded_at, sale_body, facts_digest, summary_pos_total)
       VALUES ($1, $2, $3, 'pos', 'q-1', 'rtv162-quarantine-key', 'refused', now(), '{}'::jsonb, $4, '25.00')`,
      [tenantId, storeId, deviceId, "a".repeat(64)],
    );
    expect((await refusal(run(tenantId, true))).tables).toEqual(["sale_quarantine_items"]);
  });

  it("replaces only the old default, not a currency someone chose", async () => {
    if (skip()) return;
    const { tenantId } = await usdTenant();
    await pg().admin.query(`UPDATE tenants SET default_currency_code = 'SAR' WHERE id = $1`, [tenantId]);
    expect((await refusal(run(tenantId, true))).code).toBe("tenant_currency_not_correctable");
    expect(await currencyOf(tenantId)).toBe("SAR");
  });

  it("finds a record in another currency left in a tenant that is already in EGP", async () => {
    if (skip()) return;
    const { tenantId } = await usdTenant();
    expect((await run(tenantId, true)).outcome).toBe("corrected");
    await voucher(tenantId);
    expect(await refusal(run(tenantId, true))).toMatchObject({ code: "records_in_another_currency", tables: ["vouchers"] });
  });

  it("refuses a tenant that does not exist", async () => {
    if (skip()) return;
    expect((await refusal(run(randomUUID(), true))).code).toBe("tenant_not_found");
  });

  it("can read every table it checks: each has a tenant SELECT policy and FORCE is not hiding rows", async () => {
    if (skip()) return;
    const tables = [...new Set((await tenantCurrencyColumns(pg().admin)).map((c) => c.table))];
    expect(tables).toEqual(expect.arrayContaining(["sales", "goods_receipts", "vouchers", "purchase_orders", "tenant_products"]));
    const r = await pg().admin.query<{ table: string }>(
      `SELECT DISTINCT tablename AS "table" FROM pg_policies
        WHERE schemaname = 'public' AND permissive = 'PERMISSIVE' AND cmd IN ('SELECT', 'ALL')
          AND qual LIKE '%app.current_tenant%'`,
    );
    const readable = new Set(r.rows.map((x) => x.table));
    expect(tables.filter((t) => !readable.has(t))).toEqual([]);
  });
});
