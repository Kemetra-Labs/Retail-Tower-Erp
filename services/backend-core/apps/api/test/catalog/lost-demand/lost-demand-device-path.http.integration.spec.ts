/**
 * RT-1844 (RT-1843) — `posCaptureLostDemand`'s two credentials over HTTP, against real Postgres (Testcontainers,
 * every migration, the NOBYPASSRLS `app_test` pool as PG_POOL and the admin pool as AUTH_LOOKUP_POOL, as in
 * production).
 *
 * Wiring mirrors production, as the RT-224 captureSale device-path suite does: the real LostDemandModule
 * (LostDemandCaptureAuthGuard → the real PosOperatorAuthGuard / PosDeviceAuthGuard + the real
 * PgOperatorAttributionVerifier), the real PosOperatorsModule for the manager envelope sign-in, and the GLOBAL
 * FailClosedAuthGuard, so the route's @DeviceBearer marker is exercised as the app runs it. Substituted: the
 * Clerk JWT check and the audit fan-out.
 *
 * What this proves:
 *   - a PIN cashier's event (device token + `operator_user_id`) is recorded with the cashier as operator and the
 *     device as terminal when a cashier admission of this device covers `captured_at`, also after that admission
 *     ended (the till drains after sign-out);
 *   - no covering admission, another device's admission, an event before the admission, a future-dated event and a
 *     cashier who is deleted or whose membership is revoked are the generic 403 `refused`, and nothing is written;
 *     RT-1619's revoked-admission exception for sales does not apply (no `late_sale_verified` row);
 *   - a revoked device is the generic 401;
 *   - a bad device token with a claim is the generic 401;
 *   - the manager envelope without a claim is unchanged (the manager is the operator); an envelope with a claim is
 *     the generic 401.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { linkClerkUsers } from "../../_helpers/identity-links";
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { hashToken } from "@data-pulse-2/auth";
import cookieParser from "cookie-parser";
import request from "supertest";

import { AUDIT_JOB_ENQUEUER, type AuditJobEnqueuer } from "../../../src/audit/audit-job.enqueuer";
import type { AuditJobPayload } from "../../../src/audit/audit-job.types";
import { AuthModule } from "../../../src/auth/auth.module";
import { FailClosedAuthGuard } from "../../../src/auth/fail-closed-auth.guard";
import { OPERATOR_TOKEN_VERIFIER, type OperatorTokenVerifier } from "../../../src/auth/operator-token-verifier";
import { LostDemandModule } from "../../../src/catalog/lost-demand/lost-demand.module";
import { GlobalExceptionFilter } from "../../../src/common/exception.filter";
import { RequestIdInterceptor } from "../../../src/common/request-id.interceptor";
import { ZodValidationPipe } from "../../../src/common/zod-validation.pipe";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../../src/database";
import { PosOperatorsModule } from "../../../src/pos-operators/pos-operators.module";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";

// No real Redis: AuthModule falls back to its no-op client.
delete process.env["REDIS_URL"];

const TENANT = "0a184400-0000-4000-8000-000000000001";
const STORE = "0a184400-0000-4000-8000-0000000000a1";
const ROLE_STAFF = "0a184400-0000-4000-8000-0000000000b1";
const ROLE_MANAGER = "0a184400-0000-4000-8000-0000000000b2";
const CASHIER = "0a184400-0000-4000-8000-0000000000c1";
const MANAGER = "0a184400-0000-4000-8000-0000000000c3";
const M_CASHIER = "0a184400-0000-4000-8000-0000000000d1";
const M_MANAGER = "0a184400-0000-4000-8000-0000000000d3";
const DEVICE = "0a184400-0000-4000-8000-0000000000e1";
const DEVICE_2 = "0a184400-0000-4000-8000-0000000000e2";
const TOKEN = "rt1844-device-token-till-1";
const TOKEN_2 = "rt1844-device-token-till-2";
const MANAGER_SUB = "user_clerk_rt1844_manager";
const MANAGER_JWT = "jwt-rt1844-manager";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Admission window base: 24 h ago (whole second). */
const T0 = Math.floor((Date.now() - DAY) / 1_000) * 1_000;
const at = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString();

class StubClerkVerifier implements OperatorTokenVerifier {
  async verify(rawJwt: string): Promise<{ providerKey: string; sub: string }> {
    if (rawJwt !== MANAGER_JWT) throw new Error("StubClerkVerifier: unknown jwt");
    return { providerKey: "clerk", sub: MANAGER_SUB };
  }
}

class SpyAuditEnqueuer implements AuditJobEnqueuer {
  readonly payloads: AuditJobPayload[] = [];
  async enqueue(payload: AuditJobPayload): Promise<void> {
    this.payloads.push(payload);
  }
}

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;

function E(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}
function http(): ReturnType<typeof request> {
  if (!app) throw new Error("app not initialized");
  return request(app.getHttpServer());
}
const skip = (): boolean => dockerSkipped;

function eventBody(capturedAt: string, operator?: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    client_event_id: randomUUID(),
    reason: "out_of_stock",
    item_kind: "barcode",
    barcode: "6221234567890",
    business_day: capturedAt.slice(0, 10),
    captured_at: capturedAt,
  };
  if (operator !== undefined) body["operator_user_id"] = operator;
  return body;
}

function capture(bearer: string, body: Record<string, unknown>): request.Test {
  return http()
    .post("/api/pos/v1/catalog/lost-demand")
    .set("Authorization", `Bearer ${bearer}`)
    .set("Idempotency-Key", String(body["client_event_id"]))
    .send(body);
}

async function admission(opts: {
  device?: string;
  createdAt: string;
  expiresAt: string;
  endedAt?: string;
  endReason?: "device_end" | "authorization_revoked";
}): Promise<void> {
  await E().admin.query(
    `INSERT INTO cashier_admissions
       (id, tenant_id, store_id, user_id, device_id, mode, created_at, renewed_at, expires_at, ended_at, end_reason)
     VALUES ($1, $2, $3, $4, $5, 'online', $6::timestamptz, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9)`,
    [
      randomUUID(),
      TENANT,
      STORE,
      CASHIER,
      opts.device ?? DEVICE,
      opts.createdAt,
      opts.expiresAt,
      opts.endedAt ?? null,
      opts.endedAt ? (opts.endReason ?? "device_end") : null,
    ],
  );
}

async function storedEvent(clientEventId: unknown): Promise<{ operator_id: string; terminal_id: string } | undefined> {
  const r = await E().admin.query<{ operator_id: string; terminal_id: string }>(
    `SELECT operator_id, terminal_id FROM lost_demand_events WHERE client_event_id = $1`,
    [clientEventId],
  );
  return r.rows[0];
}

async function signInManager(): Promise<string> {
  const res = await http()
    .post("/api/pos/v1/operators/sign-in")
    .set("Authorization", `Bearer ${MANAGER_JWT}`)
    .send({ kind: "manager_admin", device_token_attestation: TOKEN });
  expect(res.status).toBe(200);
  return res.body.operator_session.envelope as string;
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[lost-demand-device-path] Docker NOT AVAILABLE: ${msg}\n`);
      dockerSkipped = true;
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }

  await applyAllUpAndCreateAppRole(env);
  const a = env.admin;
  await a.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rt1844-tenant', 'RT-1844 Tenant')`, [TENANT]);
  await a.query(
    `INSERT INTO roles (id, tenant_id, code, name) VALUES ($1, $3, 'store_staff', 'Cashier'), ($2, $3, 'store_manager', 'Manager')`,
    [ROLE_STAFF, ROLE_MANAGER, TENANT],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'S1', 'Store 1')`, [STORE, TENANT]);
  await a.query(
    `INSERT INTO users (id, email, display_name, clerk_user_id) VALUES
       ($1, 'cashier@rt1844.example', 'Cashier One', 'user_clerk_rt1844_c1'),
       ($2, 'manager@rt1844.example', 'Manager', $3)`,
    [CASHIER, MANAGER, MANAGER_SUB],
  );
  await linkClerkUsers(a);
  await a.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES
       ($1, $3, $4, $6, 'specific'), ($2, $3, $5, $7, 'specific')`,
    [M_CASHIER, M_MANAGER, TENANT, CASHIER, MANAGER, ROLE_STAFF, ROLE_MANAGER],
  );
  await a.query(
    `INSERT INTO store_access (membership_id, store_id, tenant_id) VALUES ($1, $3, $4), ($2, $3, $4)`,
    [M_CASHIER, M_MANAGER, STORE, TENANT],
  );
  await a.query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES
       ($1, $3, $4, 'till-1', $5), ($2, $3, $4, 'till-2', $6)`,
    [DEVICE, DEVICE_2, TENANT, STORE, hashToken(TOKEN), hashToken(TOKEN_2)],
  );

  const moduleRef = await Test.createTestingModule({
    imports: [AuthModule, PosOperatorsModule, LostDemandModule],
    providers: [{ provide: APP_GUARD, useClass: FailClosedAuthGuard }],
  })
    .overrideProvider(PG_POOL)
    .useValue(env.app)
    .overrideProvider(AUTH_LOOKUP_POOL)
    .useValue(env.admin)
    .overrideProvider(OPERATOR_TOKEN_VERIFIER)
    .useValue(new StubClerkVerifier())
    .overrideProvider(AUDIT_JOB_ENQUEUER)
    .useValue(new SpyAuditEnqueuer())
    .compile();

  app = moduleRef.createNestApplication({ bufferLogs: true, logger: false });
  app.use(cookieParser());
  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ZodValidationPipe());
  await app.init();
}, 240_000);

afterAll(async () => {
  if (app) await app.close().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (!env) return;
  await env.admin.query(`DELETE FROM cashier_admissions`);
  await env.admin.query(`DELETE FROM auth_tokens WHERE scope = 'pos_operator'`);
  await env.admin.query(`UPDATE users SET deleted_at = NULL`);
  await env.admin.query(`UPDATE memberships SET revoked_at = NULL`);
  await env.admin.query(`UPDATE devices SET revoked_at = NULL`);
});

async function lateSaleAudits(): Promise<number> {
  const r = await E().admin.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM audit_events WHERE action = 'pos.cashier_admission.late_sale_verified'`,
  );
  return Number(r.rows[0]?.n ?? "0");
}

describe("device path: the device token plus a verified cashier claim", () => {
  it("records a PIN cashier's event with the cashier as operator and the device as terminal", async () => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR) });
    const body = eventBody(at(HOUR), CASHIER);
    const res = await capture(TOKEN, body);
    expect(res.status).toBe(201);
    expect(res.body).not.toHaveProperty("operator_user_id");
    expect(await storedEvent(body["client_event_id"])).toEqual({ operator_id: CASHIER, terminal_id: DEVICE });
  });

  it("an admission that has since ended still covers an event recorded inside its window", async () => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR), endedAt: at(2 * HOUR) });
    const body = eventBody(at(HOUR), CASHIER);
    expect((await capture(TOKEN, body)).status).toBe(201);
    expect(await storedEvent(body["client_event_id"])).toEqual({ operator_id: CASHIER, terminal_id: DEVICE });
  });

  it.each([
    ["no admission", async (): Promise<void> => undefined, HOUR],
    ["another device's admission", () => admission({ device: DEVICE_2, createdAt: at(0), expiresAt: at(12 * HOUR) }), HOUR],
    ["an event before the admission", () => admission({ createdAt: at(4 * HOUR), expiresAt: at(12 * HOUR) }), HOUR],
  ])("%s is the generic 403 refused and nothing is written", async (_label, seed, offset) => {
    if (skip()) return;
    await seed();
    const body = eventBody(at(offset), CASHIER);
    const res = await capture(TOKEN, body);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "refused" });
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });

  it.each([
    ["a deleted cashier", `UPDATE users SET deleted_at = now() WHERE id = '${CASHIER}'`],
    ["a revoked membership", `UPDATE memberships SET revoked_at = now() WHERE id = '${M_CASHIER}'`],
  ])("%s is refused live (403), even inside a live admission", async (_label, sql) => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR) });
    await E().admin.query(sql);
    const body = eventBody(at(HOUR), CASHIER);
    expect((await capture(TOKEN, body)).status).toBe(403);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });

  it("a future-dated event is refused (403)", async () => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: new Date(Date.now() + 12 * HOUR).toISOString() });
    const body = eventBody(new Date(Date.now() + HOUR).toISOString(), CASHIER);
    expect((await capture(TOKEN, body)).status).toBe(403);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });

  it("RT-1619's revoked-admission exception for sales does not apply: refused live, no late_sale_verified row", async () => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR), endedAt: at(2 * HOUR), endReason: "authorization_revoked" });
    await E().admin.query(`UPDATE memberships SET revoked_at = now() WHERE id = $1`, [M_CASHIER]);
    const before = await lateSaleAudits();
    const body = eventBody(at(HOUR), CASHIER);
    expect((await capture(TOKEN, body)).status).toBe(403);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
    expect(await lateSaleAudits()).toBe(before);
  });

  it("a revoked device is the generic 401 and nothing is written", async () => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR) });
    await E().admin.query(`UPDATE devices SET revoked_at = now() WHERE id = $1`, [DEVICE]);
    const body = eventBody(at(HOUR), CASHIER);
    expect((await capture(TOKEN, body)).status).toBe(401);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });

  it("a bad device token with a claim is the generic 401", async () => {
    if (skip()) return;
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR) });
    const body = eventBody(at(HOUR), CASHIER);
    expect((await capture("not-a-device-token", body)).status).toBe(401);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });
});

describe("envelope path: unchanged", () => {
  it("a manager envelope without a claim records the manager as operator", async () => {
    if (skip()) return;
    const envelope = await signInManager();
    const body = eventBody(new Date().toISOString());
    expect((await capture(envelope, body)).status).toBe(201);
    expect(await storedEvent(body["client_event_id"])).toEqual({ operator_id: MANAGER, terminal_id: DEVICE });
  });

  it("an envelope that carries a claim is read as a device token: the generic 401", async () => {
    if (skip()) return;
    const envelope = await signInManager();
    await admission({ createdAt: at(0), expiresAt: at(12 * HOUR) });
    const body = eventBody(at(HOUR), CASHIER);
    expect((await capture(envelope, body)).status).toBe(401);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });

  it("a device token without a claim is read as an envelope: the generic 401", async () => {
    if (skip()) return;
    const body = eventBody(new Date().toISOString());
    expect((await capture(TOKEN, body)).status).toBe(401);
    expect(await storedEvent(body["client_event_id"])).toBeUndefined();
  });
});
