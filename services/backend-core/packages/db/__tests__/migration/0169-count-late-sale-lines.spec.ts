/**
 * RTV-43: `0169_count_late_sale_lines` on a real PostgreSQL 16 (Testcontainers), on top of every earlier migration.
 *
 * Proves:
 *   - BEFORE: a finding without an effect is refused;
 *   - UP: a finding names either an effect or a sale line, never both or none; one per (session, sale line); the sale
 *     line must exist; a finding written before stays; a second up is a no-op; the key 0118 refers to is still there;
 *   - DOWN: refuses, and changes nothing, while a finding of a sale line exists; otherwise restores the old shape, and
 *     the up re-applies;
 *   - both run as a NOSUPERUSER owner under FORCE RLS, and the refusal still sees a row that RLS hides from that owner.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const ID = "0169_count_late_sale_lines";
const UP = readFileSync(resolve(DRIZZLE_DIR, `${ID}.sql`), "utf8");
const DOWN = readFileSync(resolve(DRIZZLE_DIR, `${ID}.down.sql`), "utf8");

const uuid = (n: number): string => `0a000000-0000-7000-8000-0000004300${n.toString(16).padStart(2, "0")}`;
const [TENANT, STORE, SESSION, PRODUCT, EFFECT, LINE] = [1, 2, 3, 4, 5, 6].map(uuid) as [string, string, string, string, string, string];
const NOT_NULL = { code: "23502", column: "effect_id" };

let env: PgTestEnv | null = null;
let next = 0x10;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/** A finding; `foreignKeys: false` leaves out the session, movement and sale line it names (a fixture only). */
async function insertFinding(source: { effect?: string; line?: string }, foreignKeys = false): Promise<void> {
  const columns = source.line === undefined ? "effect_id" : "effect_id, sale_line_id";
  const values = [source.effect ?? null, ...(source.line === undefined ? [] : [source.line])];
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    if (!foreignKeys) await c.query("SET LOCAL session_replication_role = replica");
    await c.query(
      `INSERT INTO count_late_event_findings
         (id, tenant_id, store_id, session_id, tenant_product_ref, assessment, quantity, event_type, event_reference,
          source_system, external_id, oversell_risk, erp_stamp, detected_in_state, ${columns})
       VALUES ($1, $2, $3, $4, $5, 'understated', 1, 'sale', 's', 'pos', 'x', false, now(), 'confirmed', ${values.map((_, i) => `$${i + 6}`).join(", ")})`,
      [uuid(next++), TENANT, STORE, SESSION, PRODUCT, ...values],
    );
    await c.query("COMMIT");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

const deleteLineFindings = (): Promise<unknown> => pg().admin.query(`DELETE FROM count_late_event_findings WHERE sale_line_id IS NOT NULL`);

async function shape(): Promise<{ columns: string[]; constraints: string[] }> {
  const columns = await pg().admin.query<{ c: string }>(
    `SELECT attname || ':' || attnotnull AS c FROM pg_attribute
      WHERE attrelid = 'count_late_event_findings'::regclass AND attname IN ('effect_id', 'sale_line_id') ORDER BY 1`,
  );
  const constraints = await pg().admin.query<{ c: string }>(
    `SELECT conname AS c FROM pg_constraint
      WHERE conrelid = 'count_late_event_findings'::regclass AND conname ~ 'one_source|session_effect|sale_line' ORDER BY 1`,
  );
  return { columns: columns.rows.map((r) => r.c), constraints: constraints.rows.map((r) => r.c) };
}
const BEFORE = { columns: ["effect_id:true"], constraints: ["uq_count_late_findings_session_effect"] };
const APPLIED = {
  columns: ["effect_id:false", "sale_line_id:false"],
  constraints: [
    "count_late_findings_one_source",
    "fk_count_late_findings_sale_line",
    "uq_count_late_findings_session_effect",
    "uq_count_late_findings_session_sale_line",
  ],
};

/** Run a whole migration file on one connection, which is left clean when the file refuses. */
async function runFile(sql: string, role?: string): Promise<void> {
  const c = await pg().admin.connect();
  try {
    if (role) {
      await c.query(`SET ROLE ${role}`);
      await c.query(`SELECT set_config('app.current_tenant', '', false)`);
    }
    await c.query(sql);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.query("RESET ROLE").catch(() => undefined);
    await c.query("RESET app.current_tenant").catch(() => undefined);
    c.release();
  }
}

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0169-count-late-sale-lines.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0169_count_late_sale_lines", () => {
  it("before: a finding without an effect is refused", async () => {
    if (skip()) return;
    expect(await shape()).toEqual(BEFORE);
    await expect(insertFinding({})).rejects.toMatchObject(NOT_NULL);
    await insertFinding({ effect: EFFECT });
  });

  it("up: keeps the older finding, and a second up is a no-op", async () => {
    if (skip()) return;
    await runFile(UP);
    await runFile(UP);
    expect(await shape()).toEqual(APPLIED);
    expect((await pg().admin.query(`SELECT effect_id, sale_line_id FROM count_late_event_findings`)).rows).toEqual([
      { effect_id: EFFECT, sale_line_id: null },
    ]);
  });

  it("up: exactly one of the two, each once per session, and the sale line must exist", async () => {
    if (skip()) return;
    await insertFinding({ line: LINE });
    const oneSource = { code: "23514", constraint: "count_late_findings_one_source" };
    await expect(insertFinding({})).rejects.toMatchObject(oneSource);
    await expect(insertFinding({ effect: uuid(7), line: uuid(8) })).rejects.toMatchObject(oneSource);
    await expect(insertFinding({ line: LINE })).rejects.toMatchObject({ code: "23505", constraint: "uq_count_late_findings_session_sale_line" });
    await expect(insertFinding({ effect: EFFECT })).rejects.toMatchObject({ code: "23505", constraint: "uq_count_late_findings_session_effect" });
    const fk = await pg().admin.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'fk_count_late_findings_sale_line'`,
    );
    expect(fk.rows[0]!.def).toBe("FOREIGN KEY (sale_line_id) REFERENCES sale_lines(id) ON DELETE RESTRICT");
    await expect(insertFinding({ line: uuid(9) }, true)).rejects.toMatchObject({ code: "23503" });
  });

  it("down: refuses while a finding of a sale line exists, otherwise restores the old shape; the up re-applies", async () => {
    if (skip()) return;
    await expect(runFile(DOWN)).rejects.toMatchObject(NOT_NULL);
    expect(await shape()).toEqual(APPLIED);
    await deleteLineFindings();
    await runFile(DOWN);
    await runFile(DOWN);
    expect(await shape()).toEqual(BEFORE);
    await runFile(UP);
    expect(await shape()).toEqual(APPLIED);
  });

  it("as the NOSUPERUSER owner: down still refuses on a row RLS hides; without one, both run", async () => {
    if (skip()) return;
    const role = "rtv43_mig_owner";
    await insertFinding({ line: LINE });
    await asMigrationOwner(pg(), { role, tables: ["count_late_event_findings", "sale_lines"], functions: [] }, async () => {
      await expect(runFile(DOWN, role)).rejects.toMatchObject(NOT_NULL);
      await deleteLineFindings();
      await runFile(DOWN, role);
      expect(await shape()).toEqual(BEFORE);
      await runFile(UP, role);
    });
    expect(await shape()).toEqual(APPLIED);
  });
});
