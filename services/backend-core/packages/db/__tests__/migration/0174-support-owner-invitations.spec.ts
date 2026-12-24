/**
 * RTV-58: `0174_support_owner_invitations` on a real PostgreSQL 16 (Testcontainers), as the NOBYPASSRLS app role unless
 * said otherwise: only a platform context marks an invitation, for its own tenant, with the server's time; a row is never
 * changed or deleted; a tenant sees none; down revokes the pending ones, and up, down and up again run as a NOSUPERUSER owner.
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
const ID = "0174_support_owner_invitations";
const UP = resolve(DRIZZLE_DIR, `${ID}.sql`);
const DOWN = resolve(DRIZZLE_DIR, `${ID}.down.sql`);
const DENIED = "42501";
const NIL = "00000000-0000-0000-0000-000000000000";
const SHOP = "0a000000-0000-7000-8000-000000580101";
const OTHER_SHOP = "0a000000-0000-7000-8000-000000580102";
const STAFF = "0a000000-0000-7000-8000-000000580111";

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

async function invitation(tenant = SHOP, status = "pending"): Promise<string> {
  const id = randomUUID();
  await pg().admin.query(
    `INSERT INTO invitations (id, tenant_id, email, role_id, store_access_kind, invited_by_user_id, token_hash, status, expires_at)
     SELECT $1, $2, $3, r.id, 'all', $4, $5, $6, now() + interval '7 days' FROM roles r WHERE r.tenant_id = $2`,
    [id, tenant, `${id}@example.com`, STAFF, randomBytes(32), status],
  );
  return id;
}
const mark = (id: string, who: "platform" | string = "platform", tenant = SHOP, kind = "first_owner"): Promise<unknown> =>
  as(who, (c) =>
    c.query(
      `INSERT INTO support_owner_invitations (invitation_id, tenant_id, kind, created_by_user_id, created_at)
       VALUES ($1, $2, $3, $4, now() + interval '9 days')`,
      [id, tenant, kind, STAFF],
    ),
  );

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0174-support-owner-invitations.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
  expect(await runSqlFile(env, UP)).toBeNull();
  await ensureAppRole(env);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv58-o1', 'One'), ($2, 'rtv58-o2', 'Two')`, [SHOP, OTHER_SHOP]);
  await env.admin.query(`INSERT INTO users (id, email, is_platform_admin) VALUES ($1, 'staff.o@example.com', true)`, [STAFF]);
  await env.admin.query(
    `INSERT INTO roles (id, tenant_id, code, name) SELECT gen_random_uuid(), t, 'owner', 'Owner' FROM unnest($1::uuid[]) t`,
    [[SHOP, OTHER_SHOP]],
  );
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0174: first-owner invitation marks", () => {
  it("a platform context marks an invitation, with the server's time", async () => {
    if (skip()) return;
    const id = await invitation();
    await mark(id);
    const { rows } = await pg().admin.query<{ fresh: boolean }>(
      `SELECT created_at BETWEEN now() - interval '1 minute' AND now() AS fresh FROM support_owner_invitations WHERE invitation_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ fresh: true }]);
    expect(await errorCode(() => mark(id))).toBe("23505");
  });

  it("refuses a tenant context, another tenant's invitation, an unknown one and another kind", async () => {
    if (skip()) return;
    const id = await invitation();
    expect(await errorCode(() => mark(id, SHOP))).toBe(DENIED);
    expect(await errorCode(() => mark(id, "platform", OTHER_SHOP))).toBe("23503");
    expect(await errorCode(() => mark(randomUUID()))).toBe("23503");
    expect(await errorCode(() => mark(id, "platform", SHOP, "lost_owner"))).toBe("23514");
  });

  it("never changes or deletes a row, even for the superuser; a tenant sees none", async () => {
    if (skip()) return;
    const id = await invitation();
    await mark(id);
    for (const sql of [
      `UPDATE support_owner_invitations SET kind = 'first_owner' WHERE invitation_id = '${id}'`,
      `DELETE FROM support_owner_invitations WHERE invitation_id = '${id}'`,
      `TRUNCATE support_owner_invitations`,
    ]) {
      expect(await errorCode(() => pg().admin.query(sql))).toBe(DENIED);
    }
    const seen = (who: string): Promise<number> =>
      as(who, async (c) => (await c.query(`SELECT 1 FROM support_owner_invitations WHERE invitation_id = $1`, [id])).rowCount ?? 0);
    expect(await seen("platform")).toBe(1);
    expect(await seen(SHOP)).toBe(0);
  });

  it("down revokes the pending marked ones only; down twice and up again run as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    const [pending, accepted, ordinary] = [await invitation(), await invitation(SHOP, "accepted"), await invitation()];
    await mark(pending);
    await mark(accepted);
    const owner = {
      role: "rtv58_owner_invitations_owner",
      tables: ["users", "tenants", "invitations", "support_owner_invitations"],
      functions: ["support_owner_invitations_guard()"],
    };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), DOWN, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), UP, owner.role)).toBeNull();
      await pg().admin.query(`REASSIGN OWNED BY ${owner.role} TO CURRENT_USER`);
    });
    const { rows } = await pg().admin.query<{ id: string; status: string }>(
      `SELECT id, status FROM invitations WHERE id = ANY($1)`,
      [[pending, accepted, ordinary]],
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      [pending]: "revoked",
      [accepted]: "accepted",
      [ordinary]: "pending",
    });
  }, 60_000);
});
