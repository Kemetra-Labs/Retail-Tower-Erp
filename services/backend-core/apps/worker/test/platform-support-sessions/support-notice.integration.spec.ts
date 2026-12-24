/**
 * RTV-58 — the support notice repository on real PostgreSQL 16 (every migration applied), as the
 * NOBYPASSRLS app role holding only the hand-run grants on the two support access tables.
 *
 * Docker policy: a missing Docker is a HARD failure; the Docker-free job excludes this file.
 */
import { randomUUID } from "node:crypto";

import { Pool } from "pg";

import {
  applyAllUpAndCreateAppRole,
  endPoolQuietly,
  guardPool,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../../packages/db/__tests__/_helpers/postgres-container";
import { PgSupportNoticeRepository } from "../../src/platform-support-sessions/support-notice.repository";

const PROBE = "rtv58_notice_probe";
const SHOP = randomUUID();
const OTHER = randomUUID();
const STAFF = randomUUID();
const STAFF_2 = randomUUID();
const OWNER = randomUUID();
const ADMIN = randomUUID();
const GONE = randomUUID();

let env: PgTestEnv;
let pool: Pool;
let repo: PgSupportNoticeRepository;

const admin = (sql: string, params: unknown[] = []) => env.admin.query(sql, params);

/** One superuser transaction after `setting`. */
async function inAdminTx(setting: string, sql: string, params: unknown[]): Promise<void> {
  const c = await env.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query(setting);
    await c.query(sql, params);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}
/** With the guards off: a fixture only. */
const fixture = (sql: string, params: unknown[] = []) => inAdminTx("SET LOCAL session_replication_role = replica", sql, params);
const asPlatform = (sql: string, params: unknown[]) => inAdminTx("SET LOCAL app.is_platform_admin = 'true'", sql, params);

async function grant(kind: "view" | "emergency"): Promise<string> {
  const id = randomUUID();
  await asPlatform(
    `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, contact_attempts)
     VALUES ($1, $2, $3, $4, 'Till 2 shows old prices', $5)`,
    [id, SHOP, STAFF, kind, kind === "view" ? null : JSON.stringify([1, 2].map(() => ({ at: "2026-12-24T09:00:00Z", note: "Called" })))],
  );
  return id;
}

async function notice(type: "request" | "emergency" | "suspension", to = OWNER, grantId: string | null = null, kind = "member", tenant = SHOP): Promise<string> {
  const id = randomUUID();
  await asPlatform(
    `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, grant_id, recipient_user_id, recipient_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, tenant, type, grantId ?? randomUUID(), grantId, to, kind],
  );
  return id;
}

const row = async (id: string) =>
  (await admin(`SELECT state, attempts, sent_at IS NOT NULL AS sent FROM support_access_notices WHERE id = $1`, [id])).rows[0];
const lastTried = (id: string, minutesAgo: number, attempts: number) =>
  fixture(`UPDATE support_access_notices SET attempts = $3, last_attempt_at = now() - $2 * interval '1 minute' WHERE id = $1`, [id, minutesAgo, attempts]);

beforeAll(async () => {
  env = await startPgEnv();
  await applyAllUpAndCreateAppRole(env);
  await admin(`CREATE ROLE ${PROBE} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'probe'`);
  await admin(`GRANT USAGE ON SCHEMA public TO ${PROBE}`);
  await admin(`GRANT SELECT ON tenants, memberships, roles TO ${PROBE}`);
  await admin(`GRANT SELECT (id, email, display_name, is_platform_admin, deleted_at) ON users TO ${PROBE}`);
  pool = guardPool(new Pool({ host: env.host, port: env.port, database: "test", user: PROBE, password: "probe", max: 4 }));
  repo = new PgSupportNoticeRepository(pool);
  for (const [id, email, name] of [
    [STAFF, "staff@rt.test", "Sam"],
    [STAFF_2, "staff2@rt.test", "Rana"],
    [OWNER, "owner@shop.test", "Olive"],
    [ADMIN, "admin@shop.test", null],
    [GONE, "gone@shop.test", null],
  ]) {
    await admin(`INSERT INTO users (id, email, display_name, is_platform_admin) VALUES ($1, $2, $3, $4)`, [id, email, name, id === STAFF || id === STAFF_2]);
  }
  await admin(`UPDATE users SET deleted_at = now() WHERE id = $1`, [GONE]);
  await admin(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv58-n', 'Nile Shop'), ($2, 'rtv58-o', 'Other')`, [SHOP, OTHER]);
  for (const [user, code] of [[OWNER, "owner"], [ADMIN, "tenant_admin"]]) {
    const role = randomUUID();
    await admin(`INSERT INTO roles (id, tenant_id, code, name) VALUES ($1, $2, $3, $3)`, [role, SHOP, code]);
    await admin(`INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES ($1, $2, $3, $4, 'all')`, [randomUUID(), SHOP, user, role]);
  }
}, 240_000);

afterAll(async () => {
  if (pool) await endPoolQuietly(pool);
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  await fixture(`DELETE FROM support_access_notices`);
  await fixture(`DELETE FROM support_access_grants`);
});

it("is usable only with the hand-run grants", async () => {
  expect(await repo.isUsable()).toBe(false);
  await admin(`GRANT SELECT, INSERT, UPDATE ON support_access_grants TO ${PROBE}`);
  expect(await repo.isUsable()).toBe(false);
  await admin(`GRANT SELECT, INSERT, UPDATE ON support_access_notices TO ${PROBE}`);
  expect(await repo.isUsable()).toBe(true);
  expect([...(await repo.listTenantIds())].sort()).toEqual([SHOP, OTHER].sort());
});

it("claims the oldest notice with what the email needs, counts the attempt, and marks it sent", async () => {
  const id = await notice("emergency", OWNER, await grant("emergency"));
  await notice("suspension", ADMIN);
  expect(await repo.claimNext(OTHER)).toBeNull();
  expect(await repo.claimNext(SHOP)).toEqual({
    kind: "due",
    notice: { id, subject: "emergency", to: "owner@shop.test", shopName: "Nile Shop", staffName: "Sam", repair: false, canAct: true, recovery: null },
  });
  expect(await row(id)).toEqual({ state: "pending", attempts: 1, sent: false });
  await repo.markSent(SHOP, id);
  await repo.markSent(SHOP, id);
  expect(await row(id)).toEqual({ state: "sent", attempts: 1, sent: true });
  expect(await repo.claimNext(SHOP)).toMatchObject({ notice: { subject: "suspension", to: "admin@shop.test", staffName: null } });
  expect(await repo.claimNext(SHOP)).toBeNull();
});

it.each([
  [1, 1, false],
  [3, 1, true],
  [3, 2, false],
  [5, 2, true],
  [59, 40, false],
  [61, 40, true],
])("a notice tried %i minutes ago, %i times in all, is due: %s", async (minutes, attempts, isDue) => {
  const id = await notice("suspension");
  await lastTried(id, minutes, attempts);
  expect((await repo.claimNext(SHOP)) !== null).toBe(isDue);
});

it("tells when the newest failing notice was created and when one was last sent, for a day", async () => {
  expect(await repo.recentTimes(SHOP)).toEqual({ failingSince: null, lastSent: null });
  const failing = await notice("suspension");
  expect(await repo.recentTimes(SHOP)).toEqual({ failingSince: null, lastSent: null }); // not tried yet
  await repo.claimNext(SHOP);
  const failed = await repo.recentTimes(SHOP);
  expect(failed).toEqual({ failingSince: expect.any(Date), lastSent: null });
  await repo.claimNext(SHOP); // not due: a quiet tick changes nothing
  expect(await repo.recentTimes(SHOP)).toEqual(failed);
  expect(await repo.recentTimes(OTHER)).toEqual({ failingSince: null, lastSent: null });

  const next = await notice("suspension", ADMIN);
  await repo.claimNext(SHOP);
  await repo.markSent(SHOP, next);
  const after = await repo.recentTimes(SHOP);
  expect(after.failingSince).toEqual(failed.failingSince);
  expect(after.lastSent!.getTime()).toBeGreaterThan(after.failingSince!.getTime());

  await fixture(`UPDATE support_access_notices SET created_at = now() - interval '25 hours' WHERE id = $1`, [failing]);
  await fixture(`UPDATE support_access_notices SET sent_at = now() - interval '25 hours' WHERE id = $1`, [next]);
  expect(await repo.recentTimes(SHOP)).toEqual({ failingSince: null, lastSent: null });
});

it("a failed request notice still counts after the request is withdrawn", async () => {
  const waiting = await grant("view");
  const id = await notice("request", OWNER, waiting);
  await repo.claimNext(SHOP);
  await asPlatform(`UPDATE support_access_grants SET ended_at = now(), end_reason = 'withdrawn' WHERE id = $1`, [waiting]);
  await lastTried(id, 60, 1);
  expect(await repo.claimNext(SHOP)).toEqual({ kind: "skipped" });
  expect((await repo.recentTimes(SHOP)).failingSince).toBeInstanceOf(Date);
});

it("a failing notice does not hold up a newer one", async () => {
  const old = await notice("suspension");
  await repo.claimNext(SHOP);
  const next = await notice("suspension", ADMIN);
  expect(await repo.claimNext(SHOP)).toMatchObject({ notice: { id: next } });
  expect(await row(old)).toMatchObject({ state: "pending", attempts: 1 });
});

describe("an owner recovery", () => {
  let recovery: string;
  const told = async (stage: string, to = OWNER): Promise<string> => {
    const id = randomUUID();
    await fixture(
      `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, recovery_id, recipient_user_id, recipient_kind)
       VALUES ($1, $2, $3, $4, $4, $5, 'member')`,
      [id, SHOP, stage, recovery, to],
    );
    return id;
  };
  beforeEach(async () => {
    await fixture(`DELETE FROM support_owner_recoveries`);
    recovery = randomUUID();
    await asPlatform(
      `INSERT INTO support_owner_recoveries (id, tenant_id, lost_owner_user_id, new_owner_email, reason, proof_number_on_file,
         proof_called_back, proof_documents, told_owner_ids, wait_hours, started_by_user_id)
       VALUES ($1, $2, $3, 'new@shop.test', 'Phone and mailbox lost', true, true, '{tax_card}', ARRAY[$3::uuid], 72, $4)`,
      [recovery, SHOP, OWNER, STAFF],
    );
  });

  it("waits while this role may not read the recovery, and holds up nothing else", async () => {
    const id = await told("recovery_started");
    await admin(`REVOKE SELECT ON support_owner_recoveries FROM ${PROBE}`);
    await notice("suspension", ADMIN);
    expect(await repo.claimNext(SHOP)).toMatchObject({ notice: { subject: "suspension" } });
    expect(await repo.claimNext(SHOP)).toBeNull();
    await admin(`GRANT SELECT ON support_owner_recoveries TO ${PROBE}`);
    expect(await repo.claimNext(SHOP)).toMatchObject({
      notice: { id, subject: "recovery_started", to: "owner@shop.test", staffName: "Sam", recovery: { waitHours: 72, toldAsOwner: true } },
    });
    expect((await admin(`SELECT first_attempt_at IS NOT NULL AS tried FROM support_access_notices WHERE id = $1`, [id])).rows).toEqual([{ tried: true }]);
  });

  it("an admin is not told that signing in stops it", async () => {
    await admin(`GRANT SELECT ON support_owner_recoveries TO ${PROBE}`);
    await told("recovery_started", ADMIN);
    expect(await repo.claimNext(SHOP)).toMatchObject({ notice: { recovery: { toldAsOwner: false } } });
  });

  it.each([
    ["recovery_started", "completed_at = now()", "skipped", null],
    ["recovery_completed", "completed_at = now()", "due", "Rana"],
    ["recovery_completed", "completed_at = now(), accepted_at = now(), new_owner_email = NULL", "skipped", null],
    ["recovery_accepted", "completed_at = now(), accepted_at = now(), new_owner_email = NULL", "due", null],
    ["recovery_started", "ended_at = now(), end_reason = 'lapsed', new_owner_email = NULL", "skipped", null],
  ])("%s, once %s: %s", async (stage, state, outcome, staffName) => {
    await admin(`GRANT SELECT ON support_owner_recoveries TO ${PROBE}`);
    await told(stage);
    if (state.startsWith("completed")) {
      const invited = randomUUID();
      await fixture(
        `INSERT INTO invitations (id, tenant_id, email, role_id, store_access_kind, invited_by_user_id, token_hash, expires_at)
         SELECT $1, $2, 'new@shop.test', id, 'all', $3, sha256(random()::text::bytea), now() + interval '7 days'
           FROM roles WHERE tenant_id = $2 AND code = 'owner'`,
        [invited, SHOP, STAFF],
      );
      await fixture(`UPDATE support_owner_recoveries SET completed_by_user_id = $2, invitation_id = $3, ${state} WHERE id = $1`, [recovery, STAFF_2, invited]);
    } else {
      await fixture(`UPDATE support_owner_recoveries SET ${state} WHERE id = $1`, [recovery]);
    }
    expect(await repo.claimNext(SHOP)).toMatchObject(outcome === "due" ? { kind: outcome, notice: { staffName } } : { kind: outcome });
  });
});

it("two workers never claim the same notice", async () => {
  const ids = await Promise.all([notice("suspension"), notice("suspension", ADMIN), notice("suspension", STAFF)]);
  const claims = await Promise.all([1, 2, 3].map(() => new PgSupportNoticeRepository(pool).claimNext(SHOP)));
  const claimed = claims.flatMap((c) => (c?.kind === "due" ? [c.notice.id] : []));
  expect(new Set(claimed).size).toBe(claimed.length);
  for (let c = await repo.claimNext(SHOP); c?.kind === "due"; c = await repo.claimNext(SHOP)) claimed.push(c.notice.id);
  expect(claimed.sort()).toEqual([...ids].sort());
});

it("skips a request that was answered, lapsed, or is no longer the recipient's to answer", async () => {
  const waiting = await grant("view");
  const toOwner = await notice("request", OWNER, waiting);
  const toAdmin = await notice("request", ADMIN, waiting);
  expect(await repo.claimNext(SHOP)).toMatchObject({ kind: "due", notice: { id: toOwner, subject: "request", repair: false } });
  expect(await repo.claimNext(SHOP)).toEqual({ kind: "skipped" });
  expect(await row(toAdmin)).toEqual({ state: "skipped", attempts: 0, sent: false });
  await asPlatform(`UPDATE support_access_grants SET ended_at = now(), end_reason = 'withdrawn' WHERE id = $1`, [waiting]);
  await lastTried(toOwner, 60, 1);
  expect(await repo.claimNext(SHOP)).toEqual({ kind: "skipped" });
  expect(await row(toOwner)).toMatchObject({ state: "skipped" });
});

it("tells about an emergency that already ended, and skips only a deleted account", async () => {
  const id = await grant("emergency");
  await asPlatform(`UPDATE support_access_grants SET ended_at = now(), end_reason = 'ended_by_staff' WHERE id = $1`, [id]);
  await notice("emergency", ADMIN, id, "fallback");
  const gone = await notice("emergency", GONE, id);
  expect(await repo.claimNext(SHOP)).toMatchObject({ kind: "due", notice: { to: "admin@shop.test", canAct: false } });
  expect(await repo.claimNext(SHOP)).toEqual({ kind: "skipped" });
  expect(await row(gone)).toMatchObject({ state: "skipped" });
});

it("reaches a suspended tenant, and never shows an email address as the staff name", async () => {
  const entry = await grant("emergency");
  await admin(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [SHOP]);
  await admin(`UPDATE users SET display_name = 'sam@rt.test' WHERE id = $1`, [STAFF]);
  try {
    await notice("emergency", OWNER, entry);
    expect(await repo.claimNext(SHOP)).toMatchObject({ kind: "due", notice: { staffName: null } });
    await admin(`UPDATE users SET display_name = $2 WHERE id = $1`, [STAFF, "\u200B\u3164"]);
    await notice("emergency", ADMIN, entry);
    expect(await repo.claimNext(SHOP)).toMatchObject({ kind: "due", notice: { staffName: null } });
  } finally {
    await admin(`UPDATE tenants SET status = 'active' WHERE id = $1`, [SHOP]);
    await admin(`UPDATE users SET display_name = 'Sam' WHERE id = $1`, [STAFF]);
  }
});

it("still sends the other notices on a database without 0175", async () => {
  await admin(`ALTER TABLE support_access_notices RENAME COLUMN recovery_id TO not_there`);
  await admin(`ALTER TABLE support_owner_recoveries RENAME TO recoveries_not_there`);
  try {
    const id = randomUUID();
    await fixture(
      `INSERT INTO support_access_notices (id, tenant_id, subject_type, subject_id, recipient_user_id, recipient_kind)
       VALUES ($1, $2, 'suspension', $1, $3, 'member')`,
      [id, SHOP, OWNER],
    );
    // The guard of 0175 would read the missing column.
    await admin(`ALTER TABLE support_access_notices DISABLE TRIGGER USER`);
    expect(await repo.claimNext(SHOP)).toMatchObject({ notice: { id } });
  } finally {
    await admin(`ALTER TABLE support_access_notices ENABLE TRIGGER USER`);
    await admin(`ALTER TABLE recoveries_not_there RENAME TO support_owner_recoveries`);
    await admin(`ALTER TABLE support_access_notices RENAME COLUMN not_there TO recovery_id`);
  }
});

it("leaves a subject it has no words for to a newer worker", async () => {
  await admin(`ALTER TABLE support_access_notices DROP CONSTRAINT support_access_notices_subject_type_check, DROP CONSTRAINT support_access_notices_subject_check`);
  const id = await notice("suspension");
  await fixture(`UPDATE support_access_notices SET subject_type = 'later' WHERE id = $1`, [id]);
  expect(await repo.claimNext(SHOP)).toBeNull();
  expect(await row(id)).toMatchObject({ state: "pending", attempts: 0 });
});
