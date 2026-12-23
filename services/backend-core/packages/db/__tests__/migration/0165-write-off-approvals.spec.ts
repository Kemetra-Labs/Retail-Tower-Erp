/**
 * RTV-28: `0165_write_off_approvals` on a real PostgreSQL 16, applied on top of every earlier migration with a tenant's
 * settings row and a stock count already present (the UPGRADE path).
 *
 *   - the limit: an existing settings row stays empty (which reads as a limit of zero); only whole shapes are stored;
 *   - a count written before 0165 reads writer_xid 0, a new one its writer's id;
 *   - requests: only recorded or pending at the start, one decision, nothing else changes, and the recorder can never be
 *     the approver, also for a superuser;
 *   - lines, confirmed overlaps and records are written once; a request line is written off at most once;
 *   - tenant isolation as the NOBYPASSRLS app role, and the whole flow as a role with exactly the production grants;
 *   - UP -> DOWN -> DOWN -> UP; the down REFUSES while any of it is stored, also as a NOSUPERUSER owner.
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
const UP_NAME = "0165_write_off_approvals.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0165_write_off_approvals.down.sql"), "utf8");

const id = (n: string): string => `01650000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a011");
const STORE_B = id("0b011");
const PRODUCT = id("0a021");
const COUNT = id("0a031");
const REQUEST = id("0a041");
const MOVEMENT = id("0a051");
const RECORDER = id("0a0a1");
const APPROVER = id("0a0a2");
const DOMAIN_ROLE = "rtv28_domain";
const OWNER_ROLE = "rtv28_owner";
const TABLES = ["write_off_requests", "write_off_request_lines", "write_off_request_overlaps", "write_off_records"];

let env: PgTestEnv | null = null;
let locationA = "";
let locationB = "";
const guard = (): PgTestEnv => env!;
const skip = (): boolean => env === null;
type Q = Pick<PoolClient, "query">;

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

type Row = Record<string, unknown>;
async function insert(c: Q, table: string, row: Row): Promise<void> {
  const names = Object.keys(row);
  await c.query(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

const request = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "write_off_requests", {
    id: REQUEST, tenant_id: TENANT_A, store_id: STORE_A, state: "pending", created_by: RECORDER, approval_cause: "always",
    limit_mode: "limit", limit_amount: "0", ...o,
  });
const line = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "write_off_request_lines", {
    request_id: REQUEST, line_no: 1, tenant_id: TENANT_A, store_id: STORE_A, kind: "event", tenant_product_ref: PRODUCT,
    stock_location_id: locationA, inventory_status: "sellable", quantity: "2", stocking_unit: "each", reason: "broken",
    occurred_at: new Date(), unit_price: "10", currency_code: "EGP", line_value: "20", ...o,
  });
const record = (c: Q, o: Row = {}): Promise<void> =>
  insert(c, "write_off_records", {
    movement_id: MOVEMENT, tenant_id: TENANT_A, store_id: STORE_A, source: "request", request_id: REQUEST, request_line_no: 1,
    reason: "broken", recorded_by: RECORDER, approved_by: APPROVER, limit_mode: "limit", limit_amount: "0",
    unit_price: "10", currency_code: "EGP", line_value: "20", ...o,
  });
const decide = (c: Q, state: string, by: string, reason: string | null = null): Promise<unknown> =>
  c.query(`UPDATE write_off_requests SET state = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1`, [
    REQUEST, state, by, reason,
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
  (await guard().admin.query<{ x: string | null }>(`SELECT to_regclass('write_off_requests')::text AS x`)).rows[0]!.x !== null;

beforeAll(async () => {
  env = (await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1")).env;
  if (env === null) return;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  const a = env.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'rtv28-a', 'A', 'EGP'), ($2, 'rtv28-b', 'B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A', 'A'), ($3, $4, 'B', 'B')`, [
    STORE_A, TENANT_A, STORE_B, TENANT_B,
  ]);
  const location = async (store: string): Promise<string> =>
    (await a.query<{ id: string }>(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [store])).rows[0]!.id;
  locationA = await location(STORE_A);
  locationB = await location(STORE_B);
  await fixture(async (c) => {
    await insert(c, "tenant_products", { id: PRODUCT, tenant_id: TENANT_A, name: "Water", tax_category: "standard", created_by: RECORDER, updated_by: RECORDER });
    await insert(c, "tenant_inventory_settings", { tenant_id: TENANT_A, updated_by: RECORDER });
    await insert(c, "stock_counts", {
      id: COUNT, tenant_id: TENANT_A, store_id: STORE_A, tenant_product_ref: PRODUCT, counted_quantity: "5",
      derived_on_hand_at_count: "5", stocking_unit: "each", created_by: RECORDER,
    });
    await insert(c, "stock_movements", {
      id: MOVEMENT, tenant_id: TENANT_A, store_id: STORE_A, movement_type: "outbound", quantity: "-2", stocking_unit: "each",
      tenant_product_ref: PRODUCT, reason: "broken", occurred_at: new Date(), created_by: RECORDER, event_type: "adjustment",
      event_ref_id: MOVEMENT, stock_location_id: locationA, inventory_status: "sellable",
    });
  });
  await a.query(upSql);
  await a.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_test`);
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

describe("0165 the limit", () => {
  const set = (c: Q, mode: string | null, amount: string | null, o: { reason?: string | null; at?: Date | null; by?: string | null } = {}) =>
    c.query(
      `UPDATE tenant_inventory_settings SET write_off_limit_mode = $2, write_off_limit_amount = $3, write_off_limit_reason = $4,
         write_off_limit_changed_at = $5, write_off_limit_changed_by = $6 WHERE tenant_id = $1`,
      [
        TENANT_A, mode, amount,
        o.reason === undefined ? "why" : o.reason,
        o.at === undefined ? new Date() : o.at,
        o.by === undefined ? RECORDER : o.by,
      ],
    );

  it("an existing settings row keeps an empty limit", async () => {
    if (skip()) return;
    const r = await guard().admin.query(
      `SELECT write_off_limit_mode AS m, write_off_limit_amount AS a FROM tenant_inventory_settings WHERE tenant_id = $1`,
      [TENANT_A],
    );
    expect(r.rows).toEqual([{ m: null, a: null }]);
  });

  it.each<[string | null, string | null]>([["limit", "0"], ["limit", "500"], ["none", null]])("stores %s %s", async (mode, amount) => {
    if (skip()) return;
    await superTx(async (c) => expect(await sp(c, () => set(c, mode, amount))).toBeNull());
  });

  it.each<[string | null, string | null]>([
    ["limit", null], ["limit", "-0.0001"], ["limit", "NaN"], ["none", "0"], ["off", null], ["", null], [null, "500"],
  ])("refuses %s %s", async (mode, amount) => {
    if (skip()) return;
    const o = mode === null ? { reason: null, at: null, by: null } : {};
    await superTx(async (c) => expect(await sp(c, () => set(c, mode, amount, o))).toBe("tenant_inventory_settings_write_off_limit_shape"));
  });

  it("a chosen limit has a reason, a time and a person", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      for (const o of [{ reason: null }, { reason: " \n" }, { reason: "x".repeat(501) }, { at: null }, { by: null }]) {
        expect(await sp(c, () => set(c, "none", null, o))).toBe("tenant_inventory_settings_write_off_limit_change");
      }
    });
  });
});

describe("0165 stock_counts.writer_xid", () => {
  it("reads 0 for an earlier count and the writer's id for a new one", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await insert(c, "stock_counts", {
        id: id("0a032"), tenant_id: TENANT_A, store_id: STORE_A, tenant_product_ref: PRODUCT, counted_quantity: "5",
        derived_on_hand_at_count: "5", stocking_unit: "each", created_by: RECORDER,
      });
      const r = await c.query(
        `SELECT writer_xid = '0'::xid8 AS old, writer_xid = pg_current_xact_id() AS mine FROM stock_counts ORDER BY id`,
      );
      expect(r.rows).toEqual([{ old: true, mine: false }, { old: false, mine: true }]);
    });
  });
});

describe("0165 requests", () => {
  it("the recorder can never be the approver, also by direct SQL; another person can", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      expect(await sp(c, () => decide(c, "approved", RECORDER))).toBe("write_off_requests_two_people");
      expect(await sp(c, () => decide(c, "approved", APPROVER))).toBeNull();
    });
  });

  it("the recorder may cancel; a rejection needs a reason", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      expect(await sp(c, () => decide(c, "rejected", APPROVER))).toBe("write_off_requests_decision_reason");
      expect(await sp(c, () => decide(c, "rejected", APPROVER, " "))).toBe("write_off_requests_decision_reason");
      expect(await sp(c, () => decide(c, "cancelled", RECORDER))).toBeNull();
    });
  });

  it("starts as recorded or pending, is decided once, and nothing but the decision changes", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      expect(await sp(c, () => request(c, { state: "approved", decided_by: APPROVER, decided_at: new Date() }))).toMatch(/starts as recorded or pending/);
      expect(await sp(c, () => request(c, { state: "recorded" }))).toBe("write_off_requests_cause");
      expect(await sp(c, () => request(c, { approval_cause: null }))).toBe("write_off_requests_cause");
      await request(c);
      expect(await sp(c, () => c.query(`UPDATE write_off_requests SET note = 'x'`))).toMatch(/pending cannot become pending/);
      expect(
        await sp(c, () =>
          c.query(`UPDATE write_off_requests SET state = 'approved', decided_by = $1, decided_at = now(), created_by = $2`, [RECORDER, APPROVER]),
        ),
      ).toMatch(/only the decision may change/);
      await decide(c, "approved", APPROVER);
      expect(await sp(c, () => decide(c, "cancelled", RECORDER))).toMatch(/approved cannot become cancelled/);
      expect(await sp(c, () => c.query(`DELETE FROM write_off_requests`))).toMatch(/append-only/);
      expect(await sp(c, () => c.query(`TRUNCATE write_off_requests CASCADE`))).toMatch(/append-only/);
    });
  });

  it("is replaced at most once, by a request of the same store", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      await request(c, { id: id("0a042"), replaces_request_id: REQUEST });
      expect(await sp(c, () => request(c, { id: id("0a043"), replaces_request_id: REQUEST }))).toBe("uq_write_off_requests_replaces");
      expect(await sp(c, () => request(c, { id: id("0b041"), tenant_id: TENANT_B, store_id: STORE_B, replaces_request_id: id("0a042") }))).toBe(
        "fk_write_off_requests_replaces",
      );
    });
  });
});

describe("0165 lines, overlaps and records", () => {
  it("a line is whole, and names each stock once", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      expect(await sp(c, () => line(c))).toBeNull();
      const bad: Array<[Row, string]> = [
        [{}, "uq_write_off_request_lines_stock"],
        [{ inventory_status: "damaged", quantity: "0" }, "write_off_request_lines_quantity"],
        [{ inventory_status: "damaged", quantity: "-1" }, "write_off_request_lines_quantity"],
        [{ inventory_status: "damaged", quantity: "NaN" }, "write_off_request_lines_quantity"],
        [{ inventory_status: "damaged", reason: " " }, "write_off_request_lines_reason"],
        [{ inventory_status: "lost" }, "write_off_request_lines_status"],
        [{ inventory_status: "damaged", line_value: null }, "write_off_request_lines_value"],
        [{ inventory_status: "damaged", unknown_value_cause: "unit" }, "write_off_request_lines_value"],
        [{ inventory_status: "damaged", stock_location_id: locationB }, "fk_write_off_request_lines_location"],
        [{ tenant_product_ref: null, kind: "counted_shortage" }, "write_off_request_lines_shortage_product"],
      ];
      for (const [o, why] of bad) expect([o, await sp(c, () => line(c, { line_no: 2, ...o }))]).toEqual([o, why]);
      expect(await sp(c, () => line(c, { line_no: 101, inventory_status: "damaged" }))).toBe("write_off_request_lines_no");
      // Two lines with no product are not the same stock.
      const noProduct = { tenant_product_ref: null, unit_price: null, currency_code: null, line_value: null, unknown_value_cause: "no_product" };
      expect(await sp(c, () => line(c, { line_no: 3, ...noProduct }))).toBeNull();
      expect(await sp(c, () => line(c, { line_no: 4, ...noProduct }))).toBeNull();
    });
  });

  it("a record is one of three shapes, and its approver is never its recorder", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      await line(c);
      const none = { request_id: null, request_line_no: null, approved_by: null };
      const bad: Array<[Row, string]> = [
        [{ approved_by: RECORDER }, "write_off_records_two_people"],
        [{ ...none, source: "manual", approved_by: APPROVER }, "write_off_records_two_people"],
        [{ ...none, source: "manual", reason: null }, "write_off_records_shape"],
        [{ ...none, source: "manual", reason: " Count variance " }, "write_off_records_reason"],
        [{ ...none, source: "manual", reason: "  " }, "write_off_records_reason"],
        [{ ...none, source: "manual", stock_count_id: COUNT }, "write_off_records_shape"],
        [{ ...none, source: "count", stock_count_id: COUNT }, "write_off_records_shape"],
        [{ ...none, source: "count", reason: null }, "write_off_records_shape"],
        [{ ...none, source: "count", reason: null, stock_count_id: id("0a039") }, "fk_write_off_records_count"],
        [{ request_line_no: 2 }, "fk_write_off_records_request_line"],
      ];
      for (const [o, why] of bad) expect([o, await sp(c, () => record(c, o))]).toEqual([o, why]);
      for (const o of [{}, { ...none, source: "manual" }, { ...none, source: "count", reason: null, stock_count_id: COUNT }]) {
        await c.query("SAVEPOINT one");
        await record(c, o);
        await c.query("ROLLBACK TO SAVEPOINT one");
      }
    });
  });

  it("are written once, also by a superuser", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await request(c);
      await line(c);
      await insert(c, "write_off_request_overlaps", {
        request_id: REQUEST, tenant_id: TENANT_A, store_id: STORE_A, overlap_id: COUNT, kind: "count", committed: true,
      });
      await record(c);
      for (const t of TABLES.slice(1)) {
        expect([t, await sp(c, () => c.query(`UPDATE ${t} SET store_id = store_id`))]).toEqual([t, `${t} is append-only`]);
        expect([t, await sp(c, () => c.query(`DELETE FROM ${t}`))]).toEqual([t, `${t} is append-only`]);
      }
      expect(
        await sp(c, () =>
          insert(c, "write_off_request_overlaps", {
            request_id: REQUEST, tenant_id: TENANT_A, store_id: STORE_A, overlap_id: MOVEMENT, kind: "move", committed: false,
          }),
        ),
      ).toBe("write_off_request_overlaps_waiting");
    });
  });
});

describe("0165 isolation and grants", () => {
  it("FORCE RLS: SELECT and INSERT on all four, UPDATE on the requests only", async () => {
    if (skip()) return;
    for (const t of TABLES) {
      const rls = await guard().admin.query(`SELECT relrowsecurity AS on, relforcerowsecurity AS force FROM pg_class WHERE oid = $1::regclass`, [t]);
      const policies = await guard().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [t]);
      expect([t, rls.rows[0], policies.rows.map((r) => r.cmd)]).toEqual([
        t, { on: true, force: true }, t === "write_off_requests" ? ["INSERT", "SELECT", "UPDATE"] : ["INSERT", "SELECT"],
      ]);
    }
  });

  it("another tenant, an empty and an unset GUC see nothing and write nothing", async () => {
    if (skip()) return;
    await fixture((c) => request(c));
    try {
      const seen = (guc: string | null): Promise<number> =>
        asApp(guard(), guc, async (c) => (await c.query(`SELECT 1 FROM write_off_requests`)).rowCount ?? 0);
      expect([await seen(TENANT_A), await seen(TENANT_B), await seen(""), await seen(null)]).toEqual([1, 0, 0, 0]);
      expect(await refusal(() => asApp(guard(), TENANT_B, (c) => request(c, { id: id("0a049") })))).toMatch(/row-level security/);
      expect(await asApp(guard(), TENANT_B, async (c) => ((await decide(c, "cancelled", APPROVER)) as { rowCount: number }).rowCount)).toBe(0);
    } finally {
      await fixture((c) => c.query(`DELETE FROM write_off_requests`));
    }
  });

  it("the production grants are enough for the flow, and allow no wider change", async () => {
    if (skip()) return;
    const script = readFileSync(resolve(SQL_DIR, "write-off-approvals-domain-grants.sql"), "utf8");
    const statements = script.match(/^(?:REVOKE|GRANT) [^;]+;/gm)!.map((s) => s.replaceAll(':"domain_role"', DOMAIN_ROLE));
    expect(statements).toHaveLength(3);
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
        expect((await c.query(`SELECT 1 FROM stock_counts`)).rowCount).toBe(1);
        await decide(c, "approved", APPROVER);
        await record(c);
        expect(await sp(c, () => c.query(`UPDATE write_off_requests SET created_by = $1`, [APPROVER]))).toMatch(/permission denied/);
        expect(await sp(c, () => c.query(`DELETE FROM write_off_records`))).toMatch(/permission denied/);
      });
    } finally {
      await a.query(`DROP OWNED BY ${DOMAIN_ROLE}`);
      await a.query(`DROP ROLE ${DOMAIN_ROLE}`);
    }
  });
});

describe("0165 down", () => {
  const OWNED = {
    role: OWNER_ROLE,
    tables: [...TABLES, "tenant_inventory_settings", "stock_counts", "tenants", "stores", "stock_movements", "tenant_products", "stock_locations", "tracking_identities"],
    functions: ["write_off_append_only()", "write_off_requests_guard()", "write_off_requests_insert_guard()"],
  };

  it("refuses while a request or a chosen limit is stored, also as a NOSUPERUSER owner; then drops all of it", async () => {
    if (skip()) return;
    await fixture((c) => request(c));
    await asMigrationOwner(guard(), OWNED, async () => {
      expect(await runFile(downSql, OWNER_ROLE)).toMatch(/0165 down refused: 1 row/);
      expect(await applied()).toBe(true);
    });
    await fixture((c) => c.query(`DELETE FROM write_off_requests`));
    const limit = (mode: string | null) =>
      guard().admin.query(
        `UPDATE tenant_inventory_settings SET write_off_limit_mode = $2, write_off_limit_reason = $2,
           write_off_limit_changed_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,
           write_off_limit_changed_by = CASE WHEN $2::text IS NULL THEN NULL ELSE $3::uuid END WHERE tenant_id = $1`,
        [TENANT_A, mode, RECORDER],
      );
    await limit("none");
    expect(await runFile(downSql)).toMatch(/0165 down refused: 1 row/);
    await limit(null);
    expect(await runFile(downSql)).toBeNull();
    expect(await applied()).toBe(false);
    expect(await runFile(downSql)).toBeNull();
    expect(await runFile(upSql)).toBeNull();
    expect(await applied()).toBe(true);
  });
});
