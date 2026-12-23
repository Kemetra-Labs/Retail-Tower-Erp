/**
 * RTV-20 slice B2: `0163_pos_pricing_stream_state` migration test (spec 043 design §7.2 / §10.3, spec 044 §14.5).
 *
 * On a real PostgreSQL 16, applied on top of every earlier migration with tenants, Stores, devices and a published
 * revision present (the UPGRADE path):
 *   - the three tables match the Drizzle schema; FORCE RLS and the exact policy set (SELECT + INSERT on all three,
 *     UPDATE on the device state, no DELETE); existing Change Sets and revisions read `critical = false`;
 *   - `critical`: an emergency only; changes only while the result is a draft; a revision always carries its set's
 *     flag, whatever the insert says;
 *   - offline settings: the bounds of §7.2, a whole value or none, one linear chain per scope, append-only for every
 *     role;
 *   - device state: only a revision that reached the Store, whole pairs, a recorded pair never moves back;
 *   - clock incidents: a resent incident is a no-op, append-only;
 *   - tenant isolation as the NOBYPASSRLS app role (own rows only, an empty or unset GUC sees nothing, no foreign
 *     write), and the whole flow as a role holding exactly the production grants;
 *   - UP -> DOWN -> DOWN -> UP; the down REFUSES while any of it holds a row, also as a NOSUPERUSER owner under FORCE
 *     RLS with the session GUC set to ''.
 *
 * Refusals are asserted by constraint name or message, not only by SQLSTATE, so each test proves which rule fired.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { getTableColumns, getTableName } from "drizzle-orm";
import type { PoolClient } from "pg";

import {
  changeSets,
  pricingDeviceClockIncidents,
  pricingDeviceRevisionState,
  pricingOfflinePolicyRevisions,
  pricingRevisions,
} from "../../src/schema";

import { applyMigrationsBefore, asApp, asMigrationOwner, inRolledBackTx, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const SQL_DIR = resolve(__dirname, "..", "..", "..", "..", "docs", "operations", "sql");
const UP_NAME = "0163_pos_pricing_stream_state.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0163_pos_pricing_stream_state.down.sql"), "utf8");

const id = (n: string): string => `01630000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A1 = id("0a011");
const STORE_A2 = id("0a012");
const STORE_B1 = id("0b011");
const DEVICE_A1 = id("0a021");
const DEVICE_A2 = id("0a022");
const DEVICE_B1 = id("0b021");
const CS_OLD = id("0a201");
const CS_OLD_2 = id("0a202");
const CS_B = id("0b201");
const ACTOR = id("0a0a1");
const CORR = id("0acc1");
const DOMAIN_ROLE = "rtv20_b2_domain";
const OWNER_ROLE = "rtv20_b2_owner";

const SETTINGS = "pricing_offline_policy_revisions";
const STATE = "pricing_device_revision_state";
const INCIDENTS = "pricing_device_clock_incidents";
const TABLES = [SETTINGS, STATE, INCIDENTS] as const;
const OWNED = {
  role: OWNER_ROLE,
  tables: [...TABLES, "change_sets", "pricing_revisions"],
  functions: [
    "change_sets_critical_guard()",
    "pricing_revisions_copy_critical()",
    "pricing_offline_policy_revisions_before_insert()",
    "pricing_device_revision_state_guard()",
  ],
};

let env: PgTestEnv | null = null;
const guard = (): PgTestEnv => env!;
const skip = (): boolean => env === null;

type Q = Pick<PoolClient, "query">;

// -----------------------------------------------------------------------------
// SQL helpers
// -----------------------------------------------------------------------------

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

interface Setting {
  id?: string;
  tenant?: string;
  store?: string | null;
  scope?: string;
  kind?: string;
  value?: readonly (string | number | null)[];
  reason?: string;
  supersedes?: string | null;
}
/** offline_mode, max_staleness, warn_after, online_window, poll_interval: the §7.2 system defaults. */
const VALUE = ["allow_cached", 86400, 43200, 360, 300] as const;
const NO_VALUE = [null, null, null, null, null] as const;
let seq = 0;
const nextId = (): string => id(`f${String((seq += 1)).padStart(4, "0")}`);

async function insertSetting(c: Q, s: Setting = {}): Promise<string> {
  const settingId = s.id ?? nextId();
  const kind = s.kind ?? "set";
  await c.query(
    `INSERT INTO ${SETTINGS} (id, tenant_id, scope, store_id, kind, offline_mode, max_staleness_seconds, warn_after_seconds,
       online_window_seconds, poll_interval_seconds, reason, supersedes_revision_id, created_by_user_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      settingId,
      s.tenant ?? TENANT_A,
      s.scope ?? (s.store ? "store" : "tenant"),
      s.store ?? null,
      kind,
      ...(s.value ?? (kind === "set" ? VALUE : NO_VALUE)),
      s.reason ?? "Branch internet is slow",
      s.supersedes ?? null,
      ACTOR,
      CORR,
    ],
  );
  return settingId;
}

async function insertState(c: Q, columns: Record<string, unknown> = {}, tenant = TENANT_A, store = STORE_A1, device = DEVICE_A1): Promise<void> {
  const all: Record<string, unknown> = { tenant_id: tenant, store_id: store, device_id: device, ...columns };
  const names = Object.keys(all);
  await c.query(
    `INSERT INTO ${STATE} (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(all),
  );
}

interface Incident {
  tenant?: string;
  store?: string;
  device?: string;
  kind?: string;
  episode?: number;
  byMs?: number;
}
async function insertIncident(c: Q, i: Incident = {}, onConflict = ""): Promise<number> {
  const r = await c.query(
    `INSERT INTO ${INCIDENTS} (tenant_id, store_id, device_id, kind, untrusted_episode, by_ms, trusted_floor, from_at, anchored_at)
     VALUES ($1, $2, $3, $4, $5, $6, now(), now(), now()) ${onConflict}`,
    [i.tenant ?? TENANT_A, i.store ?? STORE_A1, i.device ?? DEVICE_A1, i.kind ?? "ran_ahead", i.episode ?? 1, i.byMs ?? 5000],
  );
  return r.rowCount ?? 0;
}

async function insertChangeSet(c: Q, csId: string, kind: string, critical?: boolean): Promise<void> {
  await c.query(
    `INSERT INTO change_sets (id, tenant_id, domain, kind, title, reason, created_by_user_id, correlation_id${critical === undefined ? "" : ", critical"})
     VALUES ($1, $2, 'pricing', $3, 'December', 'why', $4, $5${critical === undefined ? "" : `, ${critical}`})`,
    [csId, TENANT_A, kind, ACTOR, CORR],
  );
}

const countOf = async (table: string): Promise<number> =>
  Number((await guard().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!.n);

const applied = async (): Promise<boolean> =>
  (await guard().admin.query<{ x: string | null }>(`SELECT to_regclass($1)::text AS x`, [STATE])).rows[0]!.x !== null;

const RECEIVED = { last_received_revision: 2, last_received_epoch: 0, last_received_at: new Date() };
const APPLIED = { last_applied_revision: 2, last_applied_epoch: 0, device_applied_at: new Date(), last_applied_ack_at: new Date() };
const FAILED = { last_failed_revision: 2, last_failed_epoch: 0, last_failure_code: "hash_mismatch", last_failed_at: new Date() };

// -----------------------------------------------------------------------------
// Lifecycle
// -----------------------------------------------------------------------------

beforeAll(async () => {
  env = (await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1")).env;
  if (env === null) return;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  const a = env.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'rtv20-b2-a', 'A', 'EGP'), ($2, 'rtv20-b2-b', 'B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $4, 'A1', 'A1'), ($2, $4, 'A2', 'A2'), ($3, $5, 'B1', 'B1')`, [
    STORE_A1,
    STORE_A2,
    STORE_B1,
    TENANT_A,
    TENANT_B,
  ]);
  await a.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES
       ($1, $4, $6, sha256('a1')), ($2, $4, $7, sha256('a2')), ($3, $5, $8, sha256('b1'))`,
    [DEVICE_A1, DEVICE_A2, DEVICE_B1, TENANT_A, TENANT_B, STORE_A1, STORE_A2, STORE_B1],
  );
  // Two published revisions of A (both reached A1, only the first A2) and one of B, from before 0163.
  await fixture(async (c) => {
    for (const [cs, tenant, revision] of [
      [CS_OLD, TENANT_A, 1],
      [CS_OLD_2, TENANT_A, 2],
      [CS_B, TENANT_B, 1],
    ] as const) {
      await c.query(
        `INSERT INTO change_sets (id, tenant_id, domain, kind, title, created_by_user_id, correlation_id)
         VALUES ($1, $2, 'pricing', 'standard', 'Before 0163', $3, $4)`,
        [cs, tenant, ACTOR, CORR],
      );
      await c.query(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, $2, $3, 'publish', $4, $5)`,
        [tenant, revision, cs, ACTOR, CORR],
      );
    }
    await c.query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES
         ($1, $2, 1, $6, $7), ($1, $2, 2, $6, $7), ($1, $3, 1, $6, $7), ($4, $5, 1, $6, $7)`,
      [TENANT_A, STORE_A1, STORE_A2, TENANT_B, STORE_B1, ACTOR, CORR],
    );
  });
  await a.query(upSql);
  await a.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_test`);
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

// -----------------------------------------------------------------------------
// Shape
// -----------------------------------------------------------------------------

describe("0163 shape", () => {
  it.each([
    [pricingOfflinePolicyRevisions],
    [pricingDeviceRevisionState],
    [pricingDeviceClockIncidents],
    [changeSets],
    [pricingRevisions],
  ])("the Drizzle table declares exactly the columns in SQL (%#)", async (table) => {
    if (skip()) return;
    const declared = Object.values(getTableColumns(table) as Record<string, { name: string; notNull: boolean; getSQLType(): string }>)
      .map((c) => `${c.name}:${c.getSQLType()}:${c.notNull}`)
      .sort();
    const actual = await guard().admin.query<{ c: string }>(
      `SELECT attname || ':' || replace(format_type(atttypid, atttypmod), 'character(', 'char(') || ':' || attnotnull::text AS c
         FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`,
      [getTableName(table)],
    );
    const normalise = (rows: readonly string[]): string[] => rows.map((r) => r.replace(/timestamp( without time zone)?:/, "timestamp:")).sort();
    expect(normalise(actual.rows.map((r) => r.c))).toEqual(normalise(declared));
  });

  it("the Drizzle schema names every CHECK, key, foreign key and index in SQL, and no other", async () => {
    if (skip()) return;
    const src = readFileSync(resolve(__dirname, "..", "..", "src", "schema", "pricing", "pos-stream.ts"), "utf8");
    const declared = [...src.matchAll(/"((?:pricing_|uq_|ix_)[a-z_]+)"/g)]
      .map((m) => m[1]!)
      .filter((n) => !(TABLES as readonly string[]).includes(n));
    const actual = await guard().admin.query<{ n: string }>(
      `SELECT conname AS n FROM pg_constraint WHERE conrelid = ANY ($1::regclass[]) AND contype <> 'n'
       UNION SELECT indexrelid::regclass::text FROM pg_index WHERE indrelid = ANY ($1::regclass[])`,
      [TABLES],
    );
    // Left out: the names PostgreSQL generates for the unnamed `id` key and the `tenant_id` references.
    const named = actual.rows.map((r) => r.n).filter((n) => !/^pricing_(offline_policy_revisions_pkey|\w+_tenant_id_fkey)$/.test(n));
    expect([...new Set(declared)].sort()).toEqual(named.sort());
  });

  it("enables and FORCEs RLS: SELECT + INSERT, UPDATE on the device state only, no DELETE", async () => {
    if (skip()) return;
    for (const table of TABLES) {
      const rls = await guard().admin.query(`SELECT relrowsecurity AS on, relforcerowsecurity AS force FROM pg_class WHERE oid = $1::regclass`, [table]);
      const policies = await guard().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [table]);
      expect([table, rls.rows[0], policies.rows.map((r) => r.cmd)]).toEqual([
        table,
        { on: true, force: true },
        table === STATE ? ["INSERT", "SELECT", "UPDATE"] : ["INSERT", "SELECT"],
      ]);
    }
  });

  it("existing Change Sets and revisions are not critical", async () => {
    if (skip()) return;
    const r = await guard().admin.query<{ s: boolean; r: boolean }>(
      `SELECT bool_or(c.critical) AS s, bool_or(p.critical) AS r FROM change_sets c JOIN pricing_revisions p ON p.change_set_id = c.id`,
    );
    expect(r.rows[0]).toEqual({ s: false, r: false });
  });
});

// -----------------------------------------------------------------------------
// critical
// -----------------------------------------------------------------------------

describe("0163 critical", () => {
  const CS = id("0a301");
  const setCritical = (c: Q, value: boolean, extra = ""): Promise<unknown> =>
    c.query(`UPDATE change_sets SET critical = ${value}${extra} WHERE id = $1`, [CS]);

  it("only an emergency set is critical", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      expect(await sp(c, () => insertChangeSet(c, CS, "standard", true))).toBe("change_sets_critical_emergency_only");
      expect(await sp(c, () => insertChangeSet(c, CS, "emergency", true))).toBeNull();
    });
  });

  it("changes in a draft, and with a return to draft; never while the set stays or becomes anything else", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await insertChangeSet(c, CS, "emergency");
      expect(await sp(c, () => setCritical(c, true))).toBeNull();
      expect(await sp(c, () => setCritical(c, false, ", state = 'cancelled'"))).toMatch(/critical changes only in a draft, not in cancelled/);
      for (const state of ["validated", "pending_approval", "approved"]) {
        // Put the set in the state directly: its validation is not what this test is about.
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(
          `UPDATE change_sets SET state = $2, validated_at_revision = 2, preview_hash = $3, target_store_set_hash = $3, sensitive = true,
             approved_at = now(), approved_by_user_id = $4 WHERE id = $1`,
          [CS, state, `sha256:${"a".repeat(64)}`, ACTOR],
        );
        await c.query("SET LOCAL session_replication_role = origin");
        expect(await sp(c, () => setCritical(c, false))).toMatch(new RegExp(`critical changes only in a draft, not in ${state}`));
        // Unchanged, the flag does not get in the way of other updates.
        expect(await sp(c, () => setCritical(c, true, ", title = 'Same flag'"))).toBeNull();
      }
      expect(await sp(c, () => setCritical(c, false, ", state = 'draft', version = version + 1"))).toBeNull();
    });
  });

  it.each([
    [true, false],
    [false, true],
    [true, undefined],
  ])("a revision carries its set's flag (%s), whatever the insert says (%s)", async (setFlag, insertFlag) => {
    if (skip()) return;
    await superTx(async (c) => {
      await insertChangeSet(c, CS, "emergency", setFlag);
      const r = await c.query<{ critical: boolean }>(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id${insertFlag === undefined ? "" : ", critical"})
         VALUES (gen_random_uuid(), $1, 3, $2, 'emergency', $3, $4${insertFlag === undefined ? "" : `, ${insertFlag}`}) RETURNING critical`,
        [TENANT_A, CS, ACTOR, CORR],
      );
      expect(r.rows[0]).toEqual({ critical: setFlag });
    });
  });

  it("a revision of another kind can never be critical", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await insertChangeSet(c, CS, "emergency", true);
      expect(
        await sp(c, () =>
          c.query(
            `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
             VALUES (gen_random_uuid(), $1, 3, $2, 'publish', $3, $4)`,
            [TENANT_A, CS, ACTOR, CORR],
          ),
        ),
      ).toBe("pricing_revisions_critical_emergency_only");
    });
  });
});

// -----------------------------------------------------------------------------
// Offline settings
// -----------------------------------------------------------------------------

describe("0163 pricing_offline_policy_revisions", () => {
  const P = "pricing_offline_policy_revisions_";

  it.each<[string, Setting, string | null]>([
    ["the system defaults at the tenant level", {}, null],
    ["a Store override", { store: STORE_A1 }, null],
    ["a cleared Store override", { store: STORE_A1, kind: "clear" }, null],
    ["the loosest and tightest bounds", { value: ["online_only", 259200, 1, 3660, 3600] }, null],
    ["one second of staleness, the shortest poll", { value: ["deny_if_stale", 1, 1, 120, 60] }, null],
    ["a cleared tenant", { kind: "clear" }, `${P}clear_is_store`],
    ["a tenant scope with a Store", { scope: "tenant", store: STORE_A1 }, `${P}store_iff_scope`],
    ["a Store scope without a Store", { scope: "store" }, `${P}store_iff_scope`],
    ["an unknown scope", { scope: "terminal" }, `${P}scope`],
    ["an unknown kind", { store: STORE_A1, kind: "reset", value: NO_VALUE }, `${P}kind`],
    ["a set with a missing value", { value: ["allow_cached", 86400, null, 360, 300] }, `${P}value_whole`],
    ["a clear with a value", { store: STORE_A1, kind: "clear", value: VALUE }, `${P}value_whole`],
    ["an unknown mode", { value: ["block", 86400, 43200, 360, 300] }, `${P}mode`],
    ["zero staleness", { value: ["allow_cached", 0, 43200, 360, 300] }, `${P}max_staleness`],
    ["more than 72 h", { value: ["allow_cached", 259201, 43200, 360, 300] }, `${P}max_staleness`],
    ["a zero warning", { value: ["allow_cached", 86400, 0, 360, 300] }, `${P}warn_after`],
    ["a poll under a minute", { value: ["allow_cached", 86400, 43200, 360, 59] }, `${P}poll_interval`],
    ["a poll over an hour", { value: ["allow_cached", 86400, 43200, 3661, 3601] }, `${P}poll_interval`],
    ["an online window under poll + 60", { value: ["allow_cached", 86400, 43200, 359, 300] }, `${P}online_window`],
    ["no reason", { reason: "" }, `${P}reason_length`],
    ["a long reason", { reason: "x".repeat(201) }, `${P}reason_length`],
    ["a Store of another tenant", { store: STORE_B1 }, `${P}store_fk`],
  ])("%s", async (_name, setting, refused) => {
    if (skip()) return;
    expect(await superTx((c) => sp(c, () => insertSetting(c, setting)))).toBe(refused);
  });

  it("keeps one linear chain per scope", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      const tenant1 = await insertSetting(c);
      const store1 = await insertSetting(c, { store: STORE_A1 });
      await insertSetting(c, { store: STORE_A2 });
      expect(await sp(c, () => insertSetting(c))).toBe("uq_pricing_offline_policy_revisions_tenant_first");
      expect(await sp(c, () => insertSetting(c, { store: STORE_A1 }))).toBe("uq_pricing_offline_policy_revisions_store_first");
      const tenant2 = await insertSetting(c, { supersedes: tenant1 });
      expect(await sp(c, () => insertSetting(c, { supersedes: tenant1 }))).toBe("uq_pricing_offline_policy_revisions_supersedes");
      expect(await sp(c, () => insertSetting(c, { supersedes: tenant2 }))).toBeNull();
      expect(await sp(c, () => insertSetting(c, { store: STORE_A1, kind: "clear", supersedes: store1 }))).toBeNull();
    });
  });

  it("supersedes only a known, older revision of the same tenant, scope and Store", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      const tenant1 = await insertSetting(c);
      const store1 = await insertSetting(c, { store: STORE_A1 });
      const foreign = await insertSetting(c, { tenant: TENANT_B });
      expect(await sp(c, () => insertSetting(c, { supersedes: nextId() }))).toMatch(/supersedes an unknown revision/);
      expect(await sp(c, () => insertSetting(c, { supersedes: foreign }))).toMatch(/supersedes an unknown revision/);
      expect(await sp(c, () => insertSetting(c, { store: STORE_A1, supersedes: tenant1 }))).toMatch(/of another scope/);
      expect(await sp(c, () => insertSetting(c, { store: STORE_A2, supersedes: store1 }))).toMatch(/of another scope/);
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query(`UPDATE ${SETTINGS} SET created_at = now() + interval '1 second' WHERE id = $1`, [tenant1]);
      await c.query("SET LOCAL session_replication_role = origin");
      expect(await sp(c, () => insertSetting(c, { supersedes: tenant1 }))).toMatch(/is dated before the revision it supersedes/);
    });
  });

  it("the server sets created_at, and no role changes or removes a revision", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      const r = await c.query<{ now: boolean }>(
        `INSERT INTO ${SETTINGS} (id, tenant_id, scope, kind, offline_mode, max_staleness_seconds, warn_after_seconds, online_window_seconds,
           poll_interval_seconds, reason, created_by_user_id, correlation_id, created_at)
         VALUES ($1, $2, 'tenant', 'set', 'allow_cached', 86400, 43200, 360, 300, 'why', $3, $4, '2020-01-01T00:00:00Z')
         RETURNING created_at = now() AS now`,
        [nextId(), TENANT_A, ACTOR, CORR],
      );
      expect(r.rows[0]).toEqual({ now: true });
      expect(await sp(c, () => c.query(`UPDATE ${SETTINGS} SET reason = 'other'`))).toMatch(/append-only/);
      expect(await sp(c, () => c.query(`DELETE FROM ${SETTINGS}`))).toMatch(/append-only/);
      expect(await sp(c, () => c.query(`TRUNCATE ${SETTINGS}`))).toMatch(/append-only/);
    });
  });
});

// -----------------------------------------------------------------------------
// Device state
// -----------------------------------------------------------------------------

describe("0163 pricing_device_revision_state", () => {
  const P = "pricing_device_revision_state_";

  it.each<[string, Record<string, unknown>, string | null]>([
    ["a till that only polled", { last_check_at: new Date() }, null],
    ["a full report", { ...RECEIVED, ...APPLIED, ...FAILED, last_clock_state: "anchored" }, null],
    ["a revision without its epoch", { ...RECEIVED, last_received_epoch: null }, `${P}received_whole`],
    ["an ack without its device time", { ...APPLIED, device_applied_at: null }, `${P}applied_whole`],
    ["a failure without a code", { ...FAILED, last_failure_code: null }, `${P}failed_whole`],
    ["a negative epoch", { ...APPLIED, last_applied_epoch: -1 }, `${P}epochs`],
    ["an unknown failure code", { ...FAILED, last_failure_code: "other" }, `${P}failure_code`],
    ["an unknown clock state", { last_clock_state: "wrong" }, `${P}clock_state`],
    ["a received revision that does not exist", { ...RECEIVED, last_received_revision: 9 }, `${P}received_fk`],
    ["an applied revision that does not exist", { ...APPLIED, last_applied_revision: 9 }, `${P}applied_fk`],
    ["a failed revision that does not exist", { ...FAILED, last_failed_revision: 9 }, `${P}failed_fk`],
  ])("%s", async (_name, columns, refused) => {
    if (skip()) return;
    expect(await superTx((c) => sp(c, () => insertState(c, columns)))).toBe(refused);
  });

  it("refuses a revision that did not reach the Store, and a device of another Store or tenant", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      // Revision 2 reached A1 only.
      expect(await sp(c, () => insertState(c, APPLIED, TENANT_A, STORE_A2, DEVICE_A2))).toBe(`${P}applied_fk`);
      expect(await sp(c, () => insertState(c, {}, TENANT_A, STORE_A2, DEVICE_A1))).toBe(`${P}device_fk`);
      expect(await sp(c, () => insertState(c, {}, TENANT_A, STORE_A1, DEVICE_B1))).toBe(`${P}device_fk`);
    });
  });

  it("keeps one row per device, whose identity never changes", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await insertState(c);
      expect(await sp(c, () => insertState(c))).toBe(`${P}pk`);
      expect(await sp(c, () => c.query(`UPDATE ${STATE} SET store_id = $1, device_id = $2`, [STORE_A2, DEVICE_A2]))).toMatch(/never change/);
    });
  });

  it.each([
    ["received", RECEIVED],
    ["applied", APPLIED],
    ["failed", FAILED],
  ])("the recorded %s pair moves forward or repeats, never back or away", async (name, columns) => {
    if (skip()) return;
    const move = (c: Q, revision: number, epoch: number): Promise<unknown> =>
      c.query(`UPDATE ${STATE} SET last_${name}_revision = $1, last_${name}_epoch = $2`, [revision, epoch]);
    await superTx(async (c) => {
      await insertState(c, { ...columns, [`last_${name}_revision`]: 1, [`last_${name}_epoch`]: 3 });
      expect(await sp(c, () => move(c, 1, 3))).toBeNull();
      expect(await sp(c, () => move(c, 1, 2))).toMatch(/never moves back/);
      expect(await sp(c, () => move(c, 1, 4))).toBeNull();
      // A newer revision with a lower epoch is a later pair.
      expect(await sp(c, () => move(c, 2, 0))).toBeNull();
      expect(await sp(c, () => move(c, 1, 9))).toMatch(/never moves back/);
      const cleared = Object.keys(columns).map((k) => `${k} = NULL`).join(", ");
      expect(await sp(c, () => c.query(`UPDATE ${STATE} SET ${cleared}`))).toMatch(/never moves back/);
      expect(await sp(c, () => c.query(`UPDATE ${STATE} SET last_check_at = now(), last_clock_state = 'suspect'`))).toBeNull();
    });
  });
});

// -----------------------------------------------------------------------------
// Clock incidents
// -----------------------------------------------------------------------------

describe("0163 pricing_device_clock_incidents", () => {
  const P = "pricing_device_clock_incidents_";

  it("a resent incident is a no-op; another kind or episode is its own row", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      const skipDuplicate = "ON CONFLICT DO NOTHING";
      expect(await insertIncident(c, {}, skipDuplicate)).toBe(1);
      expect(await insertIncident(c, { byMs: 9 }, skipDuplicate)).toBe(0);
      expect(await insertIncident(c, { kind: "rolled_back" }, skipDuplicate)).toBe(1);
      expect(await insertIncident(c, { episode: 2 }, skipDuplicate)).toBe(1);
      const r = await c.query<{ by_ms: string }>(`SELECT by_ms::text FROM ${INCIDENTS} WHERE kind = 'ran_ahead' AND untrusted_episode = 1`);
      expect(r.rows).toEqual([{ by_ms: "5000" }]);
    });
  });

  it.each<[string, Incident, string]>([
    ["an unknown kind", { kind: "drift" }, `${P}kind`],
    ["episode zero", { episode: 0 }, `${P}episode`],
    ["a negative size", { byMs: -1 }, `${P}by_ms`],
    ["a device of another Store", { store: STORE_A2 }, `${P}device_fk`],
    ["a device of another tenant", { device: DEVICE_B1 }, `${P}device_fk`],
  ])("refuses %s", async (_name, incident, refused) => {
    if (skip()) return;
    expect(await superTx((c) => sp(c, () => insertIncident(c, incident)))).toBe(refused);
  });

  it("no role changes or removes an incident", async () => {
    if (skip()) return;
    await superTx(async (c) => {
      await insertIncident(c);
      expect(await sp(c, () => c.query(`UPDATE ${INCIDENTS} SET by_ms = 1`))).toMatch(/append-only/);
      expect(await sp(c, () => c.query(`DELETE FROM ${INCIDENTS}`))).toMatch(/append-only/);
      expect(await sp(c, () => c.query(`TRUNCATE ${INCIDENTS}`))).toMatch(/append-only/);
    });
  });
});

// -----------------------------------------------------------------------------
// Tenant isolation, production grants, down
// -----------------------------------------------------------------------------

/** One committed row of each table for A and for B; `cleanup` removes them. */
async function seedBoth(): Promise<void> {
  await fixture(async (c) => {
    await insertSetting(c);
    await insertSetting(c, { tenant: TENANT_B });
    await insertState(c, APPLIED);
    await insertState(c, {}, TENANT_B, STORE_B1, DEVICE_B1);
    await insertIncident(c);
    await insertIncident(c, { tenant: TENANT_B, store: STORE_B1, device: DEVICE_B1 });
  });
}
const cleanup = (): Promise<void> =>
  fixture(async (c) => {
    for (const table of TABLES) await c.query(`DELETE FROM ${table}`);
    await c.query(`DELETE FROM change_sets WHERE critical`);
  });

describe("0163 tenant isolation", () => {
  beforeAll(async () => {
    if (!skip()) await seedBoth();
  });
  afterAll(async () => {
    if (!skip()) await cleanup();
  });

  it.each(TABLES)("%s: a tenant reads its own rows only; no tenant reads nothing", async (table) => {
    if (skip()) return;
    const tenants = (guc: string | null): Promise<string[]> =>
      asApp(guard(), guc, async (c) => (await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM ${table}`)).rows.map((r) => r.tenant_id));
    expect(await tenants(TENANT_A)).toEqual([TENANT_A]);
    expect(await tenants(TENANT_B)).toEqual([TENANT_B]);
    expect(await tenants("")).toEqual([]);
    expect(await tenants(null)).toEqual([]);
  });

  it("a tenant cannot write a row of another tenant", async () => {
    if (skip()) return;
    for (const guc of [TENANT_A, "", null]) {
      await asApp(guard(), guc, async (c) => {
        const why = [
          await sp(c, () => insertSetting(c, { tenant: TENANT_B, store: STORE_B1 })),
          await sp(c, () => insertState(c, {}, TENANT_B, STORE_B1, DEVICE_B1)),
          await sp(c, () => insertIncident(c, { tenant: TENANT_B, store: STORE_B1, device: DEVICE_B1, episode: 7 })),
        ];
        for (const [i, w] of why.entries()) expect([TABLES[i], w]).toEqual([TABLES[i], expect.stringMatching(/row-level security/)]);
      });
    }
  });

  it("a tenant updates its own device state only, and deletes nothing", async () => {
    if (skip()) return;
    await asApp(guard(), TENANT_A, async (c) => {
      // No WHERE and no RETURNING: either would apply the SELECT policy too and hide a wrong UPDATE policy.
      expect((await c.query(`UPDATE ${STATE} SET last_check_at = now()`)).rowCount).toBe(1);
      for (const table of TABLES) expect([table, (await c.query(`DELETE FROM ${table}`)).rowCount]).toEqual([table, 0]);
    });
  });
});

describe("0163 production grants", () => {
  it("the domain role runs the whole flow and nothing wider", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(`CREATE ROLE ${DOMAIN_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await a.query(`GRANT USAGE ON SCHEMA public TO ${DOMAIN_ROLE}`);
    await a.query(`GRANT SELECT ON tenants, stores, devices TO ${DOMAIN_ROLE}`);
    for (const file of ["pos-pricing-stream-domain-grants.sql", "pricing-domain-grants.sql"]) {
      const statements = readFileSync(resolve(SQL_DIR, file), "utf8")
        .split("\n")
        .filter((line) => /^(GRANT|REVOKE) /.test(line));
      expect(statements.length).toBeGreaterThan(0);
      for (const s of statements) await a.query(s.replace(/:"domain_role"/g, `"${DOMAIN_ROLE}"`));
    }
    await superTx(async (c) => {
      await c.query(`SET LOCAL ROLE ${DOMAIN_ROLE}`);
      await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [TENANT_A]);
      const first = await insertSetting(c, { store: STORE_A1 });
      await insertSetting(c, { store: STORE_A1, kind: "clear", supersedes: first });
      await insertIncident(c, {}, "ON CONFLICT DO NOTHING");
      await insertState(c, RECEIVED);
      const every = { ...RECEIVED, ...APPLIED, ...FAILED, last_clock_state: "anchored", last_check_at: new Date() };
      await c.query(`UPDATE ${STATE} SET ${Object.keys(every).map((k, i) => `${k} = $${i + 1}`).join(", ")}`, Object.values(every));
      const cs = id("0a302");
      await insertChangeSet(c, cs, "emergency");
      await c.query(`UPDATE change_sets SET critical = true WHERE id = $1`, [cs]);
      const revision = await c.query<{ critical: boolean }>(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, 3, $2, 'emergency', $3, $4) RETURNING critical`,
        [TENANT_A, cs, ACTOR, CORR],
      );
      expect(revision.rows[0]).toEqual({ critical: true });

      for (const statement of [
        `UPDATE ${STATE} SET device_id = device_id`,
        `UPDATE ${STATE} SET store_id = store_id`,
        `UPDATE ${SETTINGS} SET reason = 'x'`,
        `UPDATE ${INCIDENTS} SET by_ms = 1`,
        `UPDATE pricing_revisions SET critical = false`,
        ...TABLES.flatMap((t) => [`DELETE FROM ${t}`, `TRUNCATE ${t}`]),
      ]) {
        expect([statement, await sp(c, () => c.query(statement))]).toEqual([statement, expect.stringMatching(/permission denied/)]);
      }
    });
  });
});

describe("0163 down", () => {
  const down = (): Promise<string | null> =>
    asMigrationOwner(guard(), OWNED, async () => {
      await guard().admin.query(`GRANT SELECT ON tenants TO ${OWNER_ROLE}`);
      try {
        return await runFile(downSql, OWNER_ROLE);
      } finally {
        await guard().admin.query(`REVOKE SELECT ON tenants FROM ${OWNER_ROLE}`);
      }
    });

  afterEach(async () => {
    if (!skip() && (await applied())) await cleanup();
  });

  it.each<[string, (c: Q) => Promise<unknown>]>([
    ["an offline setting", (c) => insertSetting(c, { tenant: TENANT_B })],
    ["a device state", (c) => insertState(c, {}, TENANT_B, STORE_B1, DEVICE_B1)],
    ["a clock incident", (c) => insertIncident(c)],
    ["a critical Change Set", (c) => insertChangeSet(c, id("0a303"), "emergency", true)],
  ])("refuses while %s is stored, and changes nothing (NOSUPERUSER owner, empty GUC)", async (_name, seed) => {
    if (skip()) return;
    await fixture(seed);
    expect(await down()).toMatch(/0163 down refused: 1 row\(s\)/);
    expect(await applied()).toBe(true);
  });

  it("drops everything when nothing is stored, is rerunnable, and the up applies again", async () => {
    if (skip()) return;
    const left = async (): Promise<number> =>
      Number(
        (
          await guard().admin.query<{ n: string }>(
            `SELECT (SELECT count(*) FROM pg_class WHERE relname = ANY ($1))
                  + (SELECT count(*) FROM pg_attribute WHERE attname = 'critical' AND NOT attisdropped
                      AND attrelid IN ('change_sets'::regclass, 'pricing_revisions'::regclass))
                  + (SELECT count(*) FROM pg_proc WHERE proname = ANY ($2)) AS n`,
            [TABLES, OWNED.functions.map((f) => f.replace("()", ""))],
          )
        ).rows[0]!.n,
      );
    expect(await left()).toBe(9);
    expect(await down()).toBeNull();
    expect(await left()).toBe(0);
    expect(await down()).toBeNull();
    expect(await countOf("pricing_revisions")).toBe(3);
    expect(await runFile(upSql)).toBeNull();
    expect(await left()).toBe(9);
  });
});
