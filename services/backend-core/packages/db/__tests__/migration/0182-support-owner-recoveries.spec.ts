/**
 * RTV-58: `0182_support_owner_recoveries` on a real PostgreSQL 16 (Testcontainers), as the NOBYPASSRLS app role unless
 * said otherwise:
 *   - staff start a recovery, waiting, with server time, for an active non-staff owner of an active tenant and with enough
 *     proof; one is open per tenant;
 *   - it is completed after its wait only, once, with this tenant's lost-owner invitation; accepted only after that;
 *   - each side ends it with its own reasons; a closed row is frozen and holds no address; nothing is ever deleted;
 *   - notices: one per person and subject, matching the recovery, and a first attempt time that retries never move;
 *   - down removes the recoveries and restores 0172 and 0181; up and down as a NOSUPERUSER owner.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { randomBytes, randomUUID } from "node:crypto";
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
const ID = "0182_support_owner_recoveries";
const UP = resolve(DRIZZLE_DIR, `${ID}.sql`);
const DOWN = resolve(DRIZZLE_DIR, `${ID}.down.sql`);
const DENIED = "42501";
const CHECK = "23514";
const UNIQUE = "23505";
const NIL = "00000000-0000-0000-0000-000000000000";
const id = (tail: string): string => `0a000000-0000-7000-8000-0000005802${tail}`;
const SHOP = id("01");
const OTHER_SHOP = id("02");
const PAUSED = id("03");
const STAFF = id("11");
const OWNER = id("12");
const ADMIN = id("13");
const MANAGER = id("14");
const EX_OWNER = id("15");
const STAFF_OWNER = id("16");
const PAUSED_OWNER = id("17");

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
const pg = (): PgTestEnv => env!;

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

/** Run as the superuser with every guard off (fixtures only). */
async function pastTheGuard(sql: string, params: unknown[] = []): Promise<void> {
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, params);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

interface Start {
  who?: "platform" | string;
  tenant?: string;
  lost?: string;
  onFile?: boolean;
  called?: boolean;
  documents?: string[];
  told?: string[];
  hours?: number;
  by?: string;
  email?: string;
}
async function start(s: Start = {}): Promise<string> {
  const row = randomUUID();
  await as(s.who ?? "platform", (c) =>
    c.query(
      `INSERT INTO support_owner_recoveries (id, tenant_id, lost_owner_user_id, new_owner_email, reason, proof_number_on_file,
         proof_called_back, proof_documents, told_owner_ids, wait_hours, started_by_user_id, started_at)
       VALUES ($1, $2, $3, $10, 'Phone and mailbox lost', $4, $5, $6, $7, $8, $9, now() - interval '9 days')`,
      [
        row, s.tenant ?? SHOP, s.lost ?? OWNER, s.onFile ?? true, s.called ?? true, s.documents ?? ["tax_card"],
        s.told ?? [s.lost ?? OWNER], s.hours ?? 24, s.by ?? STAFF, s.email ?? "New@Example.com",
      ],
    ),
  );
  return row;
}
const update = (who: "platform" | string, row: string, set: string, params: unknown[] = []): Promise<number> =>
  as(who, async (c) => (await c.query(`UPDATE support_owner_recoveries SET ${set} WHERE id = $1`, [row, ...params])).rowCount ?? 0);
const age = (row: string, hours: number): Promise<void> =>
  pastTheGuard(`UPDATE support_owner_recoveries SET started_at = started_at - make_interval(hours => $2::int) WHERE id = $1`, [row, hours]);
/** Tell the lost owner, the email sent `hours` ago. */
async function told(row: string, hours: number): Promise<void> {
  await notice(row);
  await pastTheGuard(
    `UPDATE support_access_notices SET state = 'sent', attempts = 1, first_attempt_at = t, last_attempt_at = t, sent_at = t, created_at = t
       FROM (SELECT now() - make_interval(hours => $2::int) AS t) x WHERE recovery_id = $1`,
    [row, hours],
  );
}
/** A recovery that may be completed now. */
async function ready(input: Start = {}): Promise<string> {
  const row = await start(input);
  await age(row, 24);
  await told(row, 24);
  return row;
}
interface Invited { role?: string; access?: string; email?: string; status?: string; expires?: string }
async function invitation(tenant = SHOP, kind: string | null = "lost_owner", i: Invited = {}): Promise<string> {
  const row = randomUUID();
  await pg().admin.query(
    `INSERT INTO invitations (id, tenant_id, email, role_id, store_access_kind, invited_by_user_id, token_hash, expires_at)
     SELECT $1, $2, $3, r.id, $6, $4, $5, now() + $7::interval FROM roles r WHERE r.tenant_id = $2 AND r.code = $8`,
    [row, tenant, i.email ?? "new@example.com", STAFF, randomBytes(32), i.access ?? "all", i.expires ?? "7 days", i.role ?? "owner"],
  );
  if (kind !== null) {
    await as("platform", (c) =>
      c.query(`INSERT INTO support_owner_invitations (invitation_id, tenant_id, kind, created_by_user_id) VALUES ($1, $2, $3, $4)`, [
        row, tenant, kind, STAFF,
      ]),
    );
  }
  if (i.status !== undefined) await pg().admin.query(`UPDATE invitations SET status = $2 WHERE id = $1`, [row, i.status]);
  return row;
}
const complete = async (row: string, invited?: string, by = STAFF): Promise<number> =>
  update("platform", row, "completed_by_user_id = $2, completed_at = now(), invitation_id = $3", [by, invited ?? (await invitation())]);
const end = (reason: string, by?: string): string =>
  `ended_at = now(), end_reason = '${reason}'${by === undefined ? "" : `, ended_by_user_id = '${by}'`}`;
async function read(row: string): Promise<Record<string, unknown>> {
  return (await pg().admin.query(`SELECT * FROM support_owner_recoveries WHERE id = $1`, [row])).rows[0];
}
async function notice(recovery: string, type = "recovery_started", tenant = SHOP, to = OWNER): Promise<string> {
  const row = randomUUID();
  await as("platform", (c) =>
    c.query(
      `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, recovery_id, recipient_user_id, recipient_kind, first_attempt_at)
       VALUES ($1, $2, $3, $4, $4, $5, 'fallback', now())`,
      [row, tenant, type, recovery, to],
    ),
  );
  return row;
}

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0182-support-owner-recoveries.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
  expect(await runSqlFile(env, UP)).toBeNull();
  await ensureAppRole(env);
  const a = env.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, status) VALUES ($1, 'rtv58-r1', 'One', 'active'), ($2, 'rtv58-r2', 'Two', 'active'), ($3, 'rtv58-r3', 'Three', 'suspended')`,
    [SHOP, OTHER_SHOP, PAUSED],
  );
  await a.query(
    `INSERT INTO roles (id, tenant_id, code, name) SELECT gen_random_uuid(), t, c, c
       FROM unnest($1::uuid[]) t, unnest(ARRAY['owner', 'tenant_admin', 'store_manager']) c`,
    [[SHOP, OTHER_SHOP, PAUSED]],
  );
  const people: Array<[string, boolean, string | null, string, boolean]> = [
    [STAFF, true, null, "", false],
    [OWNER, false, SHOP, "owner", false],
    [ADMIN, false, SHOP, "tenant_admin", false],
    [MANAGER, false, SHOP, "store_manager", false],
    [EX_OWNER, false, SHOP, "owner", true],
    [STAFF_OWNER, true, SHOP, "owner", false],
    [PAUSED_OWNER, false, PAUSED, "owner", false],
  ];
  for (const [user, staff, tenant, role, revoked] of people) {
    await a.query(`INSERT INTO users (id, email, is_platform_admin) VALUES ($1, $2, $3)`, [user, `${user}@example.com`, staff]);
    if (tenant === null) continue;
    await a.query(
      `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind, revoked_at)
       SELECT gen_random_uuid(), $1, $2, id, 'all', CASE WHEN $4 THEN now() END FROM roles WHERE tenant_id = $1 AND code = $3`,
      [tenant, user, role, revoked],
    );
  }
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (skip()) return;
  await pastTheGuard("DELETE FROM support_access_notices");
  await pastTheGuard("DELETE FROM support_owner_recoveries");
});

describe("0182: starting", () => {
  it("starts waiting, with the server's time, and one at a time per tenant", async () => {
    if (skip()) return;
    const row = await start();
    const { rows } = await pg().admin.query(
      `SELECT started_at > now() - interval '1 minute' AS fresh, new_owner_email = 'new@example.com' AS address FROM support_owner_recoveries WHERE id = $1`,
      [row],
    );
    expect(rows).toEqual([{ fresh: true, address: true }]);
    expect(await errorCode(() => start())).toBe(UNIQUE);
    await update("platform", row, end("lapsed"));
    await expect(start()).resolves.toBeTruthy();
  });

  it.each<[string, Start, string]>([
    ["a tenant context", { who: SHOP }, DENIED],
    ["a suspended tenant", { tenant: PAUSED, lost: PAUSED_OWNER }, DENIED],
    ["a former owner", { lost: EX_OWNER }, DENIED],
    ["a tenant admin", { lost: ADMIN }, DENIED],
    ["a staff account", { lost: STAFF_OWNER }, DENIED],
    ["another tenant's owner", { tenant: OTHER_SHOP }, DENIED],
    ["a number on file that was not called", { called: false, documents: ["tax_card", "lease"] }, CHECK],
    ["a call back without a document", { documents: [] }, CHECK],
    ["no number and one document", { onFile: false, called: false }, CHECK],
    ["no number and the same document twice", { onFile: false, called: false, documents: ["lease", "lease"] }, CHECK],
    ["a call without a number on file", { onFile: false, documents: ["tax_card", "lease"] }, CHECK],
    ["an unknown document", { documents: ["selfie"] }, CHECK],
    ["a lost owner who is not told", { told: [ADMIN] }, CHECK],
    ["a starter who is not staff", { by: ADMIN }, DENIED],
    ["an empty address", { email: "" }, CHECK],
    ["a wait under a day", { hours: 23 }, CHECK],
  ])("refuses %s", async (_name, input, code) => {
    if (skip()) return;
    expect(await errorCode(() => start(input))).toBe(code);
  });

  it("accepts two different documents when there is no number on file", async () => {
    if (skip()) return;
    await expect(start({ onFile: false, called: false, documents: ["tax_card", "lease"], hours: 72 })).resolves.toBeTruthy();
  });
});

describe("0182: completing and accepting", () => {
  it("waits, completes once, sends again, and is accepted without keeping the address", async () => {
    if (skip()) return;
    const row = await start();
    await age(row, 24);
    // Nobody was told.
    expect(await errorCode(() => complete(row))).toBe(DENIED);
    await told(row, 23);
    expect(await errorCode(() => complete(row))).toBe(DENIED);
    expect(await errorCode(() => update("platform", row, "accepted_at = now()"))).toBe(DENIED);
    await pastTheGuard(`UPDATE support_access_notices SET sent_at = sent_at - interval '1 hour' WHERE recovery_id = $1`, [row]);
    expect(await errorCode(() => complete(row, undefined, OWNER))).toBe(DENIED);
    expect(await complete(row)).toBe(1);
    const first = await read(row);
    expect(await errorCode(() => update("platform", row, "completed_by_user_id = $2", [OWNER]))).toBe(DENIED);
    const second = await invitation();
    expect(await update("platform", row, "invitation_id = $2", [second])).toBe(1);
    expect((await read(row))["completed_at"]).toEqual(first["completed_at"]);
    expect(await errorCode(() => update("platform", row, "accepted_at = now()"))).toBe(DENIED);
    await pg().admin.query(`UPDATE invitations SET status = 'accepted' WHERE id = $1`, [second]);
    expect(await update("platform", row, "accepted_at = now()")).toBe(1);
    expect(await read(row)).toMatchObject({ new_owner_email: null, ended_at: null, accepted_at: expect.any(Date) });
    expect(await errorCode(() => update("platform", row, end("cancelled_by_staff", STAFF)))).toBe(DENIED);
  });

  it("takes only a usable owner invitation to the address given at the start", async () => {
    if (skip()) return;
    const row = await ready();
    for (const wrong of [
      { email: "else@example.com" }, { role: "store_manager" }, { access: "specific" }, { status: "revoked" }, { expires: "-1 minute" },
    ]) {
      expect(await errorCode(async () => complete(row, await invitation(SHOP, "lost_owner", wrong)))).toBe(DENIED);
    }
    expect(await errorCode(async () => complete(row, await invitation(SHOP, null)))).toBe(DENIED);
    expect(await errorCode(async () => complete(row, await invitation(SHOP, "first_owner")))).toBe(DENIED);
    expect(await errorCode(async () => complete(row, await invitation(OTHER_SHOP)))).toBe(DENIED);
  });

  it("counts from when the last person was told; a dead address adds at most 6 hours, a retry nothing", async () => {
    if (skip()) return;
    const row = await start();
    const toldAt = async (): Promise<number | null> => {
      const { rows } = await pg().admin.query<{ h: number | null }>(
        `SELECT round(extract(epoch FROM now() - support_owner_recovery_told_at($1)) / 3600)::int AS h`, [row],
      );
      return rows[0]!.h;
    };
    const set = (person: string, sql: string): Promise<void> =>
      pastTheGuard(`UPDATE support_access_notices SET ${sql} WHERE recovery_id = $1 AND recipient_user_id = $2`, [row, person]);
    const ago = (h: number): string => `now() - interval '${h} hours'`;
    expect(await toldAt()).toBeNull();
    await notice(row);
    await notice(row, "recovery_started", SHOP, ADMIN);
    await set(OWNER, `state = 'sent', attempts = 1, first_attempt_at = ${ago(30)}, last_attempt_at = ${ago(30)}, sent_at = ${ago(30)}`);
    expect(await toldAt()).toBeNull();
    await set(ADMIN, `attempts = 9, first_attempt_at = ${ago(20)}, last_attempt_at = ${ago(1)}`);
    expect(await toldAt()).toBe(14);
    await set(ADMIN, `state = 'sent', sent_at = ${ago(1)}`);
    expect(await toldAt()).toBe(14);
    await set(ADMIN, `state = 'skipped', sent_at = NULL`);
    expect(await toldAt()).toBe(30);
    await set(OWNER, `state = 'skipped', sent_at = NULL`);
    expect(await toldAt()).toBeNull();
  });

  it("a mail outage holds the wait up: it counts from the first email that was taken", async () => {
    if (skip()) return;
    const row = await start();
    await notice(row);
    const set = (sql: string): Promise<void> => pastTheGuard(`UPDATE support_access_notices SET ${sql} WHERE recovery_id = $1`, [row]);
    const toldHoursAgo = async (): Promise<number | null> =>
      (await pg().admin.query<{ h: number | null }>(
        `SELECT round(extract(epoch FROM now() - support_owner_recovery_told_at($1)) / 3600)::int AS h`, [row],
      )).rows[0]!.h;
    await set(`attempts = 40, first_attempt_at = now() - interval '90 hours', last_attempt_at = now()`);
    expect(await toldHoursAgo()).toBeNull();
    await set(`state = 'sent', sent_at = now() - interval '2 hours'`);
    expect(await toldHoursAgo()).toBe(2);
  });

  it("does not count as told while an owner who had to be told has no notice", async () => {
    if (skip()) return;
    const row = await start();
    await age(row, 24);
    await notice(row, "recovery_started", SHOP, STAFF);
    await pastTheGuard(
      `UPDATE support_access_notices SET state = 'sent', attempts = 1, first_attempt_at = t, last_attempt_at = t, sent_at = t, created_at = t
         FROM (SELECT now() - interval '30 hours' AS t) x WHERE recovery_id = $1`,
      [row],
    );
    expect(await errorCode(() => complete(row))).toBe(DENIED);
    await notice(row);
    await pastTheGuard(`UPDATE support_access_notices SET first_attempt_at = now() - interval '30 hours' WHERE recovery_id = $1`, [row]);
    expect(await complete(row)).toBe(1);
  });

  it("sends again after the person told was removed, but not for a suspended tenant", async () => {
    if (skip()) return;
    const row = await ready();
    await complete(row);
    await pastTheGuard(`UPDATE support_access_notices SET state = 'skipped', sent_at = NULL WHERE recovery_id = $1`, [row]);
    expect(await update("platform", row, "invitation_id = $2", [await invitation()])).toBe(1);
    const next = await invitation();
    await pastTheGuard(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [SHOP]);
    try {
      expect(await errorCode(() => update("platform", row, "invitation_id = $2", [next]))).toBe(DENIED);
    } finally {
      await pastTheGuard(`UPDATE tenants SET status = 'active' WHERE id = $1`, [SHOP]);
    }
  });

  it("never changes what was started", async () => {
    if (skip()) return;
    const row = await start();
    for (const set of [
      "new_owner_email = 'else@example.com'", "new_owner_email = NULL", "wait_hours = 48", "reason = 'Something else entirely'",
      `lost_owner_user_id = '${ADMIN}'`, "told_owner_ids = '{}'", "started_at = now() - interval '9 days'", "proof_called_back = false",
    ]) {
      expect([DENIED, CHECK]).toContain(await errorCode(() => update("platform", row, set)));
    }
  });
});

describe("0182: ending", () => {
  it("the shop's owner or admin cancels, also after it was completed; nobody else does it for them", async () => {
    if (skip()) return;
    const row = await ready();
    await complete(row);
    expect(await errorCode(() => update(SHOP, row, end("cancelled_by_shop", MANAGER)))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, row, end("cancelled_by_shop", STAFF_OWNER)))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, row, end("cancelled_by_shop", EX_OWNER)))).toBe(DENIED);
    expect(await errorCode(() => update("platform", row, end("cancelled_by_shop", OWNER)))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, row, end("lapsed")))).toBe(DENIED);
    expect(await errorCode(() => update(SHOP, row, "accepted_at = now()"))).toBe(DENIED);
    expect(await update(OTHER_SHOP, row, end("cancelled_by_shop", ADMIN))).toBe(0);
    expect(await update(SHOP, row, end("cancelled_by_shop", ADMIN))).toBe(1);
    expect(await read(row)).toMatchObject({ new_owner_email: null, end_reason: "cancelled_by_shop", ended_by_user_id: ADMIN });
    expect(await errorCode(() => update("platform", row, "accepted_at = now()"))).toBe(DENIED);
  });

  it.each(["owner_signed_in", "members_changed", "tenant_suspended", "lapsed"])("staff context ends it as %s, naming nobody", async (reason) => {
    if (skip()) return;
    const row = await start();
    expect(await errorCode(() => update("platform", row, end(reason, STAFF)))).toBe(CHECK);
    expect(await update("platform", row, end(reason))).toBe(1);
  });

  it("a staff cancel names who; an unknown reason is refused; rows are never deleted", async () => {
    if (skip()) return;
    const row = await start();
    expect(await errorCode(() => update("platform", row, end("cancelled_by_staff")))).toBe(CHECK);
    expect(await errorCode(() => update("platform", row, end("cancelled_by_staff", ADMIN)))).toBe(CHECK);
    expect(await errorCode(() => update("platform", row, end("because")))).toBe(CHECK);
    expect(await errorCode(() => pg().admin.query(`DELETE FROM support_owner_recoveries`))).toBe(DENIED);
    expect(await errorCode(() => pg().admin.query(`TRUNCATE support_owner_recoveries CASCADE`))).toBe(DENIED);
    expect(await update("platform", row, end("cancelled_by_staff", STAFF))).toBe(1);
  });

  it("a tenant sees only its own; an unset tenant sees none", async () => {
    if (skip()) return;
    await start();
    const seen = (who: string): Promise<number> =>
      as(who, async (c) => (await c.query(`SELECT 1 FROM support_owner_recoveries`)).rowCount ?? 0);
    expect([await seen(SHOP), await seen(OTHER_SHOP), await seen("")]).toEqual([1, 0, 0]);
  });
});

describe("0182: notices", () => {
  it("one per person and stage, for a recovery of the same tenant", async () => {
    if (skip()) return;
    const row = await ready();
    expect(await errorCode(() => notice(row))).toBe(UNIQUE);
    expect(await errorCode(() => notice(row, "recovery_completed"))).toBe(DENIED);
    await complete(row);
    await expect(notice(row, "recovery_completed")).resolves.toBeTruthy();
    expect(await errorCode(() => notice(row, "recovery_completed", OTHER_SHOP, ADMIN))).toBe(DENIED);
    expect(await errorCode(() => notice(row, "recovery_accepted"))).toBe(DENIED);
    expect(await errorCode(() => notice(row, "suspension"))).toBe(DENIED);
  });

  it("the first attempt time is set by the first attempt and never moves", async () => {
    if (skip()) return;
    const row = await notice(await start());
    const attempt = (): Promise<unknown> =>
      as(SHOP, (c) => c.query(`UPDATE support_access_notices SET attempts = attempts + 1, first_attempt_at = NULL WHERE id = $1`, [row]));
    const times = async (): Promise<{ first: Date | null; last: Date | null }> =>
      (await pg().admin.query(`SELECT first_attempt_at AS first, last_attempt_at AS last FROM support_access_notices WHERE id = $1`, [row])).rows[0];
    expect(await times()).toEqual({ first: null, last: null });
    await attempt();
    const one = await times();
    expect(one.first).toEqual(one.last);
    await attempt();
    const two = await times();
    expect(two.first).toEqual(one.first);
    expect(two.last!.getTime()).toBeGreaterThan(one.last!.getTime());
  });
});

describe("0182: rollback", () => {
  it("revokes pending lost-owner invitations, keeps the rest, and runs up again as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    const row = await ready();
    const [lost, first] = [await invitation(), await invitation(OTHER_SHOP, "first_owner")];
    await complete(row, lost);
    await as("platform", (c) =>
      c.query(
        `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, recipient_user_id, recipient_kind)
         VALUES (gen_random_uuid(), $1, 'suspension', gen_random_uuid(), $2, 'member')`,
        [SHOP, OWNER],
      ),
    );
    const owner = {
      role: "rtv58_recoveries_owner",
      tables: ["users", "tenants", "invitations", "support_access_notices", "support_owner_invitations", "support_owner_recoveries"],
      functions: ["support_access_notices_guard()", "support_owner_recoveries_guard()", "support_owner_recovery_told_at(uuid)"],
    };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      const kept = await pg().admin.query(`SELECT subject_type FROM support_access_notices`);
      expect(kept.rows).toEqual([{ subject_type: "suspension" }]);
      expect(await runSqlFile(pg(), UP, owner.role)).toBeNull();
      await pg().admin.query(`REASSIGN OWNED BY ${owner.role} TO CURRENT_USER`);
    });
    const { rows } = await pg().admin.query<{ id: string; status: string }>(`SELECT id, status FROM invitations WHERE id = ANY($1)`, [[lost, first]]);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [lost]: "revoked", [first]: "pending" });
    await ensureAppRole(pg());
    await expect(start()).resolves.toBeTruthy();
  }, 60_000);
});
