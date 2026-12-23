/**
 * RTV-48: every tenant write leaves its audit row (FR-AUDIT-1).
 *
 * Real HTTP, real Postgres. The API runs on the restricted `app_test` role, so row-level security
 * applies to the audit writes; rows are read back on the superuser pool.
 */
import "reflect-metadata";

import { hashPassword } from "@data-pulse-2/auth";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";

import { AuditModule } from "../../src/audit/audit.module";
import { AuthModule } from "../../src/auth/auth.module";
import { GlobalExceptionFilter } from "../../src/common/exception.filter";
import type { RedisLike } from "../../src/common/rate-limit/rate-limit";
import { RequestIdInterceptor } from "../../src/common/request-id.interceptor";
import { ZodValidationPipe } from "../../src/common/zod-validation.pipe";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../src/database";
import { EMAIL_JOB_ENQUEUER, NoOpEmailJobEnqueuer } from "../../src/email/email-job.enqueuer";
import { REDIS_CLIENT } from "../../src/redis";
import { TenantsModule } from "../../src/tenants/tenants.module";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { SAME_ORIGIN } from "../_helpers/same-origin";

class AlwaysAllowRedis implements RedisLike {
  async incrWindow(): Promise<{ count: number; ttlMs: number }> { return { count: 1, ttlMs: -1 }; }
  async pttl(): Promise<number> { return -1; }
  async decr(): Promise<number> { return 0; }
  async del(): Promise<number> { return 0; }
}

const ADMIN = "00480000-0000-4000-8000-0000000002a1";
const OWNER = "00480000-0000-4000-8000-0000000002a3";
const ACME = "00480000-0000-4000-8000-0000000000a1";
const ROLE_OWNER = "00480000-0000-4000-8000-0000000001a1";
const PASSWORD = "Rtv48-Password-ok!";
const EMAIL: Record<string, string> = { [ADMIN]: "admin.rtv48@example.com", [OWNER]: "owner.rtv48@example.com" };
const BASE = "/api/v1/tenants";

interface AuditRow {
  action: string;
  tenant_id: string | null;
  store_id: string | null;
  actor_user_id: string | null;
  target_type: string | null;
  target_id: string | null;
  request_id: string | null;
  metadata: Record<string, unknown>;
}

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let skipped = false;
let adminCookie = "";
let ownerCookie = "";
let slugs = 0;

function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}
function http(): ReturnType<typeof request> {
  if (!app) throw new Error("app not initialized");
  return request(app.getHttpServer());
}

async function signIn(userId: string): Promise<string> {
  const res = await http().post("/api/v1/auth/signin").send({ email: EMAIL[userId], password: PASSWORD }).expect(200);
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const cookie = cookies.find((c) => c.startsWith("dp2_session="));
  if (!cookie) throw new Error("no session cookie");
  return cookie.split(";")[0]!;
}

async function seed(): Promise<void> {
  const hash = await hashPassword(PASSWORD);
  const { admin } = pg();
  for (const id of [ADMIN, OWNER]) {
    await admin.query(`INSERT INTO users (id, email, password_hash, is_platform_admin) VALUES ($1, $2, $3, $4)`, [
      id, EMAIL[id], hash, id === ADMIN,
    ]);
  }
  await admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv48-acme', 'Acme')`, [ACME]);
  await admin.query(`INSERT INTO roles (id, tenant_id, code, name) VALUES ($1, $2, 'owner', 'Owner')`, [ROLE_OWNER, ACME]);
  await admin.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES (gen_random_uuid(), $1, $2, $3, 'all')`,
    [ACME, OWNER, ROLE_OWNER],
  );
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      skipped = true;
      return;
    }
    throw err;
  }
  await seed();
  const moduleRef = await Test.createTestingModule({ imports: [AuthModule, AuditModule, TenantsModule] })
    .overrideProvider(PG_POOL).useValue(env.app)
    .overrideProvider(AUTH_LOOKUP_POOL).useValue(env.admin)
    .overrideProvider(REDIS_CLIENT).useValue(new AlwaysAllowRedis())
    .overrideProvider(EMAIL_JOB_ENQUEUER).useValue(new NoOpEmailJobEnqueuer())
    .compile();
  app = moduleRef.createNestApplication({ bufferLogs: true });
  app.use(cookieParser());
  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ZodValidationPipe());
  await app.init();
  adminCookie = await signIn(ADMIN);
  ownerCookie = await signIn(OWNER);
}, 180_000);

afterAll(async () => {
  if (app) await app.close().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

/** A test that needs the database; a no-op only when Docker is absent and skipping is allowed. */
function dbIt(name: string, run: () => Promise<void>): void {
  it(name, async () => {
    if (!skipped) await run();
  });
}

const send = (method: "post" | "patch" | "delete", path: string, cookie = adminCookie) =>
  http()[method](path).set("Cookie", cookie).set(SAME_ORIGIN);

async function changeRows(targetId: string): Promise<AuditRow[]> {
  const { rows } = await pg().admin.query<AuditRow>(
    `SELECT action, tenant_id, store_id, actor_user_id, target_type, target_id, request_id, metadata
       FROM audit_events WHERE target_id = $1 AND action LIKE 'tenant.%' ORDER BY occurred_at, id`,
    [targetId],
  );
  return rows;
}

async function countAll(): Promise<number> {
  const { rows } = await pg().admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_events WHERE action IN ('tenant.created', 'tenant.updated', 'tenant.deleted')`,
  );
  return rows[0]!.n;
}

async function createTenant(): Promise<{ id: string; slug: string; requestId: string }> {
  const slug = `rtv48-t${++slugs}`;
  const res = await send("post", BASE).send({ slug, name: "Sensitive Name" }).expect(201);
  return { id: res.body.id as string, slug, requestId: res.headers["x-request-id"] as string };
}

async function tenantRow(id: string): Promise<{ name: string; status: string; deleted_at: Date | null }> {
  const { rows } = await pg().admin.query(`SELECT name, status, deleted_at FROM tenants WHERE id = $1`, [id]);
  return rows[0];
}

/** Run `work` while every audit insert of a tenant write fails. */
async function withFailingAudit(work: () => Promise<void>): Promise<void> {
  const { admin } = pg();
  await admin.query(`
    CREATE FUNCTION rtv48_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rtv48'; END $$;
    CREATE TRIGGER rtv48_fail BEFORE INSERT ON audit_events FOR EACH ROW
      WHEN (NEW.action IN ('tenant.created', 'tenant.updated', 'tenant.deleted')) EXECUTE FUNCTION rtv48_fail();`);
  try {
    await work();
  } finally {
    await admin.query(`DROP TRIGGER rtv48_fail ON audit_events; DROP FUNCTION rtv48_fail();`);
  }
}

describe("create", () => {
  dbIt("writes one tenant.created row naming the actor, tenant and request", async () => {
    const t = await createTenant();
    expect(t.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await changeRows(t.id)).toEqual([
      {
        action: "tenant.created", tenant_id: t.id, store_id: null, actor_user_id: ADMIN,
        target_type: "tenant", target_id: t.id, request_id: t.requestId, metadata: { slug: t.slug },
      },
    ]);
  });

  dbIt("a refused or duplicate create writes no row", async () => {
    const t = await createTenant();
    const before = await countAll();
    await send("post", BASE).send({ slug: t.slug, name: "Again" }).expect(409);
    await send("post", BASE, ownerCookie).send({ slug: "rtv48-refused", name: "No" }).expect(403);
    expect(await countAll()).toBe(before);
  });

  dbIt("is rolled back when its audit row can't be written", async () => {
    await withFailingAudit(async () => {
      await send("post", BASE).send({ slug: "rtv48-rollback", name: "No" }).expect(500);
    });
    const { rows } = await pg().admin.query(`SELECT 1 FROM tenants WHERE slug = 'rtv48-rollback'`);
    expect(rows).toEqual([]);
  });
});

describe("update", () => {
  dbIt("a status change records the old and new status", async () => {
    const t = await createTenant();
    const res = await send("patch", `${BASE}/${t.id}`).send({ status: "suspended" }).expect(200);
    expect((await changeRows(t.id)).slice(1)).toEqual([
      {
        action: "tenant.updated", tenant_id: t.id, store_id: null, actor_user_id: ADMIN,
        target_type: "tenant", target_id: t.id, request_id: res.headers["x-request-id"],
        metadata: { changed_fields: ["status"], status_before: "active", status_after: "suspended" },
      },
    ]);
  });

  dbIt("a rename by the tenant's own owner is recorded without the name", async () => {
    await send("patch", `${BASE}/${ACME}`, ownerCookie).send({ name: "Sensitive Name" }).expect(200);
    const rows = await changeRows(ACME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "tenant.updated", tenant_id: ACME, actor_user_id: OWNER });
    expect(rows[0]!.metadata).toEqual({ changed_fields: ["name"] });
  });

  dbIt("an update that changes nothing, or is refused, writes no row", async () => {
    const t = await createTenant();
    const before = await countAll();
    await send("patch", `${BASE}/${t.id}`).send({ name: "Sensitive Name", status: "active" }).expect(200);
    await send("patch", `${BASE}/${ACME}`, ownerCookie).send({ status: "suspended" }).expect(403);
    await send("patch", `${BASE}/${t.id}`, ownerCookie).send({ name: "Not mine" }).expect(404);
    expect(await countAll()).toBe(before);
  });

  dbIt("is rolled back when its audit row can't be written", async () => {
    const t = await createTenant();
    await withFailingAudit(async () => {
      await send("patch", `${BASE}/${t.id}`).send({ status: "suspended" }).expect(500);
    });
    expect((await tenantRow(t.id)).status).toBe("active");
  });

  dbIt("reports the status it really replaced when another change commits first", async () => {
    const t = await createTenant();
    const other = await pg().admin.connect();
    try {
      await other.query("BEGIN");
      await other.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [t.id]);
      const pending = send("patch", `${BASE}/${t.id}`).send({ status: "active" }).then((r) => r);
      await waitForLockWait();
      await other.query("COMMIT");
      expect((await pending).status).toBe(200);
    } finally {
      other.release();
    }
    expect((await changeRows(t.id)).at(-1)?.metadata).toEqual({
      changed_fields: ["status"], status_before: "suspended", status_after: "active",
    });
  });
});

/** Resolves once a query of this database waits for a row lock. */
async function waitForLockWait(): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const { rowCount } = await pg().admin.query(
      `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("no query waited for the lock");
}

describe("delete", () => {
  dbIt("writes one platform-scoped row, which the platform audit list returns", async () => {
    const t = await createTenant();
    const res = await send("delete", `${BASE}/${t.id}`).expect(204);
    expect((await changeRows(t.id)).slice(1)).toEqual([
      {
        action: "tenant.deleted", tenant_id: null, store_id: null, actor_user_id: ADMIN,
        target_type: "tenant", target_id: t.id, request_id: res.headers["x-request-id"], metadata: { slug: t.slug },
      },
    ]);
    const list = await http().get("/api/v1/platform/audit/events").query({ action: "tenant.deleted" })
      .set("Cookie", adminCookie).expect(200);
    expect(JSON.stringify(list.body)).toContain(t.id);
  });

  dbIt("a repeat, unknown or refused delete writes no row", async () => {
    const t = await createTenant();
    await send("delete", `${BASE}/${t.id}`).expect(204);
    const before = await countAll();
    await send("delete", `${BASE}/${t.id}`).expect(204);
    await send("delete", `${BASE}/00480000-0000-4000-8000-0000000000ff`).expect(204);
    await send("delete", `${BASE}/${ACME}`, ownerCookie).expect(403);
    expect(await countAll()).toBe(before);
  });

  dbIt("is rolled back when its audit row can't be written", async () => {
    const t = await createTenant();
    await withFailingAudit(async () => {
      await send("delete", `${BASE}/${t.id}`).expect(500);
    });
    expect((await tenantRow(t.id)).deleted_at).toBeNull();
  });
});
