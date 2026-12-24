/**
 * RTV-83 — a member's own morning summary email choice over HTTP against real Postgres
 * (Testcontainers, every migration, the NOBYPASSRLS `app_test` pool). Only cookie authentication is
 * faked. Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import request from "supertest";

import { MorningBriefingModule } from "../../src/morning-briefing/morning-briefing.module";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { TENANT_A } from "../catalog/__support__/isolation-harness";
import { bootScopedApp } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { SES_MANAGER, SES_STAFF, seedConsoleSalesFixture } from "../console-sales/__support__/console-sales-fixture";
import { SpyAuditEnqueuer } from "../console-sales/__support__/console-http-harness";

const PATH = "/api/v1/morning-briefing/email";

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
const audit = new SpyAuditEnqueuer();
const previous = process.env["MORNING_BRIEFING_EMAIL_ENABLED"];

beforeAll(async () => {
  delete process.env["MORNING_BRIEFING_EMAIL_ENABLED"];
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    return;
  }
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleSalesFixture(env);
  app = await bootScopedApp(env, MorningBriefingModule, audit, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (previous !== undefined) process.env["MORNING_BRIEFING_EMAIL_ENABLED"] = previous;
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

const read = (session: string) => request(app!.getHttpServer()).get(PATH).set("x-test-session", session);
const write = (session: string, body: object) =>
  request(app!.getHttpServer()).put(PATH).set("x-test-session", session).send(body);

describe("RTV-83 morning summary email choice", () => {
  it("is off until the member turns it on, and says the sender is switched off", async () => {
    if (!app) return;
    const res = await read(SES_OWNER_ALL);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({ enabled: false, locale: "en", sending: false });
  });

  it("keeps the member's own choice and audits it", async () => {
    if (!app) return;
    const saved = await write(SES_MANAGER, { enabled: true, locale: "ar" });
    expect(saved.status).toBe(200);
    expect((await read(SES_MANAGER)).body).toEqual({ enabled: true, locale: "ar", sending: false });
    expect((await read(SES_OWNER_ALL)).body.enabled).toBe(false);
    expect(audit.payloads.map((p) => p.action)).toContain("morning_briefing.email_preference_set");
    const rows = await env!.admin.query(`SELECT tenant_id::text, enabled, locale FROM morning_briefing_subscriptions`);
    expect(rows.rows).toEqual([{ tenant_id: TENANT_A, enabled: true, locale: "ar" }]);
  });

  it("refuses a role that is never sent the email, and a value or field outside the contract", async () => {
    if (!app) return;
    expect((await read(SES_STAFF)).status).toBe(404);
    expect((await write(SES_STAFF, { enabled: true, locale: "en" })).status).toBe(404);
    expect((await write(SES_OWNER_ALL, { enabled: true, locale: "fr" })).status).toBe(400);
    expect((await write(SES_OWNER_ALL, { enabled: true, locale: "en", userId: TENANT_A })).status).toBe(400);
  });
});
