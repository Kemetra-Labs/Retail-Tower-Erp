/**
 * RTV-46: `0175_approval_request_kinds` on a real PostgreSQL 16, applied on top of every earlier migration with a waiting
 * write-off already present (the UPGRADE path).
 *
 *   - an earlier request is a write-off; an older API that names no kind writes one;
 *   - a short close names who dispatched the goods, and that person can never be its approver, also for a superuser;
 *   - a request of another kind never leaves a write-off record;
 *   - the new tables are written once and seen only by their tenant; the production grants are enough;
 *   - UP -> DOWN -> DOWN -> UP; the down REFUSES while a request of a new kind is stored, also as a NOSUPERUSER owner.
 *
 * Refusals are asserted by constraint name or message, so each test proves which rule fired.
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asApp, asMigrationOwner, inRolledBackTx, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const SQL_DIR = resolve(__dirname, "..", "..", "..", "..", "docs", "operations", "sql");
const UP_NAME = "0175_approval_request_kinds.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0175_approval_request_kinds.down.sql"), "utf8");

const id = (n: string): string => `01750000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a011");
const STORE_A2 = id("0a012");
const STORE_B = id("0b011");
const PRODUCT = id("0a021");
const SUPPLIER = id("0a031");
const RECEIPT = id("0a041");
const RECEIPT_LINE = id("0a051");
const TRANSFER = id("0a061");
const MOVEMENT = id("0a071");
const OLD_REQUEST = id("0a081");
const REQUEST = id("0a082");
const RECORDER = id("0a0a1");
const DISPATCHER = id("0a0a2");
const APPROVER = id("0a0a3");
const DOMAIN_ROLE = "rtv46_domain";
const OWNER_ROLE = "rtv46_owner";
const TABLES = ["supplier_return_requests", "supplier_return_request_lines", "transfer_short_close_requests"];

let env: PgTestEnv | null = null;
let locationA = "";
const guard = (): PgTestEnv => env!;
const skip = (): boolean => env === null;
type Q = Pick<PoolClient, "query">;
type Row = Record<string, unknown>;

/** What refused `fn`: the constraint name, else the message; null when it succeeded. */
async function refusal(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { constraint?: string; message: string };
    return e.constraint ?? e.message;
  }
}

/** `refusal` under a savepoint, so the transaction stays usable. */
async function sp(c: Q, fn: () => Promise<unknown>): Promise<string | null> {
  await c.query("SAVEPOINT s");
  const why = await refusal(fn);
  await c.query(why === null ? "RELEASE SAVEPOINT s" : "ROLLBACK TO SAVEPOINT s");
  return why;
}

const superTx = <T>(fn: (c: PoolClient) => Promise<T>): Promise<T> => inRolledBackTx(guard().admin, fn);

async function insert(c: Q, table: string, row: Row): Promise<void> {
  const names = Object.keys(row);
  await c.query(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

const own = { tenant_id: TENANT_A, store_id: STORE_A };
/** As an API image from before 0175 writes it: no kind. */
const oldRequest = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "write_off_requests", {
    id: OLD_REQUEST, ...own, state: "pending", created_by: RECORDER, approval_cause: "always", limit_mode: "limit",
    limit_amount: "0", ...o,
  });
const request = (c: Q, o: Row = {}): Promise<void> => oldRequest(c, { id: REQUEST, kind: "supplier_return", ...o });
const shortClose = (c: Q, o: Row = {}): Promise<void> =>
  request(c, { kind: "transfer_short_close", barred_approver_id: DISPATCHER, ...o });
const line = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "write_off_request_lines", {
    request_id: REQUEST, line_no: 1, ...own, kind: "supplier_return", tenant_product_ref: PRODUCT,
    stock_location_id: locationA, inventory_status: "sellable", quantity: "2", stocking_unit: "each", reason: "damaged",
    occurred_at: new Date(), unit_price: "10", currency_code: "EGP", line_value: "20", ...o,
  });
const returnDetail = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "supplier_return_requests", {
    request_id: REQUEST, ...own, receipt_id: RECEIPT, business_date: "2026-12-20", reason: "damaged", goods_left: false, ...o,
  });
const returnLine = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "supplier_return_request_lines", {
    request_id: REQUEST, line_seq: 1, tenant_id: TENANT_A, receipt_line_id: RECEIPT_LINE, quantity: "2", ...o,
  });
const closeDetail = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "transfer_short_close_requests", { request_id: REQUEST, ...own, transfer_id: TRANSFER, ...o });
const decide = (c: Q, state: string, by: string, request_id = REQUEST): Promise<unknown> =>
  c.query(`UPDATE write_off_requests SET state = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1`, [
    request_id, state, by, state === "rejected" ? "no" : null,
  ]);

async function runFile(sql: string, role: string | null = null): Promise<string | null> {
  const c = await guard().admin.connect();
  try {
    if (role !== null) await c.query(`SET ROLE ${role}`);
    // The empty-GUC cast case: a pooled session leaves '' behind.
    await c.query("SET app.current_tenant = ''");
    return await refusal(() => c.query(sql));
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.query("RESET app.current_tenant").catch(() => undefined);
    await c.query("RESET ROLE").catch(() => undefined);
    c.release();
  }
}

/** Runs `fn` as the superuser with the triggers off, and COMMITs it (fixtures and cleanup only). */
async function fixture(fn: (c: PoolClient) => Promise<unknown>): Promise<void> {
  const c = await guard().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await fn(c);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

const applied = async (): Promise<boolean> =>
  (await guard().admin.query<{ x: string | null }>(`SELECT to_regclass('supplier_return_requests')::text AS x`)).rows[0]!.x !== null;

beforeAll(async () => {
  env = (await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1")).env;
  if (env === null) return;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  const a = env.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'rtv46-a', 'A', 'EGP'), ($2, 'rtv46-b', 'B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A', 'A'), ($3, $2, 'A2', 'A2'), ($4, $5, 'B', 'B')`,
    [STORE_A, TENANT_A, STORE_A2, STORE_B, TENANT_B],
  );
  locationA = (await a.query<{ id: string }>(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A])).rows[0]!.id;
  await fixture(async (c) => {
    await insert(c, "tenant_products", { id: PRODUCT, tenant_id: TENANT_A, name: "Water", tax_category: "standard", created_by: RECORDER, updated_by: RECORDER });
    await insert(c, "stock_movements", {
      id: MOVEMENT, ...own, movement_type: "outbound", quantity: "-2", stocking_unit: "each", tenant_product_ref: PRODUCT,
      reason: "broken", occurred_at: new Date(), created_by: RECORDER, event_type: "adjustment", event_ref_id: MOVEMENT,
      stock_location_id: locationA, inventory_status: "sellable",
    });
    await insert(c, "suppliers", { id: SUPPLIER, tenant_id: TENANT_A, name: "Supplier", created_by: RECORDER });
    await insert(c, "goods_receipts", {
      id: RECEIPT, ...own, supplier_id: SUPPLIER, supplier_name: "Supplier", business_date: "2026-12-19", currency_code: "EGP",
      total_cost: "50", created_by: RECORDER,
    });
    await insert(c, "goods_receipt_lines", {
      id: RECEIPT_LINE, tenant_id: TENANT_A, receipt_id: RECEIPT, line_seq: 1, tenant_product_ref: PRODUCT, product_name: "Water",
      quantity: "10", stocking_unit: "each", unit_cost: "5", line_cost: "50", movement_id: MOVEMENT,
    });
    await insert(c, "shipment_transfers", {
      id: TRANSFER, tenant_id: TENANT_A, source_store_id: STORE_A2, destination_store_id: STORE_A, state: "in_transit",
      created_by: RECORDER, dispatched_by: DISPATCHER, dispatched_at: new Date(),
    });
    await oldRequest(c);
  });
  await a.query(upSql);
  await a.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_test`);
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

describe("0175 the kind of a request", () => {
  it("an earlier request, and one that names no kind, is a write-off", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await oldRequest(c, { id: id("0a083") });
      expect((await c.query(`SELECT DISTINCT kind, barred_approver_id AS b FROM write_off_requests`)).rows).toEqual([{ kind: "write_off", b: null }]);
    });
  });

  it("refuses an unknown kind, a barred person on another kind, and a short close without one", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      expect(await sp(c, () => request(c, { kind: "gift" }))).toBe("write_off_requests_kind");
      expect(await sp(c, () => request(c, { barred_approver_id: DISPATCHER }))).toBe("write_off_requests_barred");
      expect(await sp(c, () => shortClose(c, { barred_approver_id: null }))).toBe("write_off_requests_barred");
      expect(await sp(c, () => request(c, { approval_cause: "needs_owner_or_admin" }))).toBe("write_off_requests_cause");
      expect(await sp(c, () => shortClose(c, { approval_cause: "needs_owner_or_admin" }))).toBeNull();
    });
  });

  it("whoever dispatched the goods can reject a short close and never approve it, also by direct SQL", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await shortClose(c);
      expect(await sp(c, () => decide(c, "approved", DISPATCHER))).toBe("write_off_requests_barred_never_approves");
      expect(await sp(c, () => decide(c, "approved", RECORDER))).toBe("write_off_requests_two_people");
      await c.query("SAVEPOINT one");
      await decide(c, "rejected", DISPATCHER);
      await c.query("ROLLBACK TO SAVEPOINT one");
      expect(await sp(c, () => decide(c, "approved", APPROVER))).toBeNull();
    });
  });

  it("the kind and the barred person never change, and only a write-off replaces a request", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      expect(await sp(c, () => request(c, { replaces_request_id: OLD_REQUEST }))).toBe("write_off_requests_replaces_kind");
      await shortClose(c);
      expect(
        await sp(c, () =>
          c.query(`UPDATE write_off_requests SET state = 'approved', decided_by = $2, decided_at = now(), barred_approver_id = $3 WHERE id = $1`, [
            REQUEST, DISPATCHER, APPROVER,
          ]),
        ),
      ).toMatch(/only the decision may change/);
    });
  });
});

describe("0175 lines, overlaps and records", () => {
  it("holds up to 200 lines of the new kinds; only an event may have no product", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      expect(await sp(c, () => line(c, { line_no: 200 }))).toBeNull();
      expect(await sp(c, () => line(c, { line_no: 201, inventory_status: "damaged" }))).toBe("write_off_request_lines_no");
      expect(await sp(c, () => line(c, { kind: "gift", inventory_status: "damaged" }))).toBe("write_off_request_lines_kind");
      const noProduct = { tenant_product_ref: null, unit_price: null, currency_code: null, line_value: null, unknown_value_cause: "no_product" };
      for (const kind of ["counted_shortage", "supplier_return", "short_close"]) {
        expect(await sp(c, () => line(c, { kind, ...noProduct }))).toBe("write_off_request_lines_shortage_product");
      }
      expect(await sp(c, () => line(c, { kind: "event", ...noProduct }))).toBeNull();
      expect(await sp(c, () => line(c, { kind: "short_close", line_no: 2, inventory_status: "damaged" }))).toBeNull();
    });
  });

  it("a waiting supplier return can be a confirmed overlap; a waiting count cannot", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      const overlap = (o: Row): Promise<void> =>
        insert(c, "write_off_request_overlaps", { request_id: OLD_REQUEST, ...own, overlap_id: REQUEST, kind: "supplier_return", committed: false, ...o });
      expect(await sp(c, () => overlap({}))).toBeNull();
      expect(await sp(c, () => overlap({ overlap_id: id("0a099"), kind: "count" }))).toBe("write_off_request_overlaps_waiting");
      expect(await sp(c, () => overlap({ overlap_id: id("0a099"), kind: "short_close", committed: true }))).toBe("write_off_request_overlaps_kind");
    });
  });

  it("refuses a write-off record for a request of another kind, as an older API would write it", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      const record = (request_id: string): Promise<void> =>
        insert(c, "write_off_records", {
          movement_id: MOVEMENT, ...own, source: "request", request_id, request_line_no: 1, reason: "damaged", recorded_by: RECORDER,
          approved_by: APPROVER, limit_mode: "limit", limit_amount: "0", unit_price: "10", currency_code: "EGP", line_value: "20",
        });
      await request(c);
      await line(c);
      await line(c, { request_id: OLD_REQUEST, kind: "event" });
      expect(await sp(c, () => record(REQUEST))).toMatch(/the request is not a write-off/);
      expect(await sp(c, () => record(OLD_REQUEST))).toBeNull();
    });
  });
});

describe("0175 what a request asks for", () => {
  it("a return names one receipt of the tenant, and each receipt line once", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      expect(await sp(c, () => returnDetail(c, { store_id: STORE_A2 }))).toBe("fk_supplier_return_requests_request");
      expect(await sp(c, () => returnDetail(c, { receipt_id: id("0a049") }))).toBe("fk_supplier_return_requests_receipt");
      expect(await sp(c, () => returnDetail(c, { reason: "bored" }))).toBe("supplier_return_requests_reason");
      expect(await sp(c, () => returnDetail(c, { note: "x".repeat(501) }))).toBe("supplier_return_requests_note");
      await returnDetail(c);
      for (const quantity of ["0", "-1", "NaN"]) {
        expect(await sp(c, () => returnLine(c, { quantity }))).toBe("supplier_return_request_lines_quantity");
      }
      expect(await sp(c, () => returnLine(c, { line_seq: 201 }))).toBe("supplier_return_request_lines_seq");
      await returnLine(c);
      expect(await sp(c, () => returnLine(c, { line_seq: 2 }))).toBe("uq_supplier_return_request_lines_receipt_line");
    });
  });

  it("are written once, also by a superuser", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      await returnDetail(c);
      await returnLine(c);
      await shortClose(c, { id: id("0a084") });
      expect(await sp(c, () => closeDetail(c, { request_id: id("0a084"), transfer_id: id("0a069") }))).toBe("fk_transfer_short_close_requests_transfer");
      await closeDetail(c, { request_id: id("0a084") });
      for (const t of TABLES) {
        expect([t, await sp(c, () => c.query(`UPDATE ${t} SET tenant_id = tenant_id`))]).toEqual([t, `${t} is append-only`]);
        expect([t, await sp(c, () => c.query(`DELETE FROM ${t}`))]).toEqual([t, `${t} is append-only`]);
        expect([t, await sp(c, () => c.query(`TRUNCATE ${t} CASCADE`))]).toEqual([t, expect.stringMatching(/ is append-only$/)]);
      }
    });
  });
});

describe("0175 isolation and grants", () => {
  it("FORCE RLS with SELECT and INSERT on all three", async () => {
    if (skip()) return;
    for (const t of TABLES) {
      const rls = await guard().admin.query(`SELECT relrowsecurity AS on, relforcerowsecurity AS force FROM pg_class WHERE oid = $1::regclass`, [t]);
      const policies = await guard().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [t]);
      expect([t, rls.rows[0], policies.rows.map((r) => r.cmd)]).toEqual([t, { on: true, force: true }, ["INSERT", "SELECT"]]);
    }
  });

  it("another tenant, an empty and an unset GUC see nothing and write nothing", async () => {
    if (skip()) return;
    await fixture(async (c) => {
      await request(c);
      await returnDetail(c);
      await returnLine(c);
      await shortClose(c, { id: id("0a084") });
      await closeDetail(c, { request_id: id("0a084") });
    });
    try {
      const seen = (guc: string | null): Promise<number[]> =>
        asApp(guard(), guc, async (c) => {
          const n: number[] = [];
          for (const t of TABLES) n.push((await c.query(`SELECT 1 FROM ${t}`)).rowCount ?? 0);
          return n;
        });
      expect(await seen(TENANT_A)).toEqual([1, 1, 1]);
      for (const guc of [TENANT_B, "", null]) expect(await seen(guc)).toEqual([0, 0, 0]);
      expect(await refusal(() => asApp(guard(), TENANT_B, (c) => returnLine(c, { line_seq: 2 })))).toMatch(/row-level security/);
    } finally {
      await fixture(async (c) => {
        for (const t of TABLES) await c.query(`DELETE FROM ${t}`);
        await c.query(`DELETE FROM write_off_requests WHERE kind <> 'write_off'`);
      });
    }
  });

  it("the production grants are enough for both kinds, and allow no change", async () => {
    if (skip()) return;
    const statements = ["write-off-approvals-domain-grants.sql", "approval-request-kinds-domain-grants.sql"].flatMap((f) =>
      readFileSync(resolve(SQL_DIR, f), "utf8").match(/^(?:REVOKE|GRANT) [^;]+;/gm)!.map((s) => s.replaceAll(':"domain_role"', DOMAIN_ROLE)),
    );
    expect(statements).toHaveLength(5);
    const a = guard().admin;
    await a.query(`CREATE ROLE ${DOMAIN_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    try {
      await a.query(`GRANT USAGE ON SCHEMA public TO ${DOMAIN_ROLE}`);
      for (const s of statements) await a.query(s);
      await superTx(async (c) => {
        await c.query(`SET LOCAL ROLE ${DOMAIN_ROLE}`);
        await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [TENANT_A]);
        await request(c);
        await line(c);
        await returnDetail(c);
        await returnLine(c);
        await decide(c, "approved", APPROVER);
        await shortClose(c, { id: id("0a084") });
        await closeDetail(c, { request_id: id("0a084") });
        for (const t of TABLES) {
          expect(await sp(c, () => c.query(`UPDATE ${t} SET tenant_id = tenant_id`))).toMatch(/permission denied/);
          expect(await sp(c, () => c.query(`DELETE FROM ${t}`))).toMatch(/permission denied/);
        }
      });
    } finally {
      await a.query(`DROP OWNED BY ${DOMAIN_ROLE}`);
      await a.query(`DROP ROLE ${DOMAIN_ROLE}`);
    }
  });
});

describe("0175 down", () => {
  const OWNED = {
    role: OWNER_ROLE,
    tables: [
      ...TABLES, "write_off_requests", "write_off_request_lines", "write_off_request_overlaps", "write_off_records", "tenants",
      "goods_receipts", "goods_receipt_lines", "shipment_transfers",
    ],
    functions: ["write_off_append_only()", "write_off_records_request_kind()"],
  };

  it("refuses while a request of a new kind is stored, also as a NOSUPERUSER owner; then keeps the write-offs", async () => {
    if (skip()) return;
    await fixture((c) => request(c));
    await asMigrationOwner(guard(), OWNED, async () => {
      expect(await runFile(downSql, OWNER_ROLE)).toMatch(/0175 down refused: 1 row/);
      expect(await applied()).toBe(true);
    });
    await fixture((c) => c.query(`DELETE FROM write_off_requests WHERE id = $1`, [REQUEST]));
    expect(await runFile(downSql)).toBeNull();
    expect(await applied()).toBe(false);
    expect((await guard().admin.query(`SELECT id FROM write_off_requests`)).rows).toEqual([{ id: OLD_REQUEST }]);
    expect(await runFile(downSql)).toBeNull();
    expect(await runFile(upSql)).toBeNull();
    expect(await applied()).toBe(true);
  });
});
