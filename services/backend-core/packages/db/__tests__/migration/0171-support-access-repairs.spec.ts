/**
 * RTV-58: `0171_support_access_repairs` on a real PostgreSQL 16 (Testcontainers), on top of every earlier migration.
 *
 * Proves, as the NOBYPASSRLS app role unless said otherwise:
 *   - rows from before it, and the 0170 rules for a view, are unchanged;
 *   - a repair names one group and an active view of the same tenant and staff member, when asked for and when approved;
 *   - it never outlives that view, waiting or approved; one is open per group;
 *   - a stop of the view and an approval of its repair cannot cross;
 *   - a waiting repair ends with the parent's reason only after the parent ended so;
 *   - down removes the repairs and restores 0170; up and down as a NOSUPERUSER owner.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import {
  applyMigrationsBefore,
  asMigrationOwner,
  errorCode,
  runSqlFile,
  startPgEnvOrSkip,
} from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const ID = "0171_support_access_repairs";
const UP = resolve(DRIZZLE_DIR, `${ID}.sql`);
const DOWN = resolve(DRIZZLE_DIR, `${ID}.down.sql`);

const DENIED = "42501";
const CHECK = "23514";
const UNIQUE = "23505";

const SHOP = "0a000000-0000-7000-8000-000000580001";
const OTHER_SHOP = "0a000000-0000-7000-8000-000000580002";
const STAFF = "0a000000-0000-7000-8000-000000580011";
const STAFF_TOO = "0a000000-0000-7000-8000-000000580012";
const OWNER = "0a000000-0000-7000-8000-000000580013";
const MANAGER = "0a000000-0000-7000-8000-000000580014";
const EX_OWNER = "0a000000-0000-7000-8000-000000580015";
const OTHER_OWNER = "0a000000-0000-7000-8000-000000580016";
const NIL = "00000000-0000-0000-0000-000000000000";

let env: PgTestEnv | null = null;
/** The guard and the CHECKs as 0170 leaves them. */
let before: { readonly guard: string; readonly constraints: unknown[] };
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/** Run `fn` as the app role in one committed transaction, as staff (`platform`) or as a tenant. */
async function as<T>(who: "platform" | string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pg().app.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT set_config('app.current_tenant', $1, true), set_config('app.is_platform_admin', $2, true)`, [
      who === "platform" ? NIL : who,
      String(who === "platform"),
    ]);
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

const INSERT = `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason)
                VALUES ($1, $2, $3, 'view', 'Till 2 shows old prices')`;

/** Wait until some connection is blocked on another one's row lock. */
async function waitForLockWaiter(): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await pg().admin.query(
      `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows.length > 0) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error("no connection waits on a lock");
}

async function ask(tenant = SHOP, staff = STAFF): Promise<string> {
  const id = randomUUID();
  await as("platform", (c) => c.query(INSERT, [id, tenant, staff]));
  return id;
}

async function askRepair(parent: string | null, group: string | null = "tills", staff = STAFF, tenant = SHOP): Promise<string> {
  const id = randomUUID();
  await as("platform", (c) =>
    c.query(
      `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, repair_group, parent_grant_id)
       VALUES ($1, $2, $3, 'repair', 'Till 2 shows old prices', $4, $5)`,
      [id, tenant, staff, group, parent],
    ),
  );
  return id;
}

const update = (who: "platform" | string, id: string, set: string, params: unknown[] = []): Promise<number> =>
  as(who, async (c) => (await c.query(`UPDATE support_access_grants SET ${set} WHERE id = $1`, [id, ...params])).rowCount ?? 0);

const APPROVE = (hours: number): string =>
  `decided_at = now(), decided_by_user_id = $2, starts_at = now(), expires_at = now() + interval '${hours} hours'`;
const DECLINE = `decided_at = now(), decided_by_user_id = $2, ended_at = now(), end_reason = 'declined'`;
const end = (reason: string): string => `ended_at = now(), end_reason = '${reason}'`;
const approve = (id: string, by = OWNER, hours = 4): Promise<number> => update(SHOP, id, APPROVE(hours), [by]);

/** Move a row's clock back as the superuser, with the guard off (a fixture only). */
async function age(id: string, hours: number): Promise<void> {
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(
      `UPDATE support_access_grants
          SET requested_at = requested_at - $2 * interval '1 hour', request_expires_at = request_expires_at - $2 * interval '1 hour',
              decided_at = decided_at - $2 * interval '1 hour', starts_at = starts_at - $2 * interval '1 hour',
              expires_at = expires_at - $2 * interval '1 hour'
        WHERE id = $1`,
      [id, hours],
    );
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

/** Close every open row, so each test starts with none. */
async function closeAll(): Promise<void> {
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    await c.query(`UPDATE support_access_grants SET ended_at = now(), end_reason = 'tenant_suspended' WHERE ended_at IS NULL`);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

async function seed(): Promise<void> {
  const a = pg().admin;
  for (const id of [STAFF, STAFF_TOO, OWNER, MANAGER, EX_OWNER, OTHER_OWNER]) {
    await a.query(`INSERT INTO users (id, email, is_platform_admin) VALUES ($1, $2, $3)`, [
      id,
      `${id}@example.test`,
      id === STAFF || id === STAFF_TOO,
    ]);
  }
  await a.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv58-shop', 'Shop'), ($2, 'rtv58-other', 'Other')`, [
    SHOP,
    OTHER_SHOP,
  ]);
  const role = async (tenant: string, code: string): Promise<string> => {
    const id = randomUUID();
    await a.query(`INSERT INTO roles (id, tenant_id, code, name) VALUES ($1, $2, $3, $3)`, [id, tenant, code]);
    return id;
  };
  const owner = await role(SHOP, "owner");
  const manager = await role(SHOP, "tenant_admin");
  const otherOwner = await role(OTHER_SHOP, "owner");
  const member = (tenant: string, user: string, roleId: string, revoked = false): Promise<unknown> =>
    a.query(
      `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind, revoked_at)
       VALUES ($1, $2, $3, $4, 'all', CASE WHEN $5 THEN now() END)`,
      [randomUUID(), tenant, user, roleId, revoked],
    );
  await member(SHOP, OWNER, owner);
  await member(SHOP, STAFF, owner);
  await member(SHOP, MANAGER, manager);
  await member(SHOP, EX_OWNER, owner, true);
  await member(OTHER_SHOP, OTHER_OWNER, otherOwner);
}

const guardSource = async (db: PgTestEnv): Promise<string> =>
  (await db.admin.query<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'support_access_grants_guard'`)).rows[0]!.src;
const tableConstraints = async (db: PgTestEnv): Promise<unknown[]> =>
  (
    await db.admin.query(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'support_access_grants'::regclass ORDER BY conname`,
    )
  ).rows;

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0171-support-access-repairs.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
  before = { guard: await guardSource(env), constraints: await tableConstraints(env) };
  expect(await runSqlFile(env, UP)).toBeNull();
  await ensureAppRole(env);
  await seed();
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (!skip()) await closeAll();
});

async function activeView(hours = 4, staff = STAFF): Promise<string> {
  const id = await ask(SHOP, staff);
  await approve(id, OWNER, hours);
  return id;
}

/** Whether the grant's deadline equals the view's. */
async function sameDeadline(id: string, view: string, column: "expires_at" | "request_expires_at"): Promise<boolean> {
  const { rows } = await pg().admin.query<{ same: boolean }>(
    `SELECT r.${column} = v.expires_at AS same FROM support_access_grants r, support_access_grants v WHERE r.id = $1 AND v.id = $2`,
    [id, view],
  );
  return rows[0]!.same;
}

describe("0171: a repair request", () => {
  it("needs an active view of the same tenant and staff member", async () => {
    if (skip()) return;
    const waiting = await ask();
    expect(await errorCode(() => askRepair(waiting))).toBe(DENIED);
    await approve(waiting, OWNER, 1);
    const repair = await askRepair(waiting);
    expect(await errorCode(() => askRepair(repair, "sync"))).toBe(DENIED);
    expect(await errorCode(() => askRepair(waiting, "sync", STAFF_TOO))).toBe(DENIED);
    expect(await errorCode(() => askRepair(waiting, "sync", STAFF, OTHER_SHOP))).toBe(DENIED);
    expect(await errorCode(() => askRepair(randomUUID(), "sync"))).toBe(DENIED);
    expect(await errorCode(() => askRepair(null, "sync"))).toBe(DENIED);
    await age(waiting, 2);
    expect(await errorCode(() => askRepair(waiting, "sync"))).toBe(DENIED);
    const stopped = await activeView(4, STAFF_TOO);
    await update(SHOP, stopped, end("stopped_by_owner"));
    expect(await errorCode(() => askRepair(stopped, "sync", STAFF_TOO))).toBe(DENIED);
  });

  it("names one known group; a view names none and no parent", async () => {
    if (skip()) return;
    const view = await activeView();
    expect(await errorCode(() => askRepair(view, null))).toBe(CHECK);
    expect(await errorCode(() => askRepair(view, "prices"))).toBe(CHECK);
    const viewWith = (column: string, value: string): Promise<string | null> =>
      errorCode(() =>
        as("platform", (c) =>
          c.query(
            `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, ${column})
             VALUES (gen_random_uuid(), $1, $2, 'view', 'Till 2 shows old prices', $3)`,
            [SHOP, STAFF_TOO, value],
          ),
        ),
      );
    expect(await viewWith("repair_group", "tills")).toBe(CHECK);
    expect(await viewWith("parent_grant_id", view)).toBe(CHECK);
  });

  it("is one open per group, beside the view; a view is still one per tenant for 24 hours", async () => {
    if (skip()) return;
    const view = await activeView();
    const first = await askRepair(view);
    expect(await errorCode(() => askRepair(view))).toBe(UNIQUE);
    await expect(askRepair(view, "sync")).resolves.toBeTruthy();
    expect(await errorCode(() => ask())).toBe(UNIQUE);
    await update("platform", first, end("withdrawn"));
    await expect(askRepair(view)).resolves.toBeTruthy();
  });

  it("lapses with its view, and its group and parent are frozen", async () => {
    if (skip()) return;
    const view = await activeView(1);
    const id = await askRepair(view);
    expect(await sameDeadline(id, view, "request_expires_at")).toBe(true);
    expect(await errorCode(() => update("platform", id, `repair_group = 'sync'`))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, `parent_grant_id = NULL`))).toBe(DENIED);
  });
});

describe("0171: the second yes", () => {
  it("lasts as chosen, or until the view expires", async () => {
    if (skip()) return;
    const view = await activeView(4);
    const short = await askRepair(view);
    await approve(short, OWNER, 1);
    expect(await sameDeadline(short, view, "expires_at")).toBe(false);
    const long = await askRepair(view, "sync");
    await approve(long, OWNER, 24);
    expect(await sameDeadline(long, view, "expires_at")).toBe(true);
  });

  it("is an active owner's, like the first, and needs the view still active", async () => {
    if (skip()) return;
    const view = await activeView();
    const id = await askRepair(view);
    expect(await errorCode(() => approve(id, MANAGER, 1))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, APPROVE(1), [OWNER]))).toBe(DENIED);
    await update(SHOP, view, end("stopped_by_owner"));
    expect(await errorCode(() => approve(id, OWNER, 1))).toBe(DENIED);
  });

  it("an approval waits for an uncommitted stop of the view, then is refused", async () => {
    if (skip()) return;
    const view = await activeView();
    const id = await askRepair(view);
    let approval: Promise<string | null> | undefined;
    await as(SHOP, async (c) => {
      await c.query(`UPDATE support_access_grants SET ${end("stopped_by_owner")} WHERE id = $1`, [view]);
      approval = errorCode(() => approve(id, OWNER, 1));
      await waitForLockWaiter();
    });
    expect(await approval).toBe(DENIED);
  });
});

describe("0171: the end", () => {
  it("a waiting repair ends as stopped or ended by staff only after its view did", async () => {
    if (skip()) return;
    const view = await activeView();
    const id = await askRepair(view);
    expect(await errorCode(() => update(SHOP, id, end("stopped_by_owner")))).toBe(CHECK);
    expect(await errorCode(() => update("platform", id, end("ended_by_staff")))).toBe(CHECK);
    await update(SHOP, view, end("stopped_by_owner"));
    expect(await errorCode(() => update("platform", id, end("ended_by_staff")))).toBe(CHECK);
    expect(await update(SHOP, id, end("stopped_by_owner"))).toBe(1);
  });

  it("a repair that expired as its view was stopped can still be closed with it", async () => {
    if (skip()) return;
    const view = await activeView();
    const id = await askRepair(view);
    await approve(id, OWNER, 1);
    await age(id, 2);
    expect(await errorCode(() => update(SHOP, id, end("stopped_by_owner")))).toBe(DENIED);
    await update(SHOP, view, end("stopped_by_owner"));
    expect(await update(SHOP, id, end("stopped_by_owner"))).toBe(1);
  });

  it("an active repair ends alone, and the view stays", async () => {
    if (skip()) return;
    const view = await activeView();
    const id = await askRepair(view);
    await approve(id, OWNER, 1);
    expect(await update(SHOP, id, end("stopped_by_owner"))).toBe(1);
    await expect(askRepair(view)).resolves.toBeTruthy();
  });
});

describe("0171: down and round trip", () => {
  it("keeps the views, drops the repairs and restores 0170, as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    const view = await activeView();
    await askRepair(view);
    const owner = {
      role: "rtv58_repair_migration_owner",
      tables: ["users", "tenants", "support_access_grants"],
      functions: ["support_access_grants_guard()"],
    };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await guardSource(pg())).toBe(before.guard);
      expect(await tableConstraints(pg())).toEqual(before.constraints);
      const { rows } = await pg().admin.query(`SELECT id, kind FROM support_access_grants WHERE id = $1 OR kind = 'repair'`, [view]);
      expect(rows).toEqual([{ id: view, kind: "view" }]);
      expect(await errorCode(() => pg().admin.query(`DELETE FROM support_access_grants`))).toBe(DENIED);
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), UP, owner.role)).toBeNull();
      await pg().admin.query(`REASSIGN OWNED BY ${owner.role} TO CURRENT_USER`);
    });
    await ensureAppRole(pg());
    await expect(askRepair(view)).resolves.toBeTruthy();
  }, 60_000);
});
