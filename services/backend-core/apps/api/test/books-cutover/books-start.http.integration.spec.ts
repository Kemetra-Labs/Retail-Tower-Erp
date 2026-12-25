/**
 * RTV-81 — the books start endpoints over HTTP against real Postgres, on the real module graph and the real
 * `IdempotencyInterceptor` over a fake Redis (the RT-1702 pattern). The rules are `books-start.db.spec.ts`; this spec
 * proves the HTTP edge: the module as shipped answers 404 to every write and records nothing; with recording switched on
 * (only possible in a test): roles, key, body, the refusal bodies with their details, the replay. Every body validates
 * against `console-books-cutover.openapi.yaml`.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { DynamicModule, Provider } from "@nestjs/common";
import type request from "supertest";

import { BooksCutoverModule } from "../../src/books-cutover/books-cutover.module";
import { BOOKS_START_ERP_READER, BOOKS_START_RECORDING } from "../../src/books-cutover/books-start.settings";
import { idempotencyProviders } from "../_helpers/idempotency-providers";
import type { PgTestEnv } from "../_helpers/postgres-container";
import { scopedHttpHarness, type ScopedHttpHarness } from "../_helpers/scoped-http-harness";
import { SES_ADMIN_ALL, SES_OWNER_B, SES_STAFF, seedPolicyFixture, USER_OWNER_ALL } from "../cash-variance-policy/__support__/policy-fixture";
import { TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { erpReader, makeReady, startDay } from "./__support__/ready-tenant";

const ENV = ["RT_BOOKS_CUTOVER_ENABLED", "RT_BOOKS_CUTOVER_TENANT_ALLOWLIST"] as const;
const saved = ENV.map((name) => process.env[name]);
const admit = (enabled: string, tenants: string[]): void => {
  process.env[ENV[0]] = enabled;
  process.env[ENV[1]] = tenants.join(",");
};
const path = (tenantId: string): string => `/api/v1/tenants/${tenantId}/books-start`;

async function seed(env: PgTestEnv): Promise<void> {
  await seedPolicyFixture(env);
  const stores = await env.admin.query<{ id: string }>(
    `UPDATE stores SET timezone = 'Africa/Cairo' WHERE tenant_id = $1 AND deleted_at IS NULL RETURNING id::text AS id`,
    [TENANT_A],
  );
  await env.admin.query(`DELETE FROM erpnext_warehouse_map WHERE tenant_id = $1`, [TENANT_A]);
  await makeReady(env.admin, TENANT_A, stores.rows.map((s) => s.id), USER_OWNER_ALL, "Africa/Cairo");
}

let keySeq = 0;
const nextKey = (): string => `rtv81-key-${String((keySeq += 1)).padStart(8, "0")}`;

const put = (h: ScopedHttpHarness, session: string | null, body: object, key: string | null = nextKey(), tenantId = TENANT_A): request.Test => {
  const req = h.put(path(tenantId), session, body);
  return key === null ? req : req.set("Idempotency-Key", key);
};

function expectError(h: ScopedHttpHarness, res: request.Response, status: number, code: string, schema = "Error"): void {
  expect({ status: res.status, code: (res.body as { error?: { code?: string } }).error?.code }).toEqual({ status, code });
  h.conforms(schema, res.body);
}

const recordCount = async (h: ScopedHttpHarness): Promise<number> =>
  (await h.env().admin.query(`SELECT 1 FROM books_start_dates`)).rowCount ?? 0;

beforeEach(() => admit("true", [TENANT_A]));
afterAll(() => {
  ENV.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  });
});

describe("as shipped", () => {
  const h = scopedHttpHarness({
    label: "RTV-81 books-start (shipped)",
    contractId: "console-books-cutover.openapi",
    module: BooksCutoverModule,
    seed,
    providers: idempotencyProviders(),
  });

  it("answers 404 to every write, whoever asks, and records nothing", async () => {
    if (h.skipped()) return;
    for (const session of [SES_OWNER_ALL, SES_ADMIN_ALL, SES_STAFF]) {
      expectError(h, await put(h, session, { expectedRecordId: null, startDate: startDay(5) }), 404, "not_found");
    }
    expect(await recordCount(h)).toBe(0);
  });

  it("the read says that recording is off and that ERPNext reported nothing", async () => {
    if (h.skipped()) return;
    for (const session of [SES_OWNER_ALL, SES_ADMIN_ALL]) {
      const res = await h.get(path(TENANT_A), session).expect(200);
      h.conforms("BooksStart", res.body);
      expect(res.body).toMatchObject({ startDate: null, recordingEnabled: false, fixed: false });
      expect((res.body as { unmet: { code: string }[] }).unmet.map((u) => u.code)).toContain("erp_history_unknown");
    }
  });

  it("the read uses what ERPNext last reported (RTV-87)", async () => {
    if (h.skipped()) return;
    await h.env().admin.query(
      `UPDATE erpnext_supplier_balance_requests SET books_history = 'present', books_fiscal_years = '[]' WHERE tenant_id = $1`,
      [TENANT_A],
    );
    const res = await h.get(path(TENANT_A), SES_OWNER_ALL).expect(200);
    h.conforms("BooksStart", res.body);
    const codes = (res.body as { unmet: { code: string }[] }).unmet.map((u) => u.code);
    expect([codes.includes("erp_history_exists"), codes.includes("erp_history_unknown")]).toEqual([true, false]);
  });

  it("is 404 for store staff, another tenant and a closed gate; 401 without a session", async () => {
    if (h.skipped()) return;
    expectError(h, await h.get(path(TENANT_A), SES_STAFF), 404, "not_found");
    expectError(h, await h.get(path(TENANT_A), SES_OWNER_B), 404, "not_found");
    expect((await h.get(path(TENANT_A), null)).status).toBe(401);
    admit("true", [TENANT_A, TENANT_B]);
    expectError(h, await h.get(path(TENANT_B), SES_OWNER_ALL), 404, "not_found");
    admit("false", [TENANT_A]);
    expectError(h, await h.get(path(TENANT_A), SES_OWNER_ALL), 404, "not_found");
  });
});

/** The shipped module with its two injected parts replaced. */
function recordingOn(): DynamicModule {
  const replaced = new Set<unknown>([BOOKS_START_RECORDING, BOOKS_START_ERP_READER]);
  const own = Reflect.getMetadata("providers", BooksCutoverModule) as Provider[];
  class RecordingOnModule {}
  return {
    module: RecordingOnModule,
    imports: Reflect.getMetadata("imports", BooksCutoverModule) as NonNullable<DynamicModule["imports"]>,
    controllers: Reflect.getMetadata("controllers", BooksCutoverModule) as NonNullable<DynamicModule["controllers"]>,
    providers: [
      ...own.filter((p) => typeof p === "function" || !replaced.has(p.provide)),
      { provide: BOOKS_START_RECORDING, useValue: true },
      { provide: BOOKS_START_ERP_READER, useValue: erpReader() },
    ],
  };
}

describe("with recording switched on", () => {
  const h = scopedHttpHarness({
    label: "RTV-81 books-start (recording on)",
    contractId: "console-books-cutover.openapi",
    module: recordingOn(),
    seed: async (env) => {
      await seed(env);
      await env.admin.query(`DELETE FROM erpnext_posting_status WHERE tenant_id = $1`, [TENANT_A]);
    },
    providers: idempotencyProviders(),
  });

  it("refuses a tenant admin with 403, staff and a closed gate with 404, a missing key and a bad body with 400", async () => {
    if (h.skipped()) return;
    const body = { expectedRecordId: null, startDate: startDay(5) };
    expectError(h, await put(h, SES_ADMIN_ALL, body), 403, "owner_required");
    expectError(h, await put(h, SES_STAFF, body), 404, "not_found");
    expectError(h, await put(h, SES_OWNER_B, body), 404, "not_found");
    expect((await put(h, SES_OWNER_ALL, body, null)).status).toBe(400);
    for (const bad of [{ ...body, tenantId: TENANT_B }, { startDate: startDay(5) }, { ...body, startDate: "2027-02-30" }]) {
      expectError(h, await put(h, SES_OWNER_ALL, bad), 400, "validation_error");
    }
    admit("false", [TENANT_A]);
    expectError(h, await put(h, SES_OWNER_ALL, body), 404, "not_found");
    expect(await recordCount(h)).toBe(0);
  });

  it("records, replays, refuses a stale token and a past day, and lists what is unmet", async () => {
    if (h.skipped()) return;
    const body = { expectedRecordId: null, startDate: startDay(5) };
    await h.env().admin.query(`UPDATE connector_health SET last_seen_at = now() - interval '1 hour' WHERE tenant_id = $1`, [TENANT_A]);
    const unmet = await put(h, SES_OWNER_ALL, body);
    expectError(h, unmet, 409, "books_start_preconditions_unmet", "BooksStartConflictError");
    expect((unmet.body as { error: { details: unknown } }).error.details).toEqual({
      unmet: [{ code: "connector_not_seen", blocksMove: false }],
      documentsFromStart: 0,
    });
    await h.env().admin.query(`UPDATE connector_health SET last_seen_at = now() WHERE tenant_id = $1`, [TENANT_A]);

    const key = nextKey();
    const first = await put(h, SES_OWNER_ALL, body, key);
    expect(first.status).toBe(200);
    h.conforms("BooksStart", first.body);
    expect(first.body).toMatchObject({ startDate: startDay(5), recordedByUserId: USER_OWNER_ALL, recordingEnabled: true });
    const replay = await put(h, SES_OWNER_ALL, body, key);
    expect([replay.status, replay.headers["idempotent-replayed"], replay.body]).toEqual([200, "true", first.body]);
    expect(await recordCount(h)).toBe(1);

    expectError(h, await put(h, SES_OWNER_ALL, { ...body, startDate: startDay(6) }), 409, "books_start_conflict", "BooksStartConflictError");
    const { recordId } = first.body as { recordId: string };
    expectError(h, await put(h, SES_OWNER_ALL, { expectedRecordId: recordId, startDate: startDay(0) }), 422, "books_start_not_future");
  });
});
