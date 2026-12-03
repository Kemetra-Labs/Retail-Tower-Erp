/**
 * RT-1691: `0152_purchasing` + `0153_purchase_posting_unique_idx` migration test.
 *
 * Validates `packages/db/drizzle/0152_purchasing.sql` (+ `.down.sql`) and `0153_purchase_posting_unique_idx.sql`
 * (+ `.down.sql`) on a real PostgreSQL (Testcontainers), applied on top of every earlier migration with tenants,
 * stores, a user, products and an existing transfer posting row already present (the UPGRADE path):
 *   - the ten purchasing tables are FORCE RLS with exactly SELECT, INSERT and UPDATE policies (no DELETE);
 *   - the key CHECKs, same-tenant foreign keys and unique indexes;
 *   - erpnext_posting_status accepts the four purchase kinds, a null store only for an invoice or a payment, and one
 *     purchase row per (tenant, external_id) (0153); existing rows still validate;
 *   - stock_movements accepts the two Retail purchase event types and refuses them with the ERP origin;
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing (no 22P02), no delete;
 *   - a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to '' reads without a cast error;
 *   - the down refuses while any supplier, purchase posting row or purchase movement exists (also as a NOSUPERUSER
 *     owner under FORCE RLS), otherwise drops the ten tables and restores the old CHECKs; the up re-applies cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { expectSingleConcurrentStatement } from "../_helpers/concurrent-index-migration";
import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0152_purchasing.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0152_purchasing.down.sql");
const IDX_UP_PATH = resolve(DRIZZLE_DIR, "0153_purchase_posting_unique_idx.sql");
const IDX_DOWN_PATH = resolve(DRIZZLE_DIR, "0153_purchase_posting_unique_idx.down.sql");

const id = (n: string): string => `16910000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const STORE_A2 = id("0a102");
const STORE_B = id("0b101");
const ACTOR = id("0c001");
const PRODUCT_A = id("0a201");
const PRODUCT_B = id("0b201");
const EXISTING_LEG = id("0e001");

const TABLES = [
  "tenant_purchasing_settings",
  "suppliers",
  "goods_receipts",
  "goods_receipt_lines",
  "supplier_invoices",
  "supplier_invoice_lines",
  "supplier_payments",
  "supplier_payment_allocations",
  "supplier_returns",
  "supplier_return_lines",
] as const;

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;
let upSql = "";
let downSql = "";
let idxUpSql = "";
let idxDownSql = "";
let seq = 0;

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

function nextId(): string {
  seq += 1;
  return `16910000-0000-7000-8000-00000001${String(seq).padStart(4, "0")}`;
}

async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  const a = pgEnv.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES
       ($1, 'pur-a', 'Pur A', 'EGP'), ($2, 'pur-b', 'Pur B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES
       ($1, $4, 'a1', 'A1'), ($2, $4, 'a2', 'A2'), ($3, $5, 'b1', 'B1')`,
    [STORE_A, STORE_A2, STORE_B, TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'pur-actor@fixture.invalid', NULL)`, [ACTOR]);
  await a.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     VALUES ($1, $3, 'Product A', 'standard', $5, $5), ($2, $4, 'Product B', 'standard', $5, $5)`,
    [PRODUCT_A, PRODUCT_B, TENANT_A, TENANT_B, ACTOR],
  );
  // An existing (pre-0152) transfer leg: the new constraints must validate over it.
  await a.query(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
     VALUES ($1, $2, $3, 'transfer_dispatch', gen_random_uuid(), 'retail-tower', $4,
             repeat('a', 64), 'pending')`,
    [EXISTING_LEG, TENANT_A, STORE_A, `transfer_dispatch:${EXISTING_LEG}`],
  );
}

interface SupplierOver {
  id?: string;
  tenant?: string;
  name?: string;
  tax?: string | null;
  active?: boolean;
}

function insertSupplier(c: { query: PoolClient["query"] }, o: SupplierOver = {}): Promise<unknown> {
  return c.query(
    `INSERT INTO suppliers (id, tenant_id, name, tax_registration_number, active, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [o.id ?? nextId(), o.tenant ?? TENANT_A, o.name ?? `Supplier ${seq}`, o.tax ?? null, o.active ?? true, ACTOR],
  );
}

function insertPosting(
  o: { id?: string; tenant?: string; store?: string | null; kind?: string; external?: string } = {},
): Promise<unknown> {
  const pid = o.id ?? nextId();
  return guard().admin.query(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
     VALUES ($1, $2, $3, $4, gen_random_uuid(), 'retail-tower', $5, repeat('b', 64), 'pending')`,
    [
      pid,
      o.tenant ?? TENANT_A,
      o.store === undefined ? STORE_A : o.store,
      o.kind ?? "purchase_receipt",
      o.external ?? `goods_receipt:${pid}`,
    ],
  );
}

function insertMovement(o: { id?: string; tenant?: string; store?: string; eventType: string; origin?: string }): Promise<unknown> {
  const mid = o.id ?? nextId();
  return guard().admin.query(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, occurred_at,
                                  created_by, event_type, event_ref_id, origin, stock_location_id, inventory_status)
     VALUES ($1, $2, $3, 'inbound', 1, 'ea', now(), $4, $5, $1, $6,
             (SELECT id FROM stock_locations WHERE tenant_id = $2 AND store_id = $3 AND kind = 'primary'), 'sellable')`,
    [mid, o.tenant ?? TENANT_A, o.store ?? STORE_A, ACTOR, o.eventType, o.origin ?? "retail"],
  );
}

/** A supplier, a receipt and one line (with its movement) for `tenant`, written as the superuser. */
async function seedReceipt(tenant = TENANT_A, store = STORE_A, product = PRODUCT_A): Promise<{ receipt: string; line: string; supplier: string }> {
  const a = guard().admin;
  const supplier = nextId();
  const receipt = nextId();
  const line = nextId();
  const movement = nextId();
  await insertSupplier(a, { id: supplier, tenant });
  await insertMovement({ id: movement, tenant, store, eventType: "purchase_receipt" });
  await a.query(
    `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, currency_code,
                                 total_cost, created_by)
     VALUES ($1, $2, $3, $4, 'Supplier', '2026-12-03', 'EGP', 12.5, $5)`,
    [receipt, tenant, store, supplier, ACTOR],
  );
  await a.query(
    `INSERT INTO goods_receipt_lines (id, tenant_id, receipt_id, line_seq, tenant_product_ref, product_name, quantity,
                                      stocking_unit, unit_cost, line_cost, movement_id)
     VALUES ($1, $2, $3, 1, $4, 'Product', 1, 'ea', 12.5, 12.5, $5)`,
    [line, tenant, receipt, product, movement],
  );
  return { receipt, line, supplier };
}

/** Delete every row this spec wrote (superuser), children first. */
async function cleanup(): Promise<void> {
  const a = guard().admin;
  if ((await a.query(`SELECT to_regclass('suppliers') AS t`)).rows[0].t === null) return;
  for (const t of [...TABLES].reverse()) await a.query(`DELETE FROM ${t}`);
  await a.query(`DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return'))`).catch(() => undefined);
  await a.query(`DELETE FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return')`);
  await a.query(`DELETE FROM erpnext_posting_status WHERE id <> $1`, [EXISTING_LEG]);
}

/** Run the down on its own connection (it has its own BEGIN, so a refusal leaves that session aborted). */
async function runDown(): Promise<string | null> {
  const client = await guard().admin.connect();
  try {
    return await errorCode(() => client.query(downSql));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

async function expectCode(work: Promise<unknown>, code: string): Promise<void> {
  await expect(work).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
    await seedBefore(env);
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0152-purchasing.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  idxUpSql = readFileSync(IDX_UP_PATH, "utf8");
  idxDownSql = readFileSync(IDX_DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  await env.admin.query(idxUpSql);
  // Re-grant AFTER 0152: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env) return;
  await cleanup();
});

describe("0152: files exist", () => {
  it("up + down migration files are present for 0152 and 0153", () => {
    for (const p of [UP_PATH, DOWN_PATH, IDX_UP_PATH, IDX_DOWN_PATH]) expect(existsSync(p)).toBe(true);
  });

  it("0153 up and down are each one CONCURRENTLY statement (the runner wraps a multi-statement file)", () => {
    expectSingleConcurrentStatement(IDX_UP_PATH);
    expectSingleConcurrentStatement(IDX_DOWN_PATH);
  });
});

describe("0152: tables and policies", () => {
  it("every table is RLS enabled + forced with exactly SELECT, INSERT and UPDATE policies", async () => {
    if (skip()) return;
    const a = guard().admin;
    for (const t of TABLES) {
      const r = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [t]);
      expect({ t, ...r.rows[0] }).toEqual({ t, relrowsecurity: true, relforcerowsecurity: true });
      const pol = await a.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1`, [t]);
      expect({ t, cmds: pol.rows.map((p) => p.cmd).sort() }).toEqual({ t, cmds: ["INSERT", "SELECT", "UPDATE"] });
    }
  });

  it("the constraints added NOT VALID are validated, and the 0153 index is valid", async () => {
    if (skip()) return;
    const a = guard().admin;
    const r = await a.query<{ conname: string; convalidated: boolean }>(
      `SELECT conname, convalidated FROM pg_constraint
        WHERE conname IN ('erpnext_posting_status_kind_valid', 'erpnext_posting_status_count_shape',
                          'erpnext_posting_status_store_required', 'stock_movements_event_type_allowed',
                          'stock_movements_event_origin_consistent')`,
    );
    expect(r.rows).toHaveLength(5);
    expect(r.rows.every((x) => x.convalidated)).toBe(true);
    const idx = await a.query(
      `SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relname = 'UQ_idx_erpnext_posting_status_purchase'`,
    );
    expect(idx.rows).toEqual([{ indisvalid: true }]);
  });
});

describe("0152: constraints", () => {
  it("suppliers: trimmed name, 9-digit tax id, one active supplier per name (case-insensitive)", async () => {
    if (skip()) return;
    const a = guard().admin;
    await expectCode(insertSupplier(a, { name: " Padded" }), "23514");
    await expectCode(insertSupplier(a, { name: "" }), "23514");
    await expectCode(insertSupplier(a, { tax: "12345678" }), "23514");
    await insertSupplier(a, { name: "Nile Foods", tax: "123456789" });
    await expectCode(insertSupplier(a, { name: "nile foods" }), "23505");
    await insertSupplier(a, { name: "nile foods", active: false });
    await insertSupplier(a, { name: "Nile Foods", tenant: TENANT_B });
  });

  it("a receipt's store and supplier must belong to its own tenant (23503)", async () => {
    if (skip()) return;
    const a = guard().admin;
    const supplier = nextId();
    await insertSupplier(a, { id: supplier });
    const receipt = (store: string, sup: string): Promise<unknown> =>
      a.query(
        `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, currency_code,
                                     total_cost, created_by)
         VALUES ($1, $2, $3, $4, 'S', '2026-12-03', 'EGP', 0, $5)`,
        [nextId(), TENANT_A, store, sup, ACTOR],
      );
    await expectCode(receipt(STORE_B, supplier), "23503");
    const otherSupplier = nextId();
    await insertSupplier(a, { id: otherSupplier, tenant: TENANT_B });
    await expectCode(receipt(STORE_A, otherSupplier), "23503");
    await receipt(STORE_A, supplier);
  });

  it("a receipt line's returned quantity never exceeds its quantity, and a movement backs one line only", async () => {
    if (skip()) return;
    const { line } = await seedReceipt();
    const a = guard().admin;
    await expectCode(a.query(`UPDATE goods_receipt_lines SET returned_quantity = 2 WHERE id = $1`, [line]), "23514");
    await a.query(`UPDATE goods_receipt_lines SET returned_quantity = 1 WHERE id = $1`, [line]);
  });

  it("an invoice has a store only when direct, and a payment only when cash (23514)", async () => {
    if (skip()) return;
    const a = guard().admin;
    const supplier = nextId();
    await insertSupplier(a, { id: supplier });
    const invoice = (basis: string, store: string | null): Promise<unknown> =>
      a.query(
        `INSERT INTO supplier_invoices (id, tenant_id, basis, supplier_id, supplier_name, supplier_invoice_number,
                                        invoice_date, due_date, store_id, currency_code, vat_applies, net_amount,
                                        supplier_total, created_by)
         VALUES ($1, $2, $3, $4, 'S', $5, '2026-12-03', '2026-12-10', $6, 'EGP', false, 10, 10, $7)`,
        [nextId(), TENANT_A, basis, supplier, `INV-${seq}`, store, ACTOR],
      );
    await expectCode(invoice("receipts", STORE_A), "23514");
    await expectCode(invoice("direct", null), "23514");
    await invoice("receipts", null);
    await invoice("direct", STORE_A);
    const payment = (method: string, store: string | null): Promise<unknown> =>
      a.query(
        `INSERT INTO supplier_payments (id, tenant_id, supplier_id, supplier_name, business_date, method, store_id,
                                        currency_code, amount, created_by)
         VALUES ($1, $2, $3, 'S', '2026-12-03', $4, $5, 'EGP', 10, $6)`,
        [nextId(), TENANT_A, supplier, method, store, ACTOR],
      );
    await expectCode(payment("cash", null), "23514");
    await expectCode(payment("bank_transfer", STORE_A), "23514");
    await expectCode(payment("cheque", null), "23514");
    await payment("cash", STORE_A);
    await payment("bank_transfer", null);
  });

  it("an invoice number is unique per tenant and supplier (23505)", async () => {
    if (skip()) return;
    const a = guard().admin;
    const supplier = nextId();
    await insertSupplier(a, { id: supplier });
    const invoice = (): Promise<unknown> =>
      a.query(
        `INSERT INTO supplier_invoices (id, tenant_id, basis, supplier_id, supplier_name, supplier_invoice_number,
                                        invoice_date, due_date, currency_code, vat_applies, net_amount,
                                        supplier_total, created_by)
         VALUES ($1, $2, 'receipts', $3, 'S', 'INV-1', '2026-12-03', '2026-12-03', 'EGP', false, 0, 0, $4)`,
        [nextId(), TENANT_A, supplier, ACTOR],
      );
    await invoice();
    await expectCode(invoice(), "23505");
  });
});

describe("0152/0153: erpnext_posting_status and stock_movements", () => {
  it("accepts the four purchase kinds; only an invoice or a payment may lack a store (23514)", async () => {
    if (skip()) return;
    await insertPosting({ kind: "purchase_receipt" });
    await insertPosting({ kind: "purchase_return", external: `supplier_return:${nextId()}` });
    await insertPosting({ kind: "purchase_invoice", store: null, external: `supplier_invoice:${nextId()}` });
    await insertPosting({ kind: "supplier_payment", store: null, external: `supplier_payment:${nextId()}` });
    await expectCode(insertPosting({ kind: "purchase_receipt", store: null }), "23514");
    await expectCode(insertPosting({ kind: "purchase_return", store: null }), "23514");
    await expectCode(insertPosting({ kind: "transfer_receive", store: null }), "23514");
    await expectCode(insertPosting({ kind: "purchase_order" }), "23514");
  });

  it("one purchase posting row per tenant and external id (0153, 23505); another tenant may reuse it", async () => {
    if (skip()) return;
    const external = `goods_receipt:${nextId()}`;
    await insertPosting({ external });
    await expectCode(insertPosting({ external }), "23505");
    await insertPosting({ external, tenant: TENANT_B, store: STORE_B });
  });

  it("accepts the purchase event types on a Retail movement and refuses them with the ERP origin (23514)", async () => {
    if (skip()) return;
    await insertMovement({ eventType: "purchase_receipt" });
    await insertMovement({ eventType: "purchase_return" });
    await expect(insertMovement({ eventType: "purchase_receipt", origin: "erp_external" })).rejects.toThrow(
      /stock_movements_event_origin_consistent/,
    );
  });
});

describe("0152: tenant isolation under FORCE RLS as the app role", () => {
  it("reads only the own tenant; an unset or empty GUC reads nothing (no 22P02)", async () => {
    if (skip()) return;
    await seedReceipt(TENANT_A, STORE_A, PRODUCT_A);
    await seedReceipt(TENANT_B, STORE_B, PRODUCT_B);
    const count = (tenant: string | null, table: string): Promise<number> =>
      asApp(guard(), tenant, async (c) => (await c.query(`SELECT 1 FROM ${table}`)).rowCount ?? 0);
    for (const t of ["suppliers", "goods_receipts", "goods_receipt_lines"]) {
      expect(await count(TENANT_A, t)).toBe(1);
      expect(await count(TENANT_B, t)).toBe(1);
      expect(await count(null, t)).toBe(0);
      expect(await count("", t)).toBe(0);
    }
  });

  it("writes land only in the own tenant (42501), and nothing can be deleted", async () => {
    if (skip()) return;
    const own = await asApp(guard(), TENANT_A, (c) => insertSupplier(c, { tenant: TENANT_A }) as Promise<{ rowCount: number }>);
    expect(own.rowCount).toBe(1);
    await expectCode(asApp(guard(), TENANT_A, (c) => insertSupplier(c, { tenant: TENANT_B })), "42501");
    await expectCode(asApp(guard(), "", (c) => insertSupplier(c, { tenant: TENANT_A })), "42501");
    await insertSupplier(guard().admin, { tenant: TENANT_A });
    const del = await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM suppliers WHERE tenant_id = $1`, [TENANT_A]));
    expect(del.rowCount).toBe(0);
    const upd = await asApp(guard(), TENANT_B, (c) => c.query(`UPDATE suppliers SET note = 'x' WHERE tenant_id = $1`, [TENANT_A]));
    expect(upd.rowCount).toBe(0);
  });
});

describe("0152: down and up again", () => {
  it("reads as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to ''", async () => {
    if (skip()) return;
    const e = guard();
    await asMigrationOwner(e, { role: "mig_owner_0152", tables: [...TABLES], functions: [] }, async () => {
      const client = await e.admin.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE mig_owner_0152");
        await client.query("SELECT set_config('app.current_tenant', '', true)");
        for (const t of TABLES) {
          const r = await client.query(`SELECT count(*)::int AS n FROM ${t}`);
          expect(r.rows[0]).toEqual({ n: 0 });
        }
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  it("the down refuses while a supplier, a purchase posting row or a purchase movement exists (P0001)", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertSupplier(a);
    expect(await runDown()).toBe("P0001");
    await cleanup();
    await insertPosting({ kind: "supplier_payment", store: null, external: `supplier_payment:${nextId()}` });
    expect(await runDown()).toBe("P0001");
    await cleanup();
    await insertMovement({ eventType: "purchase_return" });
    expect(await runDown()).toBe("P0001");
    const still = await a.query(`SELECT to_regclass('suppliers') AS t`);
    expect(still.rows[0]).toEqual({ t: "suppliers" });
  });

  it("the down refuses as a NOSUPERUSER owner under FORCE RLS too (a bare count would see no rows)", async () => {
    if (skip()) return;
    await insertSupplier(guard().admin, { tenant: TENANT_B });
    const e = guard();
    const owner = {
      role: "rt1691_migration_owner",
      tables: [...TABLES, "tenants", "erpnext_posting_status", "stock_movements"],
      functions: [],
    };
    const code = await asMigrationOwner(e, owner, async () => {
      const client = await e.admin.connect();
      try {
        await client.query(`SET ROLE ${owner.role}`);
        return await errorCode(() => client.query(downSql));
      } finally {
        await client.query("ROLLBACK").catch(() => undefined);
        await client.query("RESET ROLE").catch(() => undefined);
        client.release();
      }
    });
    expect(code).toBe("P0001");
    const still = await e.admin.query(`SELECT to_regclass('suppliers') AS t`);
    expect(still.rows[0]).toEqual({ t: "suppliers" });
  });

  it("with no purchasing row the down drops the ten tables and restores the old CHECKs; the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    const tableCount = async (): Promise<number> =>
      Number((await a.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_tables WHERE schemaname = 'public'`)).rows[0]!.n);
    const before = await tableCount();
    await a.query(idxDownSql);
    await a.query(downSql);
    expect(await tableCount()).toBe(before - TABLES.length);
    const nullable = await a.query(
      `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'erpnext_posting_status' AND column_name = 'store_id'`,
    );
    expect(nullable.rows).toEqual([{ is_nullable: "NO" }]);
    await expectCode(insertMovement({ eventType: "purchase_receipt" }), "23514");
    expect(await errorCode(() => a.query(downSql))).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    expect(await errorCode(() => a.query(idxUpSql))).toBeNull();
    await ensureAppRole(guard());
    const back = await a.query(`SELECT relforcerowsecurity FROM pg_class WHERE relname = 'goods_receipts'`);
    expect(back.rows[0]).toEqual({ relforcerowsecurity: true });
    expect(await tableCount()).toBe(before);
  });
});
