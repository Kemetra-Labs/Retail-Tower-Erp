/**
 * RT-1702 — the books cutover endpoints over HTTP against real Postgres (Testcontainers, every migration incl. 0158
 * and 0159, the NOBYPASSRLS `app_test` pool), the real module graph (`TenantContextGuard`, `BooksCutoverGateGuard`,
 * `RolesGuard`, `BooksCutoverOwnerGuard`) and the real `IdempotencyInterceptor` over a fake Redis. Only cookie
 * authentication is faked (the RT-192 / RT-387 pattern). The submit's own rules, the feed holds and the release are
 * `books-cutover.db.spec.ts`; this spec proves the HTTP edge:
 *   - the deployment gate: a tenant not in `RT_BOOKS_CUTOVER_TENANT_ALLOWLIST`, or the switch off, is the
 *     non-disclosing 404 before any role check;
 *   - roles: owner and tenant admin read; only the owner submits (`403 owner_required`); store staff, another tenant's
 *     owner and another tenant's path are 404; no session is 401;
 *   - the submit needs an `Idempotency-Key`, refuses an unknown body key, and with no ready Connector answers
 *     `422 opening_connector_not_ready` and writes nothing;
 *   - every 2xx and error body validates against `console-books-cutover.openapi.yaml`.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type request from "supertest";

import { BooksCutoverModule } from "../../src/books-cutover/books-cutover.module";
import { idempotencyProviders } from "../_helpers/idempotency-providers";
import { scopedHttpHarness } from "../_helpers/scoped-http-harness";
import { TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { SES_ADMIN_ALL, SES_OWNER_B, SES_STAFF, seedPolicyFixture } from "../cash-variance-policy/__support__/policy-fixture";

const ENABLED = "RT_BOOKS_CUTOVER_ENABLED";
const ALLOWLIST = "RT_BOOKS_CUTOVER_TENANT_ALLOWLIST";
const read = (tenantId: string): string => `/api/v1/tenants/${tenantId}/books-cutover`;
const batches = (tenantId: string): string => `${read(tenantId)}/batches`;

const h = scopedHttpHarness({
  label: "RT-1702 books-cutover",
  contractId: "console-books-cutover.openapi",
  module: BooksCutoverModule,
  seed: seedPolicyFixture,
  providers: idempotencyProviders(),
});
const skip = (): boolean => h.skipped();

let keySeq = 0;
const nextKey = (): string => `rt1702-key-${String((keySeq += 1)).padStart(8, "0")}`;

const batch = (extra: object = {}): object => ({
  expectedBatchId: null,
  cutoverDate: "2026-05-01",
  currencyCode: "EGP",
  stock: [],
  receivables: [],
  payables: [],
  journalLines: [
    { accountRef: "Capital Stock", debit: "0", credit: "100.00" },
    { accountRef: "Cash", debit: "100.00", credit: "0" },
  ],
  accountant: { name: "Lab Accountant", signedOn: "2026-05-02", fileSha256: "a".repeat(64) },
  ...extra,
});

function submit(tenantId: string, session: string | null, body: object, key: string | null = nextKey()): request.Test {
  const req = h.post(batches(tenantId), session, body);
  return key === null ? req : req.set("Idempotency-Key", key);
}

function expectError(res: request.Response, status: number, code: string): void {
  expect({ status: res.status, code: (res.body as { error?: { code?: string } }).error?.code }).toEqual({ status, code });
  h.conforms("Error", res.body);
}

async function batchCount(): Promise<number> {
  const r = await h.env().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM books_cutover_batches`);
  return Number(r.rows[0]?.n ?? 0);
}

const saved = { enabled: process.env[ENABLED], allowlist: process.env[ALLOWLIST] };
const admit = (tenants: string[], enabled = "true"): void => {
  process.env[ENABLED] = enabled;
  process.env[ALLOWLIST] = tenants.join(",");
};

beforeEach(() => admit([TENANT_A]));
afterAll(() => {
  for (const [name, value] of [
    [ENABLED, saved.enabled],
    [ALLOWLIST, saved.allowlist],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("deployment gate", () => {
  it("is the non-disclosing 404 when the switch is off or the tenant is not allowlisted, before any role check", async () => {
    if (skip()) return;
    admit([TENANT_A], "false");
    expectError(await h.get(read(TENANT_A), SES_OWNER_ALL), 404, "not_found");
    admit([TENANT_B]);
    expectError(await h.get(read(TENANT_A), SES_OWNER_ALL), 404, "not_found");
    expectError(await submit(TENANT_A, SES_ADMIN_ALL, batch()), 404, "not_found");
    admit([]);
    expectError(await h.get(read(TENANT_A), SES_OWNER_ALL), 404, "not_found");
  });
});

describe("read", () => {
  it("is not_started for the owner and a tenant admin", async () => {
    if (skip()) return;
    for (const session of [SES_OWNER_ALL, SES_ADMIN_ALL]) {
      const res = await h.get(read(TENANT_A), session).expect(200);
      h.conforms("BooksCutover", res.body);
      expect((res.body as { status: string }).status).toBe("not_started");
    }
  });

  it("is 404 for store staff, another tenant's owner and another tenant's path; 401 without a session", async () => {
    if (skip()) return;
    expectError(await h.get(read(TENANT_A), SES_STAFF), 404, "not_found");
    expectError(await h.get(read(TENANT_A), SES_OWNER_B), 404, "not_found");
    admit([TENANT_A, TENANT_B]);
    expectError(await h.get(read(TENANT_B), SES_OWNER_ALL), 404, "not_found");
    expect((await h.get(read(TENANT_A), null)).status).toBe(401);
  });
});

describe("submit", () => {
  it("refuses a tenant admin with 403 owner_required and store staff with 404", async () => {
    if (skip()) return;
    expectError(await submit(TENANT_A, SES_ADMIN_ALL, batch()), 403, "owner_required");
    expectError(await submit(TENANT_A, SES_STAFF, batch()), 404, "not_found");
    expect(await batchCount()).toBe(0);
  });

  it("needs an Idempotency-Key and refuses an unknown body key with 400", async () => {
    if (skip()) return;
    expect((await submit(TENANT_A, SES_OWNER_ALL, batch(), null)).status).toBe(400);
    expectError(await submit(TENANT_A, SES_OWNER_ALL, batch({ tenantId: TENANT_B })), 400, "validation_error");
    expect(await batchCount()).toBe(0);
  });

  it("answers 422 opening_connector_not_ready without a Connector that accepts both opening kinds", async () => {
    if (skip()) return;
    expectError(await submit(TENANT_A, SES_OWNER_ALL, batch()), 422, "opening_connector_not_ready");
    expect(await batchCount()).toBe(0);
  });
});
