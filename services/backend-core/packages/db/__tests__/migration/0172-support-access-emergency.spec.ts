/**
 * RTV-58: `0172_support_access_emergency` on a real PostgreSQL 16 (Testcontainers), on top of every earlier migration.
 *
 * Proves, as the NOBYPASSRLS app role unless said otherwise:
 *   - views and repairs keep the 0170 and 0171 rules;
 *   - an emergency is active at once for exactly one server hour, with the contact attempts, and is never decided or moved;
 *   - its report (staff) and review (an active owner) are each set once, alone, only when it is over;
 *   - a notice is inserted unsent by staff, moves forward in its own tenant only, and is never deleted;
 *   - down removes the emergencies and notices and restores 0171; up and down as a NOSUPERUSER owner.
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
const ID = "0172_support_access_emergency";
const UP = resolve(DRIZZLE_DIR, `${ID}.sql`);
const DOWN = resolve(DRIZZLE_DIR, `${ID}.down.sql`);

const DENIED = "42501";
const CHECK = "23514";
const UNIQUE = "23505";

const SHOP = "0a000000-0000-7000-8000-000000590001";
const OTHER_SHOP = "0a000000-0000-7000-8000-000000590002";
const STAFF = "0a000000-0000-7000-8000-000000590011";
const STAFF_TOO = "0a000000-0000-7000-8000-000000590012";
const OWNER = "0a000000-0000-7000-8000-000000590013";
const MANAGER = "0a000000-0000-7000-8000-000000590014";
const EX_OWNER = "0a000000-0000-7000-8000-000000590015";
const OTHER_OWNER = "0a000000-0000-7000-8000-000000590016";
const NIL = "00000000-0000-0000-0000-000000000000";

let env: PgTestEnv | null = null;
/** The guard and the CHECKs as 0171 leaves them. */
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
  await a.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv58-e-shop', 'Shop'), ($2, 'rtv58-e-other', 'Other')`, [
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
    console.warn(`\n[0172-support-access-emergency.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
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

const TWO_CALLS = JSON.stringify([
  { at: "2026-12-24T09:00:00Z", note: "Called, no answer" },
  { at: "2026-12-24T09:10:00Z", note: "Messaged, not read" },
]);

async function enter(attempts: string | null = TWO_CALLS, staff = STAFF, who: "platform" | string = "platform"): Promise<string> {
  const id = randomUUID();
  await as(who, (c) =>
    c.query(
      `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, contact_attempts)
       VALUES ($1, $2, $3, 'emergency', 'No till can sell', $4)`,
      [id, SHOP, staff, attempts],
    ),
  );
  return id;
}

const REPORT = `staff_report = 'Restarted the till service.', reported_at = now()`;
const REVIEW = `reviewed_at = now(), reviewed_by_user_id = $2`;

/** An emergency that has ended. */
async function overEmergency(): Promise<string> {
  const id = await enter();
  await update("platform", id, end("ended_by_staff"));
  return id;
}

interface NoticeInput {
  readonly tenant?: string;
  readonly type?: string;
  readonly subject?: string;
  readonly grant?: string | null;
  readonly to?: string;
  readonly kind?: string;
  readonly who?: "platform" | string;
}

async function notice(input: NoticeInput = {}): Promise<string> {
  const id = randomUUID();
  const type = input.type ?? "suspension";
  const subject = input.subject ?? input.grant ?? randomUUID();
  await as(input.who ?? "platform", (c) =>
    c.query(
      `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, grant_id, recipient_user_id, recipient_kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, input.tenant ?? SHOP, type, subject, input.grant ?? null, input.to ?? OWNER, input.kind ?? "member"],
    ),
  );
  return id;
}

const updateNotice = (who: "platform" | string, id: string, set: string): Promise<number> =>
  as(who, async (c) => (await c.query(`UPDATE support_access_notices SET ${set} WHERE id = $1`, [id])).rowCount ?? 0);
const ATTEMPT = `attempts = attempts + 1, last_attempt_at = now()`;
const SENT = `state = 'sent', sent_at = now()`;

describe("0172: an emergency entry", () => {
  it("is active at once for one hour of the server's clock, whatever the caller sends", async () => {
    if (skip()) return;
    const id = randomUUID();
    await as("platform", (c) =>
      c.query(
        `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, contact_attempts, requested_at, request_expires_at)
         VALUES ($1, $2, $3, 'emergency', 'No till can sell', $4, now() + interval '9 days', now() + interval '10 days')`,
        [id, SHOP, STAFF, TWO_CALLS],
      ),
    );
    const { rows } = await pg().admin.query(
      `SELECT request_expires_at, decided_at, starts_at = requested_at AS at_once, abs(extract(epoch FROM starts_at - now())) < 60 AS now,
              extract(epoch FROM expires_at - starts_at)::int AS seconds
         FROM support_access_grants WHERE id = $1`,
      [id],
    );
    expect(rows).toEqual([{ request_expires_at: null, decided_at: null, at_once: true, now: true, seconds: 3600 }]);
  });

  it("is a platform context's only, and states 2 to 10 contact attempts", async () => {
    if (skip()) return;
    expect(await errorCode(() => enter(TWO_CALLS, STAFF, SHOP))).toBe(DENIED);
    const eleven = JSON.stringify(Array.from({ length: 11 }, () => ({ at: "2026-12-24T09:00:00Z", note: "Called" })));
    for (const attempts of [null, "null", "{}", "[]", '[{"note":"Called"}]', eleven, "[1,null]", "[{},{}]", `[${TWO_CALLS},${TWO_CALLS}]`]) {
      expect(await errorCode(() => enter(attempts))).toBe(CHECK);
    }
    expect(
      await errorCode(() =>
        as("platform", (c) =>
          c.query(
            `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, contact_attempts)
             VALUES (gen_random_uuid(), $1, $2, 'view', 'Till 2 shows old prices', $3)`,
            [SHOP, STAFF, TWO_CALLS],
          ),
        ),
      ),
    ).toBe(CHECK);
  });

  it("is one open per staff member and tenant, beside a view, and carries no repair", async () => {
    if (skip()) return;
    const id = await enter();
    expect(await errorCode(() => enter())).toBe(UNIQUE);
    await expect(enter(TWO_CALLS, STAFF_TOO)).resolves.toBeTruthy();
    await expect(ask()).resolves.toBeTruthy();
    expect(await errorCode(() => askRepair(id))).toBe(DENIED);
    await age(id, 2);
    await expect(enter()).resolves.toBeTruthy();
  });

  it("is never decided, lengthened or rewritten", async () => {
    if (skip()) return;
    const id = await enter();
    expect(await errorCode(() => approve(id))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, id, DECLINE, [OWNER]))).toBe(DENIED);
    for (const who of ["platform", SHOP]) {
      expect(await errorCode(() => update(who, id, `expires_at = expires_at + interval '1 hour'`))).toBe(DENIED);
      expect(await errorCode(() => update(who, id, `contact_attempts = '[1, 2]'`))).toBe(DENIED);
      expect(await errorCode(() => update(who, id, `reason = 'Another reason'`))).toBe(DENIED);
    }
  });

  it("ends by the shop, the staff member or a suspension, but is not withdrawn", async () => {
    if (skip()) return;
    for (const [who, reason] of [
      [SHOP, "stopped_by_owner"],
      ["platform", "ended_by_staff"],
      ["platform", "tenant_suspended"],
    ] as const) {
      expect(await update(who, await enter(), end(reason))).toBe(1);
    }
    expect(await errorCode(async () => update("platform", await enter(), end("withdrawn")))).toBe(CHECK);
  });

  it("is not visible to another tenant", async () => {
    if (skip()) return;
    const id = await enter();
    expect(await update(OTHER_SHOP, id, end("stopped_by_owner"))).toBe(0);
  });
});

describe("0172: the report and the review", () => {
  it("wait until the entry is over: ended, or expired", async () => {
    if (skip()) return;
    const id = await enter();
    expect(await errorCode(() => update("platform", id, REPORT))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, id, REVIEW, [OWNER]))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, `${end("ended_by_staff")}, ${REPORT}`))).toBe(DENIED);
    await age(id, 2);
    expect(await update("platform", id, REPORT)).toBe(1);
    expect(await update(SHOP, id, REVIEW, [OWNER])).toBe(1);
    expect(await update("platform", await overEmergency(), REPORT)).toBe(1);
  });

  it("the report is staff's, once, 10 to 2000 characters, with the server's time", async () => {
    if (skip()) return;
    const id = await overEmergency();
    expect(await errorCode(() => update(SHOP, id, REPORT))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, `staff_report = 'Too short'`))).toBe(CHECK);
    expect(await errorCode(() => update("platform", id, `staff_report = repeat('x', 2001)`))).toBe(CHECK);
    expect(await errorCode(() => update("platform", id, `staff_report = ' Restarted the till. '`))).toBe(CHECK);
    expect(await update("platform", id, `staff_report = 'Restarted the till.', reported_at = now() - interval '9 days'`)).toBe(1);
    const { rows } = await pg().admin.query(`SELECT reported_at > now() - interval '1 minute' AS now FROM support_access_grants WHERE id = $1`, [id]);
    expect(rows).toEqual([{ now: true }]);
    expect(await errorCode(() => update("platform", id, `staff_report = 'Changed my mind.'`))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, `staff_report = NULL, reported_at = NULL`))).toBe(DENIED);
  });

  it("the review is an active owner's, once, also without a report, and never the staff member's", async () => {
    if (skip()) return;
    const id = await overEmergency();
    for (const by of [MANAGER, EX_OWNER, OTHER_OWNER]) {
      expect(await errorCode(() => update(SHOP, id, REVIEW, [by]))).toBe(DENIED);
    }
    expect(await errorCode(() => update("platform", id, REVIEW, [OWNER]))).toBe(DENIED);
    // STAFF is an owner of SHOP in this fixture; the CHECK still refuses them.
    expect(await errorCode(() => update(SHOP, id, REVIEW, [STAFF]))).toBe(CHECK);
    expect(await update(SHOP, id, REVIEW, [OWNER])).toBe(1);
    expect(await errorCode(() => update(SHOP, id, REVIEW, [OWNER]))).toBe(DENIED);
    expect(await update("platform", id, REPORT)).toBe(1);
  });

  it("nothing else changes with them, and only an emergency has them", async () => {
    if (skip()) return;
    const id = await overEmergency();
    expect(await errorCode(() => update("platform", id, `${REPORT}, reason = 'Another reason'`))).toBe(DENIED);
    expect(await errorCode(() => update("platform", id, `${REPORT}, ended_at = now()`))).toBe(DENIED);
    const view = await ask();
    await approve(view);
    await update(SHOP, view, end("stopped_by_owner"));
    expect(await errorCode(() => update("platform", view, REPORT))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, view, REVIEW, [OWNER]))).toBe(DENIED);
  });
});

describe("0172: views and repairs are unchanged", () => {
  it("still wait for a decision and lapse", async () => {
    if (skip()) return;
    const view = await ask();
    await approve(view, OWNER, 2);
    const repair = await askRepair(view);
    await approve(repair, OWNER, 1);
    const { rows } = await pg().admin.query(
      `SELECT kind, request_expires_at IS NOT NULL AS waits, decided_at = starts_at AS decided, contact_attempts
         FROM support_access_grants WHERE id = ANY($1) ORDER BY kind`,
      [[view, repair]],
    );
    expect(rows).toEqual([
      { kind: "repair", waits: true, decided: true, contact_attempts: null },
      { kind: "view", waits: true, decided: true, contact_attempts: null },
    ]);
    await update(SHOP, view, end("stopped_by_owner"));
    const late = await ask();
    await age(late, 25);
    expect(await errorCode(() => approve(late))).toBe(DENIED);
  });
});

describe("0172: notices", () => {
  it("one per person and subject, inserted unsent by a platform context", async () => {
    if (skip()) return;
    const grant = await enter();
    await notice({ type: "emergency", grant });
    expect(await errorCode(() => notice({ type: "emergency", grant }))).toBe(UNIQUE);
    await expect(notice({ type: "emergency", grant, to: MANAGER })).resolves.toBeTruthy();
    expect(await errorCode(() => notice({ who: SHOP }))).toBe(DENIED);
    expect(
      await errorCode(() =>
        as("platform", (c) =>
          c.query(
            `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, recipient_user_id, recipient_kind, state, attempts, last_attempt_at, sent_at)
             VALUES (gen_random_uuid(), $1, 'suspension', gen_random_uuid(), $2, 'member', 'sent', 1, now(), now())`,
            [SHOP, OWNER],
          ),
        ),
      ),
    ).toBe(DENIED);
  });

  it("names a grant of its own tenant and kind; a suspension names none", async () => {
    if (skip()) return;
    const emergency = await enter();
    const view = await ask();
    await expect(notice({ type: "request", grant: view })).resolves.toBeTruthy();
    expect(await errorCode(() => notice({ type: "request", grant: emergency }))).toBe(DENIED);
    expect(await errorCode(() => notice({ type: "emergency", grant: view }))).toBe(DENIED);
    expect(await errorCode(() => notice({ type: "emergency", grant: emergency, tenant: OTHER_SHOP }))).toBe(DENIED);
    expect(await errorCode(() => notice({ type: "emergency", grant: emergency, subject: randomUUID() }))).toBe(CHECK);
    expect(await errorCode(() => notice({ type: "emergency" }))).toBe(CHECK);
    expect(await errorCode(() => notice({ type: "suspension", grant: emergency }))).toBe(DENIED);
  });

  it("moves forward only: attempts by one, then sent, then frozen", async () => {
    if (skip()) return;
    const id = await notice();
    expect(await errorCode(() => updateNotice(SHOP, id, SENT))).toBe(CHECK);
    expect(await errorCode(() => updateNotice(SHOP, id, `attempts = 2, last_attempt_at = now()`))).toBe(DENIED);
    expect(await updateNotice(SHOP, id, ATTEMPT)).toBe(1);
    expect(await updateNotice(SHOP, id, ATTEMPT)).toBe(1);
    expect(await errorCode(() => updateNotice(SHOP, id, `attempts = 0, last_attempt_at = NULL`))).toBe(DENIED);
    expect(await updateNotice(SHOP, id, SENT)).toBe(1);
    expect(await errorCode(() => updateNotice(SHOP, id, ATTEMPT))).toBe(DENIED);
    expect(await errorCode(() => updateNotice(SHOP, id, `state = 'pending', sent_at = NULL`))).toBe(DENIED);
  });

  it("can be skipped, with or without an attempt, and then stays so", async () => {
    if (skip()) return;
    for (const attempts of [0, 1]) {
      const id = await notice();
      if (attempts > 0) await updateNotice(SHOP, id, ATTEMPT);
      expect(await updateNotice(SHOP, id, `state = 'skipped'`)).toBe(1);
      expect(await errorCode(() => updateNotice(SHOP, id, ATTEMPT))).toBe(DENIED);
      expect(await errorCode(() => updateNotice(SHOP, id, `state = 'pending'`))).toBe(DENIED);
    }
  });

  it("progress is the tenant's context's; staff and another tenant change nothing", async () => {
    if (skip()) return;
    const id = await notice();
    expect(await errorCode(() => updateNotice("platform", id, ATTEMPT))).toBe(DENIED);
    expect(await updateNotice(OTHER_SHOP, id, ATTEMPT)).toBe(0);
    expect(await errorCode(() => updateNotice(SHOP, id, `recipient_user_id = '${MANAGER}'`))).toBe(DENIED);
  });

  it("is seen once, by a member, and never for a request", async () => {
    if (skip()) return;
    const id = await notice();
    expect(await updateNotice(SHOP, id, `seen_at = now() - interval '9 days'`)).toBe(1);
    const { rows } = await pg().admin.query(`SELECT seen_at > now() - interval '1 minute' AS now FROM support_access_notices WHERE id = $1`, [id]);
    expect(rows).toEqual([{ now: true }]);
    expect(await errorCode(() => updateNotice(SHOP, id, `seen_at = NULL`))).toBe(DENIED);
    expect(await updateNotice(SHOP, id, ATTEMPT)).toBe(1);
    const fallback = await notice({ kind: "fallback" });
    expect(await errorCode(() => updateNotice(SHOP, fallback, `seen_at = now()`))).toBe(CHECK);
    const request = await notice({ type: "request", grant: await ask() });
    expect(await errorCode(() => updateNotice(SHOP, request, `seen_at = now()`))).toBe(CHECK);
  });

  it("is never deleted or truncated, also by the superuser", async () => {
    if (skip()) return;
    await notice();
    expect(await errorCode(() => pg().admin.query(`DELETE FROM support_access_notices`))).toBe(DENIED);
    expect(await errorCode(() => pg().admin.query(`TRUNCATE support_access_notices`))).toBe(DENIED);
  });
});

describe("0172: down and round trip", () => {
  it("keeps views and repairs, drops emergencies and notices and restores 0171, as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    const view = await ask();
    await approve(view);
    const repair = await askRepair(view);
    await notice({ type: "emergency", grant: await enter() });
    const count = async (): Promise<number> =>
      Number((await pg().admin.query(`SELECT count(*) AS n FROM support_access_grants WHERE kind <> 'emergency'`)).rows[0].n);
    const kept = await count();
    const owner = {
      role: "rtv58_emergency_migration_owner",
      tables: ["users", "tenants", "support_access_grants", "support_access_notices"],
      functions: ["support_access_grants_guard()", "support_access_notices_guard()"],
    };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await guardSource(pg())).toBe(before.guard);
      expect(await tableConstraints(pg())).toEqual(before.constraints);
      expect(await count()).toBe(kept);
      const { rows } = await pg().admin.query(`SELECT count(*)::int AS n FROM support_access_grants WHERE id = ANY($1) AND ended_at IS NULL`, [[view, repair]]);
      expect(rows).toEqual([{ n: 2 }]);
      const { rows: nullable } = await pg().admin.query(
        `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'support_access_grants' AND column_name = 'request_expires_at'`,
      );
      expect(nullable).toEqual([{ is_nullable: "NO" }]);
      expect(await errorCode(() => pg().admin.query(`DELETE FROM support_access_grants`))).toBe(DENIED);
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), UP, owner.role)).toBeNull();
      await pg().admin.query(`REASSIGN OWNED BY ${owner.role} TO CURRENT_USER`);
    });
    await ensureAppRole(pg());
    await expect(enter()).resolves.toBeTruthy();
  }, 60_000);
});
