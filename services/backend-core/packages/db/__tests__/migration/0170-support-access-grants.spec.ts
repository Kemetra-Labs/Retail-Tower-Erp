/**
 * RTV-58: `0170_support_access_grants` on a real PostgreSQL 16 (Testcontainers), on top of every earlier migration.
 *
 * Proves, as the NOBYPASSRLS app role unless said otherwise:
 *   - a request is inserted undecided, by a platform context only, with server times, for an active tenant, one open per
 *     staff member and tenant (a waiting second request included); a lapsed or ended one does not block a new one;
 *   - only an active owner of the tenant decides, once, before the request lapses, and never on their own request;
 *     the approved time is at most 24 hours and never moves;
 *   - each side may end a grant only with its own reasons; an ended row is frozen; nothing is ever deleted;
 *   - tenants see only their own rows; an empty or unset tenant setting sees none and raises no error;
 *   - up, down and up again as a NOSUPERUSER owner.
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
const ID = "0170_support_access_grants";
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

/** Wait until some connection is blocked on an advisory lock. */
async function waitForAdvisoryWaiter(): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await pg().admin.query(
      `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    );
    if (rows.length > 0) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error("no connection waits on the advisory lock");
}

async function ask(tenant = SHOP, staff = STAFF): Promise<string> {
  const id = randomUUID();
  await as("platform", (c) => c.query(INSERT, [id, tenant, staff]));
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

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0170-support-access-grants.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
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

describe("0170: a request", () => {
  it("gets server times, whatever the caller sends", async () => {
    if (skip()) return;
    const id = randomUUID();
    await as("platform", (c) =>
      c.query(
        `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, requested_at, request_expires_at)
         VALUES ($1, $2, $3, 'view', 'Till 2 shows old prices', now() + interval '9 days', now() + interval '99 days')`,
        [id, SHOP, STAFF],
      ),
    );
    const { rows } = await pg().admin.query<{ fresh: boolean; hours: number }>(
      `SELECT requested_at BETWEEN now() - interval '1 minute' AND now() AS fresh,
              extract(epoch FROM request_expires_at - requested_at)::int / 3600 AS hours
         FROM support_access_grants WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ fresh: true, hours: 24 });
  });

  it("cannot be inserted by a tenant, already decided, for another kind, or with a bad reason", async () => {
    if (skip()) return;
    const insert = (who: "platform" | string, columns: string, values: string): Promise<string | null> =>
      errorCode(() =>
        as(who, (c) =>
          c.query(
            `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, ${columns}) VALUES (gen_random_uuid(), $1, $2, ${values})`,
            [SHOP, STAFF],
          ),
        ),
      );
    const ok = `'view', 'Till 2 shows old prices'`;
    expect(await insert(SHOP, "kind, reason", ok)).toBe(DENIED);
    expect(await insert("platform", "kind, reason, decided_at, decided_by_user_id", `${ok}, now(), '${OWNER}'`)).toBe(DENIED);
    expect(await insert("platform", "kind, reason, starts_at, expires_at", `${ok}, now(), now()`)).toBe(DENIED);
    expect(await insert("platform", "kind, reason", `'emergency', 'Till 2 shows old prices'`)).toBe(CHECK);
    expect(await insert("platform", "kind, reason", `'view', 'help'`)).toBe(CHECK);
    expect(await insert("platform", "kind, reason, ticket_ref", `${ok}, 'a@b'`)).toBe(CHECK);
  });

  it("is one open per staff member and tenant; lapsed, expired or ended ones do not block", async () => {
    if (skip()) return;
    const first = await ask();
    expect(await errorCode(() => ask())).toBe(UNIQUE);
    await expect(ask(OTHER_SHOP)).resolves.toBeTruthy();
    await expect(ask(SHOP, STAFF_TOO)).resolves.toBeTruthy();
    await age(first, 25);
    const second = await ask();
    await approve(second, OWNER, 1);
    expect(await errorCode(() => ask())).toBe(UNIQUE);
    await age(second, 2);
    const third = await ask();
    await update("platform", third, end("withdrawn"));
    await expect(ask()).resolves.toBeTruthy();
  });

  it("a second request waits for an uncommitted first one, then is refused", async () => {
    if (skip()) return;
    let second: Promise<string | null> | undefined;
    await as("platform", async (c) => {
      await c.query(INSERT, [randomUUID(), SHOP, STAFF]);
      second = errorCode(() => ask());
      await waitForAdvisoryWaiter();
    });
    expect(await second).toBe(UNIQUE);
  });

  it("a request arriving as another lapses waits for that one's uncommitted approval", async () => {
    if (skip()) return;
    const id = await ask();
    await age(id, 24 - 1 / 3600);
    let second: Promise<string | null> | undefined;
    await as(SHOP, async (c) => {
      await c.query(`UPDATE support_access_grants SET ${APPROVE(4)} WHERE id = $1`, [id, OWNER]);
      await new Promise((done) => setTimeout(done, 1_200));
      second = errorCode(() => ask());
      await waitForAdvisoryWaiter();
    });
    expect(await second).toBe(UNIQUE);
  });

  it("is refused outside READ COMMITTED and for a tenant that is not active", async () => {
    if (skip()) return;
    const c = await pg().app.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await c.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      expect(await errorCode(() => c.query(INSERT, [randomUUID(), SHOP, STAFF]))).toBe("25000");
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    const id = await ask();
    await pg().admin.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [SHOP]);
    try {
      expect(await errorCode(() => ask(SHOP, STAFF_TOO))).toBe(DENIED);
      expect(await errorCode(() => approve(id))).toBe(DENIED);
      expect(await update("platform", id, end("tenant_suspended"))).toBe(1);
    } finally {
      await pg().admin.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [SHOP]);
    }
  });
});

describe("0170: the decision", () => {
  it("an active owner approves; the database sets the start and keeps the chosen length", async () => {
    if (skip()) return;
    const id = await ask();
    expect(await approve(id, OWNER, 4)).toBe(1);
    const { rows } = await pg().admin.query<{ same: boolean; hours: number }>(
      `SELECT starts_at = decided_at AS same, extract(epoch FROM expires_at - starts_at)::int / 3600 AS hours
         FROM support_access_grants WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ same: true, hours: 4 });
  });

  it("ignores the caller's clock", async () => {
    if (skip()) return;
    const id = await ask();
    await as(SHOP, async (c) => {
      await c.query(
        `UPDATE support_access_grants SET decided_at = '2026-10-29T12:00:00Z', decided_by_user_id = $2,
                starts_at = '2026-10-29T12:00:00Z', expires_at = '2026-10-30T12:00:00Z' WHERE id = $1`,
        [id, OWNER],
      );
    });
    const { rows } = await pg().admin.query(
      `SELECT decided_at BETWEEN now() - interval '1 minute' AND now() AS fresh,
              extract(epoch FROM expires_at - starts_at)::int AS seconds FROM support_access_grants WHERE id = $1`,
      [id],
    );
    expect(rows).toEqual([{ fresh: true, seconds: 86_400 }]);
  });

  it("a removed owner and an owner found only in temporary tables cannot decide", async () => {
    if (skip()) return;
    const id = await ask();
    await pg().admin.query(`UPDATE memberships SET deleted_at = now() WHERE user_id = $1`, [OWNER]);
    try {
      expect(await errorCode(() => approve(id))).toBe(DENIED);
    } finally {
      await pg().admin.query(`UPDATE memberships SET deleted_at = NULL WHERE user_id = $1`, [OWNER]);
    }
    const spoofed = as(SHOP, async (c) => {
      await c.query(`CREATE TEMP TABLE roles ON COMMIT DROP AS SELECT id, 'owner'::text AS code FROM public.roles`);
      await c.query(`UPDATE public.support_access_grants SET ${APPROVE(4)} WHERE id = $1`, [id, MANAGER]);
    });
    expect(await errorCode(() => spoofed)).toBe(DENIED);
  });

  it.each([
    ["a tenant admin", MANAGER, DENIED],
    ["a revoked owner", EX_OWNER, DENIED],
    ["another shop's owner", OTHER_OWNER, DENIED],
    ["the staff member, even as an owner", STAFF, CHECK],
  ])("%s cannot approve or decline", async (_who, user, code) => {
    if (skip()) return;
    const id = await ask();
    expect(await errorCode(() => approve(id, user))).toBe(code);
    expect(await errorCode(() => update(SHOP, id, DECLINE, [user]))).toBe(code);
  });

  it("staff cannot decide for the shop, and no one approves more than 24 hours", async () => {
    if (skip()) return;
    const id = await ask();
    expect(await errorCode(() => update("platform", id, APPROVE(4), [OWNER]))).toBe(DENIED);
    expect(await errorCode(() => approve(id, OWNER, 25))).toBe(CHECK);
    expect(await errorCode(() => approve(id, OWNER, 0))).toBe(CHECK);
    expect(await errorCode(() => update(SHOP, id, `decided_at = now(), decided_by_user_id = $2`, [OWNER]))).toBe(CHECK);
  });

  it("is made once and never moves; a lapsed request cannot be approved", async () => {
    if (skip()) return;
    const id = await ask();
    await approve(id);
    expect(await errorCode(() => approve(id, OWNER, 24))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, id, `expires_at = expires_at + interval '1 hour'`))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, `expires_at = expires_at + interval '1 hour'`))).toBe(DENIED);
    const late = await ask(SHOP, STAFF_TOO);
    await age(late, 25);
    expect(await errorCode(() => approve(late))).toBe(DENIED);
  });

  it("two owners' crossing answers: one wins", async () => {
    if (skip()) return;
    const id = await ask();
    const results = await Promise.all([
      errorCode(() => approve(id)),
      errorCode(() => update(SHOP, id, DECLINE, [OWNER])),
    ]);
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r === DENIED)).toHaveLength(1);
  });
});

describe("0170: the end", () => {
  it("each side ends a grant only with its own reasons, in the right state", async () => {
    if (skip()) return;
    const id = await ask();
    expect(await errorCode(() => update(SHOP, id, end("withdrawn")))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, id, end("stopped_by_owner")))).toBe(CHECK);
    expect(await errorCode(() => update("platform", id, end("ended_by_staff")))).toBe(CHECK);
    await approve(id);
    expect(await errorCode(() => update("platform", id, end("stopped_by_owner")))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, id, end("ended_by_staff")))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, end("withdrawn")))).toBe(CHECK);
    expect(await errorCode(() => update(SHOP, id, end("because")))).not.toBeNull();
    expect(await update(SHOP, id, end("stopped_by_owner"))).toBe(1);
  });

  it.each([
    ["declined", async (id: string) => update(SHOP, id, DECLINE, [OWNER])],
    ["withdrawn", async (id: string) => update("platform", id, end("withdrawn"))],
    ["ended_by_staff", async (id: string) => { await approve(id); return update("platform", id, end("ended_by_staff")); }],
    ["tenant_suspended", async (id: string) => update("platform", id, end("tenant_suspended"))],
  ])("%s ends the row and freezes it", async (reason, act) => {
    if (skip()) return;
    const id = await ask();
    expect(await act(id)).toBe(1);
    expect(await errorCode(() => update("platform", id, `end_reason = NULL, ended_at = NULL`))).toBe(DENIED);
    expect(await errorCode(() => approve(id))).toBe(DENIED);
    const { rows } = await pg().admin.query(`SELECT end_reason FROM support_access_grants WHERE id = $1`, [id]);
    expect(rows).toEqual([{ end_reason: reason }]);
  });

  it("a lapsed request or an expired grant is closed only with its tenant", async () => {
    if (skip()) return;
    const lapsed = await ask();
    await age(lapsed, 25);
    expect(await errorCode(() => update("platform", lapsed, end("withdrawn")))).toBe(DENIED);
    const expired = await ask(SHOP, STAFF_TOO);
    await approve(expired, OWNER, 1);
    await age(expired, 2);
    expect(await errorCode(() => update(SHOP, expired, end("stopped_by_owner")))).toBe(DENIED);
    expect(await update("platform", lapsed, end("tenant_suspended"))).toBe(1);
    expect(await update("platform", expired, end("tenant_suspended"))).toBe(1);
  });

  it("a server clock that stepped back does not block a stop", async () => {
    if (skip()) return;
    const id = await ask();
    await approve(id);
    await age(id, -0.01);
    expect(await update(SHOP, id, end("stopped_by_owner"))).toBe(1);
  });

  it("the request is frozen, and no role deletes or truncates, the superuser included", async () => {
    if (skip()) return;
    const id = await ask();
    for (const set of [`ticket_ref = 'RTV-1'`, `requested_at = requested_at - interval '1 hour'`, `request_expires_at = now()`, `reason = 'Another reason'`, `staff_user_id = '${STAFF_TOO}'`, `tenant_id = '${OTHER_SHOP}'`]) {
      expect(await errorCode(() => update("platform", id, set))).toBe(DENIED);
    }
    expect(await errorCode(() => pg().admin.query(`DELETE FROM support_access_grants WHERE id = $1`, [id]))).toBe(DENIED);
    expect(await errorCode(() => pg().admin.query(`TRUNCATE support_access_grants`))).toBe(DENIED);
  });
});

describe("0170: isolation", () => {
  it("a tenant sees and changes only its own rows; an empty or unset tenant sees none", async () => {
    if (skip()) return;
    const id = await ask();
    const seen = (who: string): Promise<number> =>
      as(who, async (c) => (await c.query(`SELECT 1 FROM support_access_grants WHERE id = $1`, [id])).rowCount ?? 0);
    expect(await seen(SHOP)).toBe(1);
    expect(await seen(OTHER_SHOP)).toBe(0);
    expect(await seen("")).toBe(0);
    expect(await update(OTHER_SHOP, id, APPROVE(4), [OTHER_OWNER])).toBe(0);
    const { rows } = await pg().app.query(`SELECT 1 FROM support_access_grants`);
    expect(rows).toEqual([]);
  });

  it("row security is forced, and a context with both settings may not decide", async () => {
    if (skip()) return;
    const { rows } = await pg().admin.query(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'support_access_grants'::regclass`,
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const id = await ask();
    const both = as(SHOP, async (c) => {
      await c.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await c.query(`UPDATE support_access_grants SET ${APPROVE(4)} WHERE id = $1`, [id, OWNER]);
    });
    expect(await errorCode(() => both)).toBe(DENIED);
  });
});

describe("0170: down and round trip", () => {
  it("runs down and up as a NOSUPERUSER owner, and a second down is a no-op", async () => {
    if (skip()) return;
    const owner = {
      role: "rtv58_migration_owner",
      tables: ["users", "tenants", "support_access_grants"],
      functions: ["support_access_grants_guard()"],
    };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), UP, owner.role)).toBeNull();
      await pg().admin.query(`REASSIGN OWNED BY ${owner.role} TO CURRENT_USER`);
    });
    await ensureAppRole(pg());
    await expect(ask()).resolves.toBeTruthy();
  }, 60_000);
});
