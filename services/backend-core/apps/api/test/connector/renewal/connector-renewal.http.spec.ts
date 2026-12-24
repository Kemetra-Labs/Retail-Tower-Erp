/**
 * RTV-119 — a Connector renews its own credential, end to end over HTTP (`erpnext-connector/credential-renewal.yaml`):
 * the real heartbeat and renew controllers behind the real guards, against Postgres (Testcontainers). The domain pool is
 * the NOBYPASSRLS `app_test` role; the guards read through a role with only the production lookup grants, because the
 * promotion on first use runs on that pool.
 *
 * What this proves:
 *   - the heartbeat asks only when the switch is on, the credential ends soon and the environment matches;
 *   - renewing keeps the current credential working; the first request with the replacement ends the old one;
 *   - a repeat inside the hour is refused; a later one replaces the unused replacement;
 *   - at the same moment: one replacement, one promotion;
 *   - a credential meant to be short, and a suspended or deleted tenant, get no renewal;
 *   - a person's rotate, revoke or disable also ends a waiting replacement, also one that is used at that moment;
 *   - only the caller's own registration changes, and no secret is stored or audited.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { generateRawToken, hashToken } from "@data-pulse-2/auth";
import { newId } from "@data-pulse-2/shared";
import { Pool } from "pg";
import request from "supertest";

import { AuthGuard } from "../../../src/auth/auth.guard";
import { AuthTokenRepository } from "../../../src/auth/auth-token.repository";
import { ConnectorAuthGuard } from "../../../src/auth/connector-auth.guard";
import { issueConnectorRenewal, promoteConnectorRenewal } from "../../../src/auth/connector-credential-renewal";
import { SessionRepository } from "../../../src/auth/session.repository";
import { GlobalExceptionFilter } from "../../../src/common/exception.filter";
import { ConnectorRegistrationService } from "../../../src/connector/connector-registration.service";
import { ConnectorRenewalController } from "../../../src/connector/connector-renewal.controller";
import { ConnectorRenewalService } from "../../../src/connector/connector-renewal.service";
import { ConnectorHealthHeartbeatController } from "../../../src/connector-health/connector-health.controller";
import { ConnectorHealthService } from "../../../src/connector-health/connector-health.service";
import { PG_POOL } from "../../../src/database";
import { startPgEnvOrSkip } from "../../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { ACTOR_A, TENANT_A, TENANT_B } from "../../catalog/__support__/isolation-harness";
import { seedConnectorFixture } from "../__support__/seed-connector";

const BASE = "/api/connector/v1/erpnext";
const LOOKUP_ROLE = "rtv119_lookup";
const ENV_KEYS = ["DEPLOYMENT_ENVIRONMENT", "CONNECTOR_SELF_RENEWAL_ENABLED", "CONNECTOR_SELF_RENEWAL_LEAD_DAYS"] as const;
const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);

let env: PgTestEnv | null = null;
let lookup: Pool | undefined;
let app: INestApplication;
let registrations: ConnectorRegistrationService;

const skipped = (): boolean => env === null;

interface Connector {
  readonly registrationId: string;
  readonly tenantId: string;
  readonly credentialId: string;
  readonly secret: string;
}

/** A registration with one current credential that was issued for `issuedFor` days and ends in `days`. */
async function connector(days = 5, opts: { tenantId?: string; environment?: string; issuedFor?: number } = {}): Promise<Connector> {
  const tenantId = opts.tenantId ?? TENANT_A;
  const registrationId = newId();
  const credentialId = newId();
  const secret = generateRawToken();
  await env!.admin.query(
    `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
     VALUES ($1, $2, 'Renewal', $3, $4, $5)`,
    [registrationId, tenantId, `erp-${registrationId}.example`, opts.environment ?? "pilot", ACTOR_A],
  );
  await env!.admin.query(
    `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, issued_at, expires_at, connector_registration_id)
     VALUES ($1, $2, $3, $4, 'connector', now() + make_interval(days => $5::int - $7::int), now() + make_interval(days => $5::int), $6)`,
    [credentialId, hashToken(secret), tenantId, ACTOR_A, days, registrationId, opts.issuedFor ?? 90],
  );
  return { registrationId, tenantId, credentialId, secret };
}

const post = (path: string, secret: string, body?: object) =>
  request(app.getHttpServer()).post(`${BASE}/${path}`).set("Authorization", `Bearer ${secret}`).send(body);
const beat = (secret: string) => post("health/heartbeat", secret, {});
const renew = (secret: string, body?: object) => post("credential/renew", secret, body);

interface Row {
  readonly id: string;
  readonly kind: string | null;
  readonly revoked: boolean;
  readonly days: number;
}
const rows = async (registrationId: string): Promise<Row[]> =>
  (
    await env!.admin.query<Row>(
      `SELECT id, pending_rotation_kind AS kind, revoked_at IS NOT NULL AS revoked,
              round(extract(epoch FROM expires_at - now()) / 86400)::int AS days
         FROM auth_tokens WHERE connector_registration_id = $1 ORDER BY issued_at, id`,
      [registrationId],
    )
  ).rows;
const live = async (registrationId: string) => (await rows(registrationId)).filter((r) => !r.revoked).map((r) => [r.id, r.kind]);
const ageReplacement = (id: string) =>
  env!.admin.query(`UPDATE auth_tokens SET issued_at = now() - interval '61 minutes' WHERE id = $1`, [id]);

/** Until `count` statements on this database wait for a lock. */
async function waitForLockWait(count = 1): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const r = await env!.admin.query(
      `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((r.rowCount ?? 0) >= count) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error("nothing waited for a lock");
}

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-119 connector renewal");
  if (env === null) return;
  await seedConnectorFixture(env);
  const password = generateRawToken();
  await env.admin.query(`DROP ROLE IF EXISTS ${LOOKUP_ROLE}`);
  await env.admin.query(`CREATE ROLE ${LOOKUP_ROLE} LOGIN BYPASSRLS PASSWORD '${password}'`);
  await env.admin.query(`GRANT SELECT, INSERT, UPDATE ON auth_tokens TO ${LOOKUP_ROLE}`);
  await env.admin.query(`GRANT SELECT ON connector_registration TO ${LOOKUP_ROLE}`);
  lookup = new Pool({ host: env.host, port: env.port, database: env.database, user: LOOKUP_ROLE, password, max: 6 });
  registrations = new ConnectorRegistrationService(env.app);
  const moduleRef = await Test.createTestingModule({
    controllers: [ConnectorRenewalController, ConnectorHealthHeartbeatController],
    providers: [
      { provide: PG_POOL, useFactory: (): Pool => env!.app },
      ConnectorRenewalService,
      ConnectorHealthService,
      { provide: SessionRepository, useValue: new SessionRepository(env.admin) },
      { provide: AuthTokenRepository, useValue: new AuthTokenRepository(lookup) },
      AuthGuard,
      ConnectorAuthGuard,
    ],
  }).compile();
  app = moduleRef.createNestApplication({ bufferLogs: true });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();
}, 240_000);

afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (app) await app.close();
  await lookup?.end();
  if (env) {
    await env.admin.query(`DROP OWNED BY ${LOOKUP_ROLE}`);
    await env.admin.query(`DROP ROLE ${LOOKUP_ROLE}`);
    await stopPgEnv(env);
  }
}, 60_000);

beforeEach(() => {
  process.env["DEPLOYMENT_ENVIRONMENT"] = "pilot";
  process.env["CONNECTOR_SELF_RENEWAL_ENABLED"] = "true";
  delete process.env["CONNECTOR_SELF_RENEWAL_LEAD_DAYS"];
});

describe("RTV-119 — the heartbeat asks for a renewal", () => {
  it("asks while the credential ends within 21 days, and not before", async () => {
    if (skipped()) return;
    const soon = await beat((await connector(20)).secret).expect(200);
    expect(soon.body).toEqual({ acknowledgedAt: expect.any(String), credentialRenewalDue: true });
    const later = await beat((await connector(22)).secret).expect(200);
    expect(Object.keys(later.body)).toEqual(["acknowledgedAt"]);
  });

  it("never asks while the switch is off, and renewing is refused", async () => {
    if (skipped()) return;
    delete process.env["CONNECTOR_SELF_RENEWAL_ENABLED"];
    const c = await connector();
    expect(Object.keys((await beat(c.secret).expect(200)).body)).toEqual(["acknowledgedAt"]);
    expect((await renew(c.secret).expect(409)).body.error.code).toBe("renewal_not_due");
    expect(await live(c.registrationId)).toEqual([[c.credentialId, null]]);
  });

  it("never asks a registration of another environment, and renewing is refused with 403", async () => {
    if (skipped()) return;
    const c = await connector(5, { environment: "staging" });
    expect(Object.keys((await beat(c.secret).expect(200)).body)).toEqual(["acknowledgedAt"]);
    await renew(c.secret).expect(403);
    expect(await live(c.registrationId)).toEqual([[c.credentialId, null]]);
  });
});

describe("RTV-119 — a renewal", () => {
  it("keeps the old credential until the first request with the replacement, then ends it", async () => {
    if (skipped()) return;
    const c = await connector();
    const res = await renew(c.secret).expect(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({
      credentialId: expect.any(String),
      registrationId: c.registrationId,
      secret: expect.any(String),
      issuedAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    const { credentialId, secret } = res.body as { credentialId: string; secret: string };

    await beat(c.secret).expect(200);
    expect(await live(c.registrationId)).toEqual([[c.credentialId, null], [credentialId, "connector.renew"]]);
    const listed = await registrations.list({ tenantId: TENANT_A });
    expect(listed.find((i) => i.id === c.registrationId)?.active_credential?.credential_id).toBe(c.credentialId);

    const first = await beat(secret).expect(200);
    expect(Object.keys(first.body)).toEqual(["acknowledgedAt"]);
    expect(await live(c.registrationId)).toEqual([[credentialId, null]]);
    expect((await rows(c.registrationId)).find((r) => r.id === credentialId)?.days).toBe(90);
    await beat(c.secret).expect(401);
    await beat(secret).expect(200);
  });

  it("audits ids only and stores the hash, never the secret", async () => {
    if (skipped()) return;
    const c = await connector();
    const { credentialId, secret } = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    const audit = await env!.admin.query(
      `SELECT tenant_id, target_id, metadata, row_to_json(audit_events)::text AS whole
         FROM audit_events WHERE action = 'connector.credential.renewal_issued' AND target_id = $1`,
      [c.registrationId],
    );
    expect(audit.rows).toEqual([
      expect.objectContaining({
        tenant_id: TENANT_A,
        metadata: expect.objectContaining({ credential_id: credentialId, replaces_credential_id: c.credentialId }),
      }),
    ]);
    expect(audit.rows[0].whole).not.toContain(secret);
    const stored = await env!.admin.query(`SELECT token_hash FROM auth_tokens WHERE id = $1`, [credentialId]);
    expect(stored.rows[0].token_hash).toEqual(hashToken(secret));
  });

  it("refuses a credential with more than the lead time left, a repeat inside the hour, and a body with a field", async () => {
    if (skipped()) return;
    const early = await connector(22);
    expect((await renew(early.secret).expect(409)).body.error.code).toBe("renewal_not_due");
    process.env["CONNECTOR_SELF_RENEWAL_LEAD_DAYS"] = "60";
    await renew(early.secret).expect(201);
    expect((await renew(early.secret).expect(409)).body.error.code).toBe("renewal_recently_issued");
    expect((await renew((await connector()).secret, { registrationId: newId() }).expect(400)).body.error.code).toBe("validation_error");
  });

  it("after an hour replaces a replacement that was never presented; its secret stops working", async () => {
    if (skipped()) return;
    const c = await connector();
    const lost = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    await ageReplacement(lost.credentialId);
    const next = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    expect(await live(c.registrationId)).toEqual([[c.credentialId, null], [next.credentialId, "connector.renew"]]);
    await beat(lost.secret).expect(401);
    await beat(c.secret).expect(200);
    await beat(next.secret).expect(200);
  });

  it("two renewals at once issue one replacement; two first uses at once are both served", async () => {
    if (skipped()) return;
    const c = await connector();
    const answers = await Promise.all([renew(c.secret), renew(c.secret), renew(c.secret)]);
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409]);
    const { credentialId, secret } = answers.find((a) => a.status === 201)!.body as { credentialId: string; secret: string };
    const uses = await Promise.all([beat(secret), beat(secret), beat(secret)]);
    expect(uses.map((u) => u.status)).toEqual([200, 200, 200]);
    expect(await live(c.registrationId)).toEqual([[credentialId, null]]);
  });

  it("a credential issued for no longer than the lead time is never renewed; a shorter one keeps its length", async () => {
    if (skipped()) return;
    const short = await connector(1, { issuedFor: 21 });
    expect(Object.keys((await beat(short.secret).expect(200)).body)).toEqual(["acknowledgedAt"]);
    expect((await renew(short.secret).expect(409)).body.error.code).toBe("renewal_not_due");
    const month = await connector(5, { issuedFor: 30 });
    const { credentialId } = (await renew(month.secret).expect(201)).body as { credentialId: string };
    expect((await rows(month.registrationId)).find((r) => r.id === credentialId)?.days).toBe(30);
  });

  it.each([
    ["suspended", `UPDATE tenants SET status = 'suspended' WHERE id = $1`],
    ["deleted", `UPDATE tenants SET deleted_at = now() WHERE id = $1`],
  ])("a %s tenant gets no replacement", async (_state, change) => {
    if (skipped()) return;
    const c = await connector(5, { tenantId: TENANT_B });
    await env!.admin.query(change, [TENANT_B]);
    try {
      expect(Object.keys((await beat(c.secret).expect(200)).body)).toEqual(["acknowledgedAt"]);
      expect((await renew(c.secret).expect(409)).body.error.code).toBe("renewal_not_due");
      expect(await live(c.registrationId)).toEqual([[c.credentialId, null]]);
    } finally {
      await env!.admin.query(`UPDATE tenants SET status = 'active', deleted_at = NULL WHERE id = $1`, [TENANT_B]);
    }
  });

  it("in the last hour of the credential a lost answer does not have to wait", async () => {
    if (skipped()) return;
    const c = await connector();
    await env!.admin.query(`UPDATE auth_tokens SET expires_at = now() + interval '30 minutes' WHERE id = $1`, [c.credentialId]);
    const lost = (await renew(c.secret).expect(201)).body as { secret: string };
    const next = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    await beat(lost.secret).expect(401);
    await beat(next.secret).expect(200);
    expect(await live(c.registrationId)).toEqual([[next.credentialId, null]]);
  });

  it("a replacement can still be used after the old credential ended", async () => {
    if (skipped()) return;
    const c = await connector();
    const { credentialId, secret } = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    await env!.admin.query(`UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1`, [c.credentialId]);
    await beat(c.secret).expect(401);
    await beat(secret).expect(200);
    expect(await live(c.registrationId)).toEqual([[credentialId, null]]);
  });

  it("changes only the caller's registration", async () => {
    if (skipped()) return;
    const other = await connector(5, { tenantId: TENANT_B });
    const c = await connector();
    const { secret } = (await renew(c.secret).expect(201)).body as { secret: string };
    await beat(secret).expect(200);
    expect(await live(other.registrationId)).toEqual([[other.credentialId, null]]);
    await beat(other.secret).expect(200);
  });
});

describe("RTV-119 — what a person does wins over a waiting replacement", () => {
  const actor = { tenantId: TENANT_A, actorUserId: ACTOR_A };

  it("rotate ends both and leaves one new credential", async () => {
    if (skipped()) return;
    const c = await connector();
    const { secret } = (await renew(c.secret).expect(201)).body as { secret: string };
    const rotated = await registrations.rotate({ ...actor, instanceId: c.registrationId });
    if (rotated.kind !== "ok") throw new Error("rotate failed");
    expect(await live(c.registrationId)).toEqual([[rotated.credential.credential_id, null]]);
    await beat(secret).expect(401);
    await beat(rotated.credential.secret).expect(200);
  });

  it("revoke ends both", async () => {
    if (skipped()) return;
    const c = await connector();
    const { secret } = (await renew(c.secret).expect(201)).body as { secret: string };
    await registrations.revoke({ ...actor, credentialId: c.credentialId });
    expect(await live(c.registrationId)).toEqual([]);
    await beat(secret).expect(401);
  });

  it("revoke also ends a replacement that became the current one while the revoke waited", async () => {
    if (skipped()) return;
    const c = await connector();
    const { credentialId, secret } = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    const promotion = await lookup!.connect();
    try {
      await promotion.query("BEGIN");
      await promoteConnectorRenewal(promotion, { tenantId: TENANT_A, registrationId: c.registrationId, tokenId: credentialId });
      const revoked = registrations.revoke({ ...actor, credentialId: c.credentialId });
      await waitForLockWait();
      await promotion.query("COMMIT");
      expect(await revoked).toEqual({ kind: "ok" });
    } finally {
      promotion.release();
    }
    expect(await live(c.registrationId)).toEqual([]);
    await beat(secret).expect(401);
  });

  it("revoke also ends a replacement that was issued while the revoke waited", async () => {
    if (skipped()) return;
    const c = await connector();
    const ref = { tenantId: TENANT_A, registrationId: c.registrationId, tokenId: c.credentialId };
    const renewal = await env!.admin.connect();
    try {
      await renewal.query("BEGIN");
      await renewal.query(`SELECT 1 FROM connector_registration WHERE id = $1 FOR NO KEY UPDATE`, [c.registrationId]);
      const issued = await issueConnectorRenewal(renewal, ref, { leadDays: 21, lifetimeDays: 90 });
      expect(issued.kind).toBe("issued");
      const revoked = registrations.revoke({ ...actor, credentialId: c.credentialId });
      await waitForLockWait();
      await renewal.query("COMMIT");
      expect(await revoked).toEqual({ kind: "ok" });
    } finally {
      renewal.release();
    }
    expect(await live(c.registrationId)).toEqual([]);
  });

  it("revoke of a credential that is being rotated leaves the new one", async () => {
    if (skipped()) return;
    const c = await connector();
    const lock = await env!.admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(`SELECT 1 FROM connector_registration WHERE id = $1 FOR UPDATE`, [c.registrationId]);
      const rotated = registrations.rotate({ ...actor, instanceId: c.registrationId });
      await waitForLockWait();
      const revoked = registrations.revoke({ ...actor, credentialId: c.credentialId });
      await waitForLockWait(2);
      await lock.query("COMMIT");
      const result = await rotated;
      expect(await revoked).toEqual({ kind: "ok" });
      expect(result.kind).toBe("ok");
      const id = result.kind === "ok" ? result.credential.credential_id : "";
      expect(await live(c.registrationId)).toEqual([[id, null]]);
    } finally {
      lock.release();
    }
  });

  it("revoking a credential that ended long ago changes nothing else", async () => {
    if (skipped()) return;
    const c = await connector();
    const first = (await renew(c.secret).expect(201)).body as { credentialId: string; secret: string };
    await beat(first.secret).expect(200);
    await env!.admin.query(`UPDATE auth_tokens SET issued_at = now() - interval '85 days', expires_at = now() + interval '5 days' WHERE id = $1`, [first.credentialId]);
    const next = (await renew(first.secret).expect(201)).body as { credentialId: string };
    await registrations.revoke({ ...actor, credentialId: c.credentialId });
    expect(await live(c.registrationId)).toEqual([[first.credentialId, null], [next.credentialId, "connector.renew"]]);
  });

  it("disable refuses both, and no renewal is issued", async () => {
    if (skipped()) return;
    const c = await connector();
    const { secret } = (await renew(c.secret).expect(201)).body as { secret: string };
    await registrations.disable({ ...actor, instanceId: c.registrationId });
    await beat(secret).expect(401);
    await renew(c.secret).expect(401);
    const service = new ConnectorRenewalService(env!.app);
    await expect(service.renew({ tenantId: TENANT_A, registrationId: c.registrationId, tokenId: c.credentialId })).resolves.toEqual({ kind: "not_due" });
  });

  it("a rotation and a first use at the same moment never leave two credentials or an error", async () => {
    if (skipped()) return;
    for (let round = 0; round < 5; round += 1) {
      const c = await connector();
      const { secret } = (await renew(c.secret).expect(201)).body as { secret: string };
      const [rotated, used] = await Promise.all([registrations.rotate({ ...actor, instanceId: c.registrationId }), beat(secret)]);
      if (rotated.kind !== "ok") throw new Error("rotate failed");
      expect([200, 401]).toContain(used.status);
      expect(await live(c.registrationId)).toEqual([[rotated.credential.credential_id, null]]);
    }
  });
});
