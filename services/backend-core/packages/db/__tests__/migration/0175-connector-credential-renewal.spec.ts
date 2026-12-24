/**
 * RTV-119: the storage of a Connector's own credential renewal.
 *   0175_auth_tokens_connector_renewal_marker            the 'connector.renew' pending marker (shape CHECK)
 *   0176/0177_auth_tokens_connector_credential_*_idx     CONCURRENTLY: one CURRENT / one PENDING per registration
 *   0178_auth_tokens_connector_credential_old_idx_drop   the 0021, 0140 and 0141 indexes, replaced
 * Real PostgreSQL (Testcontainers); 0175 and 0178 run as a NOSUPERUSER, NOBYPASSRLS owner (like production) with
 * `app.current_tenant` pre-set to ''.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expectSingleConcurrentStatement, indexState, migrationPath } from "../_helpers/concurrent-index-migration";
import { applyMigrationsBefore, asMigrationOwner, startPgEnvOrSkip, type MigrationOwner } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const MARKER = "0175_auth_tokens_connector_renewal_marker";
const CURRENT = "0176_auth_tokens_connector_credential_current_idx";
const PENDING = "0177_auth_tokens_connector_credential_pending_idx";
const DROP_OLD = "0178_auth_tokens_connector_credential_old_idx_drop";

const IDX_CURRENT = "uq_auth_tokens_connector_credential_current";
const IDX_PENDING = "uq_auth_tokens_connector_credential_pending";
const OLD_INDEXES = [
  "uq_auth_tokens_active_connector_credential",
  "uq_auth_tokens_current_connector_credential",
  "uq_auth_tokens_pending_connector_credential",
];
const SHAPE = { code: "23514", constraint: "auth_tokens_pending_credential_shape" };

const TENANT = "17600000-0000-7000-8000-00000000a001";
const USER = "17600000-0000-7000-8000-00000000c001";
const REG = "17600000-0000-7000-8000-00000000a011";

const OWNER: MigrationOwner = {
  role: "mig_owner_0175",
  tables: ["auth_tokens", "erp_provisioning_request", "connector_registration", "tenants"],
  functions: [],
};

let env: PgTestEnv | null = null;
const db = (): PgTestEnv => env!;
const skipped = (): boolean => env === null;

interface Raised {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
}

async function raised(fn: () => Promise<unknown>): Promise<Raised | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const { code, constraint } = err as { code?: string; constraint?: string };
    return { code, constraint };
  }
}

async function addToken(over: { kind?: string | null; request?: string | null; scope?: string; registration?: string | null } = {}): Promise<string> {
  const r = await db().admin.query<{ id: string }>(
    `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, expires_at, connector_registration_id,
                              pending_rotation_request_id, pending_rotation_kind)
     VALUES (gen_random_uuid(), sha256(gen_random_uuid()::text::bytea), $1, $2, $3, now() + interval '90 days', $4, $5, $6)
     RETURNING id`,
    [TENANT, USER, over.scope ?? "connector", over.registration === undefined ? REG : over.registration, over.request ?? null, over.kind ?? null],
  );
  return r.rows[0]!.id;
}

const revoke = (id: string): Promise<unknown> => db().admin.query(`UPDATE auth_tokens SET revoked_at = now() WHERE id = $1`, [id]);
const wipe = (): Promise<unknown> => db().admin.query(`DELETE FROM auth_tokens WHERE user_id = $1`, [USER]);
const run = (id: string, direction: "up" | "down"): Promise<unknown> =>
  db().admin.query(readFileSync(migrationPath(id, direction), "utf8"));

/** Run a migration as the NOSUPERUSER owner, with the session GUC pre-set to ''. */
async function runAsOwner(id: string, direction: "up" | "down"): Promise<Raised | null> {
  return asMigrationOwner(db(), OWNER, async () => {
    const c = await db().admin.connect();
    try {
      await c.query("SELECT set_config('app.current_tenant', '', false)");
      await c.query(`SET ROLE ${OWNER.role}`);
      return await raised(() => c.query(readFileSync(migrationPath(id, direction), "utf8")));
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
      await c.query("RESET ROLE");
      await c.query("RESET app.current_tenant");
      c.release();
    }
  });
}

async function oldIndexes(): Promise<number> {
  const states = [];
  for (const name of OLD_INDEXES) states.push(await indexState(db().admin, name));
  return states.filter((s) => s?.valid === true).length;
}

beforeAll(async () => {
  const start = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  env = start.env;
  if (env === null) return;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${MARKER}.sql`);
  await env.admin.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'renew', 'Renew', 'EGP')`, [TENANT]);
  await env.admin.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'renew@fixture.invalid', NULL)`, [USER]);
  await env.admin.query(
    `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
     VALUES ($1, $2, 'r', 'site-r', 'pilot', $3)`,
    [REG, TENANT, USER],
  );
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

it("0176 and 0177: each up and down is one CONCURRENTLY statement outside a transaction", () => {
  for (const id of [CURRENT, PENDING]) {
    for (const direction of ["up", "down"] as const) expectSingleConcurrentStatement(migrationPath(id, direction));
  }
});

it("before: the 0139 CHECK refuses a 'connector.renew' credential", async () => {
  if (skipped()) return;
  expect((await raised(() => addToken({ kind: "connector.renew" })))?.code).toBe("23514");
});

it("up: applies over a live credential as the NOSUPERUSER owner, twice, and leaves one valid pair of indexes", async () => {
  if (skipped()) return;
  await addToken();
  expect(await runAsOwner(MARKER, "up")).toBeNull();
  expect(await runAsOwner(MARKER, "up")).toBeNull();
  await run(CURRENT, "up");
  await run(PENDING, "up");
  expect(await runAsOwner(DROP_OLD, "up")).toBeNull();
  expect((await indexState(db().admin, IDX_CURRENT))?.valid).toBe(true);
  expect((await indexState(db().admin, IDX_PENDING))?.valid).toBe(true);
  expect(await oldIndexes()).toBe(0);
  const checks = await db().admin.query<{ conname: string; convalidated: boolean }>(
    `SELECT conname, convalidated FROM pg_constraint WHERE conname LIKE 'auth\\_tokens\\_pending\\_%shape'`,
  );
  expect(checks.rows).toEqual([{ conname: SHAPE.constraint, convalidated: true }]);
  await wipe();
});

it("NAMED: a pending credential is a linked connector credential, and its kind decides whether a request id is set (23514)", async () => {
  if (skipped()) return;
  const id = "17600000-0000-7000-8000-00000000dead";
  expect(await raised(() => addToken({ kind: "connector.renew", request: id }))).toEqual(SHAPE);
  expect(await raised(() => addToken({ kind: "credential.rotate" }))).toEqual(SHAPE);
  expect(await raised(() => addToken({ request: id }))).toEqual(SHAPE);
  expect(await raised(() => addToken({ kind: "something.else" }))).toEqual(SHAPE);
  expect(await raised(() => addToken({ kind: "connector.renew", registration: null }))).toEqual(SHAPE);
  expect(await raised(() => addToken({ kind: "connector.renew", scope: "pos" }))).toEqual(SHAPE);
});

it("NAMED: one current and one pending coexist; a second of either is refused; the old one is revoked before the marker clears", async () => {
  if (skipped()) return;
  const current = await addToken();
  const pending = await addToken({ kind: "connector.renew" });
  expect(await raised(() => addToken())).toEqual({ code: "23505", constraint: IDX_CURRENT });
  expect(await raised(() => addToken({ kind: "connector.renew" }))).toEqual({ code: "23505", constraint: IDX_PENDING });
  const promote = (): Promise<unknown> => db().admin.query(`UPDATE auth_tokens SET pending_rotation_kind = NULL WHERE id = $1`, [pending]);
  expect(await raised(promote)).toEqual({ code: "23505", constraint: IDX_CURRENT });
  await revoke(current);
  expect(await raised(promote)).toBeNull();
  await wipe();
});

it("down: refused while a replacement waits; then every old index and the 0139 CHECK are back, and up applies again", async () => {
  if (skipped()) return;
  await addToken();
  const pending = await addToken({ kind: "connector.renew" });
  expect((await runAsOwner(DROP_OLD, "down"))?.code).toBe("23505");
  expect(await oldIndexes()).toBe(0);
  expect((await runAsOwner(MARKER, "down"))?.code).toBe("P0001");
  await revoke(pending);

  expect(await runAsOwner(DROP_OLD, "down")).toBeNull();
  await run(PENDING, "down");
  await run(CURRENT, "down");
  expect(await runAsOwner(MARKER, "down")).toBeNull();
  expect(await oldIndexes()).toBe(3);
  expect(await indexState(db().admin, IDX_CURRENT)).toBeNull();
  expect(await indexState(db().admin, IDX_PENDING)).toBeNull();
  expect((await raised(() => addToken({ kind: "connector.renew" })))?.constraint).toBe("auth_tokens_pending_rotation_shape");

  for (const id of [MARKER, CURRENT, PENDING, DROP_OLD]) await run(id, "up");
  expect(await oldIndexes()).toBe(0);
});
