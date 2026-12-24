/**
 * RTV-59: `0168_purchase_orders` migration test, on a real PostgreSQL, applied on top of every earlier migration with
 * tenants, a purchasing setting and a goods receipt already present (the UPGRADE path):
 *   - existing settings keep purchase orders off and existing receipts name no order;
 *   - an order's status and end belong together, its expected date is not before the order; a product is on it once and
 *     never received above the ordered quantity;
 *   - a receipt's order is one of its own store and tenant, and a line's order fields are whole;
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing, no foreign write, no delete;
 *   - the down refuses while an order exists (also as a NOSUPERUSER owner under FORCE RLS), otherwise drops everything,
 *     re-runs, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0168_purchase_orders.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0168_purchase_orders.down.sql"), "utf8");

const id = (n: string): string => `01680000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const STORE_A2 = id("0a102");
const ACTOR = id("0c001");
const SUPPLIER_A = id("0a201");
const RECEIPT_A = id("0a301");
const PRODUCT_A = id("0a401");
const PRODUCT_A2 = id("0a402");

const ORDERS = "purchase_orders";
const LINES = "purchase_order_lines";

let env: PgTestEnv | null = null;
let seq = 0;
const guard = (): PgTestEnv => env!;
const skip = (): boolean => env === null;
const nextId = (): string => `01680000-0000-7000-8000-00000001${String((seq += 1)).padStart(4, "0")}`;

type Q = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

interface OrderOver {
  readonly tenant?: string;
  readonly expected?: string | null;
  readonly status?: string;
  readonly ended?: boolean;
}

async function insertOrder(c: Q, o: OrderOver = {}): Promise<string> {
  const order = nextId();
  const ended = o.ended ?? (o.status === "closed" || o.status === "cancelled");
  await c.query(
    `INSERT INTO ${ORDERS} (id, tenant_id, store_id, supplier_id, supplier_name, order_date, expected_date, currency_code,
                            total_cost, status, ended_at, ended_by, created_by)
     VALUES ($1, $2, $3, $4, 'S', '2026-12-10', $5, 'EGP', 20, $6, $7, $8, $9)`,
    [
      order,
      o.tenant ?? TENANT_A,
      STORE_A,
      SUPPLIER_A,
      o.expected ?? null,
      o.status ?? "open",
      ended ? new Date().toISOString() : null,
      ended ? ACTOR : null,
      ACTOR,
    ],
  );
  return order;
}

async function insertLine(
  c: Q,
  order: string,
  o: { tenant?: string; seq?: number; product?: string; quantity?: string; received?: string } = {},
): Promise<string> {
  const line = nextId();
  await c.query(
    `INSERT INTO ${LINES} (id, tenant_id, order_id, line_seq, tenant_product_ref, product_name, quantity, stocking_unit,
                           unit_cost, line_cost, received_quantity)
     VALUES ($1, $2, $3, $4, $5, 'P', $6, 'each', 2, 20, $7)`,
    [line, o.tenant ?? TENANT_A, order, o.seq ?? 1, o.product ?? PRODUCT_A, o.quantity ?? "10", o.received ?? "0"],
  );
  return line;
}

const insertReceipt = (c: Q, store: string, order: string): Promise<unknown> =>
  c.query(
    `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, currency_code, total_cost,
                                 created_by, purchase_order_id)
     VALUES ($1, $2, $3, $4, 'S', '2026-12-11', 'EGP', 1, $5, $6)`,
    [nextId(), TENANT_A, store, SUPPLIER_A, ACTOR, order],
  );

async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  const a = pgEnv.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'po-a', 'PO A', 'EGP'), ($2, 'po-b', 'PO B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'a1', 'A1'), ($2, $3, 'a2', 'A2')`, [STORE_A, STORE_A2, TENANT_A]);
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'po-actor@fixture.invalid', NULL)`, [ACTOR]);
  await a.query(`INSERT INTO suppliers (id, tenant_id, name, active, created_by) VALUES ($1, $2, 'S', true, $3)`, [SUPPLIER_A, TENANT_A, ACTOR]);
  await a.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     VALUES ($1, $3, 'P', 'standard', $4, $4), ($2, $3, 'P2', 'standard', $4, $4)`,
    [PRODUCT_A, PRODUCT_A2, TENANT_A, ACTOR],
  );
  await a.query(
    `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by) VALUES ($1, true, now(), $2)`,
    [TENANT_A, ACTOR],
  );
  await a.query(
    `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, currency_code, total_cost, created_by)
     VALUES ($1, $2, $3, $4, 'S', '2026-12-03', 'EGP', 12.5, $5)`,
    [RECEIPT_A, TENANT_A, STORE_A, SUPPLIER_A, ACTOR],
  );
}

/** Run the down on its own connection (it has its own BEGIN, so a refusal leaves that session aborted). */
async function runDown(role: string | null = null): Promise<string | null> {
  const client = await guard().admin.connect();
  try {
    if (role !== null) await client.query(`SET ROLE ${role}`);
    return await errorCode(() => client.query(downSql));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

const expectConstraint = (work: Promise<unknown>, constraint: string): Promise<void> => expect(work).rejects.toMatchObject({ constraint });

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await seedBefore(env);
  await env.admin.query(upSql);
  // Re-grant after 0168: the helper's GRANT ON ALL TABLES covers only the tables that exist when it runs.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip()) return;
  await guard().admin.query(`DELETE FROM goods_receipt_lines`);
  await guard().admin.query(`DELETE FROM goods_receipts WHERE id <> $1`, [RECEIPT_A]);
  await guard().admin.query(`DELETE FROM ${LINES}`);
  await guard().admin.query(`DELETE FROM ${ORDERS}`);
});

describe("0168: objects and the upgrade", () => {
  it("both tables are RLS enabled + forced with read, insert and update policies only", async () => {
    if (skip()) return;
    for (const t of [ORDERS, LINES]) {
      const r = await guard().admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [t]);
      expect({ t, ...r.rows[0] }).toEqual({ t, relrowsecurity: true, relforcerowsecurity: true });
      const p = await guard().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [t]);
      expect({ t, cmds: p.rows.map((x) => x.cmd) }).toEqual({ t, cmds: ["INSERT", "SELECT", "UPDATE"] });
    }
  });

  it("an existing setting stays off and an existing receipt names no order", async () => {
    if (skip()) return;
    const s = await guard().admin.query(`SELECT posting_enabled, orders_enabled, orders_changed_at, orders_changed_by FROM tenant_purchasing_settings`);
    expect(s.rows).toEqual([{ posting_enabled: true, orders_enabled: false, orders_changed_at: null, orders_changed_by: null }]);
    const r = await guard().admin.query(`SELECT purchase_order_id FROM goods_receipts WHERE id = $1`, [RECEIPT_A]);
    expect(r.rows).toEqual([{ purchase_order_id: null }]);
  });
});

describe("0168: constraints", () => {
  it("the switch is on only with who and when", async () => {
    if (skip()) return;
    const c = "tenant_purchasing_settings_orders_change_whole";
    const set = (sql: string): Promise<unknown> => guard().admin.query(`UPDATE tenant_purchasing_settings SET ${sql}`);
    await expectConstraint(set(`orders_enabled = true`), c);
    await expectConstraint(set(`orders_changed_at = now()`), c);
  });

  it("an order has a known status, its end only when closed or cancelled, and no expected date before the order", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertOrder(a, { expected: "2026-12-10" });
    await insertOrder(a, { status: "closed" });
    await insertOrder(a, { status: "cancelled" });
    await expectConstraint(insertOrder(a, { expected: "2026-12-09" }), "purchase_orders_expected_not_before_order");
    await expectConstraint(insertOrder(a, { status: "draft" }), "purchase_orders_status_allowed");
    await expectConstraint(insertOrder(a, { status: "closed", ended: false }), "purchase_orders_end_whole");
    await expectConstraint(insertOrder(a, { status: "received", ended: true }), "purchase_orders_end_whole");
    await expectConstraint(insertOrder(a, { tenant: TENANT_B }), "fk_purchase_orders_store");
  });

  it("a product is on an order once and never received above the ordered quantity", async () => {
    if (skip()) return;
    const a = guard().admin;
    const order = await insertOrder(a);
    await insertLine(a, order, { received: "10" });
    await expectConstraint(insertLine(a, order, { seq: 2 }), "uq_purchase_order_lines_product");
    const second = { seq: 2, product: PRODUCT_A2 };
    await expectConstraint(insertLine(a, order, { ...second, received: "10.0001" }), "purchase_order_lines_received_range");
    await expectConstraint(insertLine(a, order, { ...second, quantity: "0" }), "purchase_order_lines_quantity_positive");
    await expectConstraint(insertLine(a, order, { ...second, tenant: TENANT_B }), "fk_purchase_order_lines_order");
  });

  it("a receipt names an order of its own store, and a receipt line's order fields are whole", async () => {
    if (skip()) return;
    const a = guard().admin;
    const order = await insertOrder(a);
    const line = await insertLine(a, order);
    await insertReceipt(a, STORE_A, order);
    await expectConstraint(insertReceipt(a, STORE_A2, order), "fk_goods_receipts_purchase_order");
    const receiptLine = (orderLine: string | null, counted: string | null): Promise<unknown> =>
      a.query(
        `INSERT INTO goods_receipt_lines (id, tenant_id, receipt_id, line_seq, tenant_product_ref, product_name, quantity, stocking_unit,
                                          unit_cost, line_cost, movement_id, purchase_order_line_id, order_counted_quantity)
         VALUES (gen_random_uuid(), $1, $2, 1, $3, 'P', 5, 'each', 1, 5, gen_random_uuid(), $4, $5)`,
        [TENANT_A, RECEIPT_A, PRODUCT_A, orderLine, counted],
      );
    await expectConstraint(receiptLine(line, null), "goods_receipt_lines_order_whole");
    await expectConstraint(receiptLine(null, "1"), "goods_receipt_lines_order_whole");
    await expectConstraint(receiptLine(line, "5.0001"), "goods_receipt_lines_order_counted_range");
  });
});

describe("0168: tenant isolation under FORCE RLS as the app role", () => {
  it("reads and writes only the own tenant; an empty or unset GUC sees nothing; nothing is deleted", async () => {
    if (skip()) return;
    const order = await insertOrder(guard().admin);
    await insertLine(guard().admin, order);
    for (const [t, change] of [
      [ORDERS, "total_cost = 1"],
      [LINES, "received_quantity = 1"],
    ] as const) {
      const count = (guc: string | null): Promise<number> =>
        asApp(guard(), guc, async (c) => (await c.query(`SELECT 1 FROM ${t}`)).rowCount ?? 0);
      expect({ t, seen: [await count(TENANT_A), await count(TENANT_B), await count(""), await count(null)] }).toEqual({ t, seen: [1, 0, 0, 0] });
      const changed = async (guc: string): Promise<number | null> =>
        (await asApp(guard(), guc, (c) => c.query(`UPDATE ${t} SET ${change}`))).rowCount;
      expect({ t, changed: [await changed(TENANT_B), await changed(TENANT_A)] }).toEqual({ t, changed: [0, 1] });
      expect((await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM ${t}`))).rowCount).toBe(0);
    }
    await expect(asApp(guard(), TENANT_B, (c) => insertOrder(c))).rejects.toMatchObject({ code: "42501" });
    await expect(asApp(guard(), TENANT_B, (c) => insertLine(c, order, { seq: 2, product: PRODUCT_A2 }))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("0168: down and up again", () => {
  it("refuses while an order exists, also as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    await insertOrder(guard().admin, { status: "cancelled" });
    const owner = {
      role: "rtv59_migration_owner",
      tables: [ORDERS, LINES, "tenants", "goods_receipts", "goods_receipt_lines", "tenant_purchasing_settings"],
      functions: [],
    };
    expect([await runDown(), await asMigrationOwner(guard(), owner, () => runDown(owner.role))]).toEqual(["P0001", "P0001"]);
    expect((await guard().admin.query(`SELECT to_regclass('${ORDERS}') AS t`)).rows[0]).toEqual({ t: ORDERS });
  });

  it("drops everything without an order, re-runs, and the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    const added = async (): Promise<number | null> =>
      (
        await a.query(
          `SELECT 1 FROM information_schema.columns
            WHERE column_name IN ('orders_enabled', 'orders_changed_at', 'orders_changed_by', 'purchase_order_id', 'purchase_order_line_id', 'order_counted_quantity')`,
        )
      ).rowCount;
    expect(await added()).toBe(6);
    expect(await runDown()).toBeNull();
    for (const t of [ORDERS, LINES]) expect((await a.query(`SELECT to_regclass($1) AS t`, [t])).rows[0]).toEqual({ t: null });
    expect(await added()).toBe(0);
    expect(await runDown()).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
    expect(await added()).toBe(6);
  });
});
