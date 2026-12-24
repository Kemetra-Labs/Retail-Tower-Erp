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
 *   - RTV-92: offering refused parts again has the submit's edge, and a tenant with a books start date gets the unmet
 *     conditions and the wait in their contract shapes;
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
import { SES_ADMIN_ALL, SES_OWNER_B, SES_STAFF, seedPolicyFixture, USER_OWNER_ALL } from "../cash-variance-policy/__support__/policy-fixture";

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

describe("offering refused parts again (RTV-92)", () => {
  const again = (session: string | null, body: object, key: string | null = nextKey(), tenantId = TENANT_A): request.Test => {
    const req = h.post(`${read(tenantId)}/parts/offer-again`, session, body);
    return key === null ? req : req.set("Idempotency-Key", key);
  };
  const body = { expectedBatchId: TENANT_A };

  it("is for the owner alone, with a key and a strict body, behind the same gate", async () => {
    if (skip()) return;
    expect((await again(null, body)).status).toBe(401);
    expectError(await again(SES_ADMIN_ALL, body), 403, "owner_required");
    expectError(await again(SES_STAFF, body), 404, "not_found");
    expect((await again(SES_OWNER_ALL, body, null)).status).toBe(400);
    expectError(await again(SES_OWNER_ALL, { ...body, tenantId: TENANT_B }), 400, "validation_error");
    expectError(await again(SES_OWNER_ALL, {}), 400, "validation_error");
    admit([TENANT_A, TENANT_B]);
    expectError(await again(SES_OWNER_ALL, body, nextKey(), TENANT_B), 404, "not_found");
    admit([]);
    expectError(await again(SES_OWNER_ALL, body), 404, "not_found");
  });

  it("without a batch, or with another one, is 409 and conforms", async () => {
    if (skip()) return;
    const res = await again(SES_OWNER_ALL, body);
    expectError(res, 409, "books_cutover_changed_concurrently");
    h.conforms("OfferAgainConflictError", res.body);
  });
});

/** Last: the start date and the batch stay for the rest of the file. */
describe("a tenant with a books start date (RTV-92)", () => {
  it("gets everything unmet in one 409, the wait in the read, and a 200 with the parts offered again", async () => {
    if (skip()) return;
    const a = h.env().admin;
    await a.query(`INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES (gen_random_uuid(), $1, '2026-05-01', $2)`, [
      TENANT_A,
      USER_OWNER_ALL,
    ]);
    const refused = await submit(TENANT_A, SES_OWNER_ALL, batch({ countedTransfers: [TENANT_B] }));
    expectError(refused, 409, "opening_preconditions_unmet");
    h.conforms("BooksCutoverConflictError", refused.body);
    const { unmet } = (refused.body as { error: { details: { unmet: string[] } } }).error.details;
    expect(unmet).toEqual(expect.arrayContaining(["opening_kinds_not_accepted", "erp_history_unknown", "transfers_on_the_way"]));
    const res = await h.get(read(TENANT_A), SES_ADMIN_ALL).expect(200);
    h.conforms("BooksCutover", res.body);
    expect(res.body).toMatchObject({ status: "not_started", wait: { waiting: true, startDate: "2026-05-01" } });

    const batchId = "0a000000-0000-7000-8000-0000009200b1";
    await a.query(
      `INSERT INTO books_cutover_batches (id, tenant_id, cutover_date, currency_code, stock_part_count, receivable_count, payable_count,
                                          journal_line_count, accountant_name, accountant_signed_on, accountant_file_sha256, submitted_by_user_id)
       VALUES ($1, $2, '2026-05-01', 'EGP', 0, 0, 0, 2, 'X', '2026-05-01', repeat('d', 64), $3)`,
      [batchId, TENANT_A, USER_OWNER_ALL],
    );
    await a.query(
      `WITH row AS (
         INSERT INTO erpnext_posting_status (id, tenant_id, kind, source_ref_id, source_system, external_id, payload_hash, status, rejection_category, rejection_message)
         VALUES (gen_random_uuid(), $1, 'opening_ledger', $2::uuid, 'retail-tower', 'opening_ledger:' || $2::text, repeat('d', 64), 'permanently_rejected', 'validation', 'books_not_empty: JV-1')
         RETURNING id)
       INSERT INTO books_cutover_parts (id, tenant_id, batch_id, kind, posting_status_id, part_index, body, payload_hash)
       SELECT gen_random_uuid(), $1, $2::uuid, 'opening_ledger', row.id, NULL, '{}', repeat('d', 64) FROM row`,
      [TENANT_A, batchId],
    );
    const failed = await h.get(read(TENANT_A), SES_OWNER_ALL).expect(200);
    h.conforms("BooksCutover", failed.body);
    expect(failed.body).toMatchObject({ status: "failed", failureCode: "books_not_empty" });
    const key = nextKey();
    const offer = (): request.Test => h.post(`${read(TENANT_A)}/parts/offer-again`, SES_OWNER_ALL, { expectedBatchId: batchId }).set("Idempotency-Key", key);
    const offered = await offer().expect(200);
    h.conforms("BooksCutover", offered.body);
    expect(offered.body).toMatchObject({ status: "submitted", failureCode: null });
    expect((await offer().expect(200)).headers["idempotent-replayed"]).toBe("true");
  });
});
