/**
 * RTV-170: `0200_sale_tender_transfer_methods` on a real PostgreSQL.
 *
 * On `sale_tenders` and `sale_credit_reversal_tenders` alike:
 *   - after UP `mobile_wallet` and `instapay` are methods and may carry a short
 *     reference; cash and voucher still may not, and an unknown method is refused;
 *   - DOWN restores the old CHECKs, and REFUSES while such a tender is stored;
 *   - UP -> DOWN -> UP runs as a NOSUPERUSER migration owner.
 *
 * The CHECKs are probed with rows whose parents do not exist (the 0107 spec's
 * method): a row that passes every CHECK fails with 23503 (foreign key), a row
 * that breaks one with 23514.
 *
 * Docker policy: missing Docker is a HARD failure unless
 * MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, errorCode, runSqlFile } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0200_sale_tender_transfer_methods.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0200_sale_tender_transfer_methods.down.sql");
const TABLES = ["sale_tenders", "sale_credit_reversal_tenders"] as const;
type Table = (typeof TABLES)[number];
const OWNER = { role: "rtv170_migration_owner", tables: [...TABLES], functions: [] };

const PASSES_CHECKS = "23503";
const BREAKS_CHECK = "23514";

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") return;
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

type Db = Pick<PgTestEnv["admin"], "query">;

function insert(db: Db, table: Table, method: string, reference: string | null): Promise<unknown> {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  return table === "sale_tenders"
    ? db.query(
        `INSERT INTO sale_tenders (id, sale_id, tenant_id, store_id, method, amount, currency_code, reference)
         VALUES ($1, $2, $3, $4, $5, 1, 'EGP', $6)`,
        [randomUUID(), ...ids, method, reference],
      )
    : db.query(
        `INSERT INTO sale_credit_reversal_tenders (reversal_id, tenant_id, store_id, ordinal, method, amount, reference)
         VALUES ($1, $2, $3, 0, $4, 1, $5)`,
        [...ids, method, reference],
      );
}

const probe = (table: Table, method: string, reference: string | null = null): Promise<string | null> =>
  errorCode(() => insert(guard().admin, table, method, reference));

/** Runs `fn` on one connection with foreign keys not enforced: the parents are irrelevant here. */
async function withoutForeignKeys(fn: (db: Db) => Promise<unknown>): Promise<void> {
  const client = await guard().admin.connect();
  try {
    await client.query("SET session_replication_role = replica");
    await fn(client);
  } finally {
    await client.query("SET session_replication_role = DEFAULT");
    client.release();
  }
}

describe.each(TABLES)("0200 on %s", (table) => {
  it("before UP neither method is accepted", async () => {
    if (skip()) return;
    // The first table's cases run UP below, so only that table starts at 0198.
    if (table !== TABLES[0]) return;
    for (const t of TABLES) {
      expect(await probe(t, "mobile_wallet")).toBe(BREAKS_CHECK);
      expect(await probe(t, "instapay")).toBe(BREAKS_CHECK);
    }
    await guard().admin.query(readFileSync(UP_PATH, "utf8"));
  });

  it("after UP both are, with or without a short reference", async () => {
    if (skip()) return;
    for (const method of ["mobile_wallet", "instapay"]) {
      expect(await probe(table, method)).toBe(PASSES_CHECKS);
      expect(await probe(table, method, "4821AB")).toBe(PASSES_CHECKS);
      expect(await probe(table, method, "01001234567")).toBe(BREAKS_CHECK);
      expect(await probe(table, method, "ab")).toBe(BREAKS_CHECK);
    }
  });

  it("after UP the earlier rules still hold", async () => {
    if (skip()) return;
    expect(await probe(table, "cash")).toBe(PASSES_CHECKS);
    expect(await probe(table, "cash", "AB12")).toBe(BREAKS_CHECK);
    expect(await probe(table, "card_external", "AB12")).toBe(PASSES_CHECKS);
    expect(await probe(table, "voucher", "AB12")).toBe(BREAKS_CHECK);
    expect(await probe(table, "gift_card")).toBe(BREAKS_CHECK);
  });
});

describe("0200 DOWN", () => {
  it.each(TABLES)("refuses while %s holds a wallet tender, and changes nothing", async (table) => {
    if (skip()) return;
    const e = guard();
    await withoutForeignKeys((db) => insert(db, table, "mobile_wallet", null));
    await asMigrationOwner(e, OWNER, async () => {
      expect(await runSqlFile(e, DOWN_PATH, OWNER.role)).toBe(BREAKS_CHECK);
    });
    for (const t of TABLES) expect(await probe(t, "instapay")).toBe(PASSES_CHECKS);
    await withoutForeignKeys((db) => db.query(`DELETE FROM ${table}`));
  });

  it("round-trips as a NOSUPERUSER migration owner", async () => {
    if (skip()) return;
    const e = guard();
    await asMigrationOwner(e, OWNER, async () => {
      expect(await runSqlFile(e, DOWN_PATH, OWNER.role)).toBeNull();
      for (const t of TABLES) {
        expect(await probe(t, "mobile_wallet")).toBe(BREAKS_CHECK);
        expect(await probe(t, "card_external", "AB12")).toBe(PASSES_CHECKS);
      }
      expect(await runSqlFile(e, UP_PATH, OWNER.role)).toBeNull();
      for (const t of TABLES) expect(await probe(t, "mobile_wallet", "AB12")).toBe(PASSES_CHECKS);
    });
  });
});
