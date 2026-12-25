/**
 * RT-1694 slice 2 — the tenant "VAT registered" switch over HTTP against real Postgres (Testcontainers, every
 * migration incl. 0156, the NOBYPASSRLS `app_test` pool), the real module graph (`TenantContextGuard`, `RolesGuard`,
 * `VatSettingOwnerGuard`, `MembershipRepository`) and the real `IdempotencyInterceptor` over a fake Redis. Only cookie
 * authentication is faked: a header names the session (the RT-192 / RT-387 pattern).
 *
 * `tenant-vat-setting.openapi.yaml` 1.1.0-draft, every operation:
 *   - the default (`false`, no revision) and the apply status (`not_provisioned` → `pending` → `applied`);
 *   - publish: owner only (`403 owner_required` for a tenant admin), the accountant confirmation, the concurrency
 *     token (409), an unchanged value (422), the idempotent replay, one `tenant_vat_setting.changed` row per revision
 *     and none on a refusal;
 *   - the newest-first revision page and its cursor;
 *   - isolation: another tenant's path, a store-staff member, no session are the non-disclosing 404 / 401;
 *   - every 2xx and error body validates against the contract schemas.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type request from "supertest";

import { TenantVatSettingModule } from "../../src/tenant-vat-setting/tenant-vat-setting.module";
import { idempotencyProviders } from "../_helpers/idempotency-providers";
import { scopedHttpHarness } from "../_helpers/scoped-http-harness";
import { ACTOR_A, STORE_A_X, TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import {
  auditRows,
  SES_ADMIN_ALL,
  SES_OWNER_B,
  SES_STAFF,
  seedPolicyFixture,
  USER_OWNER_ALL,
} from "../cash-variance-policy/__support__/policy-fixture";

const setting = (tenantId: string): string => `/api/v1/tenants/${tenantId}/vat-setting`;
const revisions = (tenantId: string): string => `${setting(tenantId)}/revisions`;
const CHANGED = "tenant_vat_setting.changed";
const PROVISION_ROW = "0a000000-0000-7000-8000-000016940001";

const h = scopedHttpHarness({
  label: "RT-1694 tenant-vat-setting",
  contractId: "tenant-vat-setting.openapi",
  module: TenantVatSettingModule,
  seed: seedPolicyFixture,
  providers: idempotencyProviders(),
});
const skip = (): boolean => h.skipped();

let keySeq = 0;
const nextKey = (): string => `rt1694-key-${String((keySeq += 1)).padStart(8, "0")}`;

function publish(tenantId: string, session: string | null, body: object, key: string | null = nextKey()): request.Test {
  const req = h.post(revisions(tenantId), session, body);
  return key === null ? req : req.set("Idempotency-Key", key);
}

const body = (expectedRevisionId: string | null, vatRegistered: boolean, extra: object = {}): object => ({
  expectedRevisionId,
  vatRegistered,
  reason: "Registered for VAT from January",
  accountantConfirmed: true,
  ...extra,
});

function expectError(res: request.Response, status: number, code: string): void {
  expect({ status: res.status, code: (res.body as { error?: { code?: string } }).error?.code }).toEqual({ status, code });
  h.conforms("Error", res.body);
}

async function revisionCount(): Promise<number> {
  const r = await h.env().admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM tenant_vat_setting_revisions WHERE tenant_id = $1`,
    [TENANT_A],
  );
  return Number(r.rows[0]?.n ?? 0);
}

let rev1 = "";
let rev2 = "";

describe("read before any revision", () => {
  it("is the default false with no revision, and not_provisioned without a site", async () => {
    if (skip()) return;
    const res = await h.get(setting(TENANT_A), SES_OWNER_ALL).expect(200);
    h.conforms("TenantVatSetting", res.body);
    expect(res.body).toEqual({
      tenantId: TENANT_A,
      vatRegistered: false,
      latestRevisionId: null,
      latestRevision: null,
      apply: { status: "not_provisioned", appliedAt: null, failureCode: null },
    });
  });

  it("is readable by a tenant admin; the revision page is empty", async () => {
    if (skip()) return;
    await h.get(setting(TENANT_A), SES_ADMIN_ALL).expect(200);
    const page = await h.get(revisions(TENANT_A), SES_ADMIN_ALL).expect(200);
    h.conforms("TenantVatSettingRevisionPage", page.body);
    expect(page.body).toEqual({ items: [], nextCursor: null });
  });

  it("is the non-disclosing 404 for another tenant's path and for a role outside the contract", async () => {
    if (skip()) return;
    expectError(await h.get(setting(TENANT_B), SES_OWNER_ALL), 404, "not_found");
    expectError(await h.get(setting(TENANT_A), SES_OWNER_B), 404, "not_found");
    expectError(await h.get(setting(TENANT_A), SES_STAFF), 404, "not_found");
    expectError(await h.get(revisions(TENANT_A), SES_STAFF), 404, "not_found");
  });

  it("is 400 for a malformed tenant id and 401 without a session", async () => {
    if (skip()) return;
    expectError(await h.get(setting("not-a-uuid"), SES_OWNER_ALL), 400, "validation_error");
    expect((await h.get(setting(TENANT_A), null)).status).toBe(401);
  });
});

describe("publish", () => {
  it("refuses a tenant admin with 403 owner_required and writes nothing", async () => {
    if (skip()) return;
    expectError(await publish(TENANT_A, SES_ADMIN_ALL, body(null, true)), 403, "owner_required");
    expect(await revisionCount()).toBe(0);
  });

  it("refuses a missing Idempotency-Key, a missing confirmation and an unknown key with 400", async () => {
    if (skip()) return;
    expect((await publish(TENANT_A, SES_OWNER_ALL, body(null, true), null)).status).toBe(400);
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(null, true, { accountantConfirmed: false })), 400, "validation_error");
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(null, true, { tenantId: TENANT_B })), 400, "validation_error");
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(null, true, { reason: "" })), 400, "validation_error");
    expect(await revisionCount()).toBe(0);
  });

  it("refuses the default value as unchanged (422)", async () => {
    if (skip()) return;
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(null, false)), 422, "vat_setting_unchanged");
  });

  it("publishes true for the owner, with its audit row; the replay answers the same body", async () => {
    if (skip()) return;
    const key = nextKey();
    const res = await publish(TENANT_A, SES_OWNER_ALL, body(null, true), key).expect(201);
    h.conforms("TenantVatSetting", res.body);
    const created = res.body as { vatRegistered: boolean; latestRevisionId: string; latestRevision: { createdByUserId: string }; apply: { status: string } };
    expect(created.vatRegistered).toBe(true);
    expect(created.latestRevision.createdByUserId).toBe(USER_OWNER_ALL);
    expect(created.apply.status).toBe("not_provisioned");
    rev1 = created.latestRevisionId;

    const replay = await publish(TENANT_A, SES_OWNER_ALL, body(null, true), key).expect(201);
    expect(replay.body).toEqual(res.body);
    expect(await revisionCount()).toBe(1);

    const rows = await auditRows(h.env().admin, CHANGED);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: USER_OWNER_ALL, tenant_id: TENANT_A, store_id: null, target_id: rev1 });
    expect(rows[0]?.metadata).toMatchObject({
      revision_id: rev1,
      old_vat_registered: false,
      new_vat_registered: true,
      reason: "Registered for VAT from January",
    });
  });

  it("refuses a stale expectedRevisionId (409) and the current value (422), with no audit row", async () => {
    if (skip()) return;
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(null, false)), 409, "vat_setting_changed_concurrently");
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(rev1, true)), 422, "vat_setting_unchanged");
    expect(await auditRows(h.env().admin, CHANGED)).toHaveLength(1);
  });

  it("publishes back to false on the latest revision", async () => {
    if (skip()) return;
    const res = await publish(TENANT_A, SES_OWNER_ALL, body(rev1, false)).expect(201);
    rev2 = (res.body as { latestRevisionId: string }).latestRevisionId;
    expect(rev2).not.toBe(rev1);
    expect((res.body as { vatRegistered: boolean }).vatRegistered).toBe(false);
  });

  it("never lets another tenant's owner publish here", async () => {
    if (skip()) return;
    expectError(await publish(TENANT_A, SES_OWNER_B, body(rev2, true)), 404, "not_found");
    expect(await revisionCount()).toBe(2);
  });
});

describe("revisions", () => {
  it("pages newest first with a cursor", async () => {
    if (skip()) return;
    const first = await h.get(revisions(TENANT_A), SES_OWNER_ALL, { page_size: 1 }).expect(200);
    h.conforms("TenantVatSettingRevisionPage", first.body);
    const p1 = first.body as { items: Array<{ revisionId: string }>; nextCursor: string | null };
    expect(p1.items.map((r) => r.revisionId)).toEqual([rev2]);
    expect(p1.nextCursor).not.toBeNull();
    const second = await h.get(revisions(TENANT_A), SES_OWNER_ALL, { page_size: 1, cursor: p1.nextCursor! }).expect(200);
    const p2 = second.body as { items: Array<{ revisionId: string }>; nextCursor: string | null };
    expect(p2.items.map((r) => r.revisionId)).toEqual([rev1]);
    expect(p2.nextCursor).toBeNull();
  });

  it("refuses a forged cursor with 400", async () => {
    if (skip()) return;
    expectError(await h.get(revisions(TENANT_A), SES_OWNER_ALL, { cursor: "bm90LWEtY3Vyc29y" }), 400, "validation_error");
  });
});

describe("apply status", () => {
  it("is applied once a tenant.provision that carried the latest revision succeeded", async () => {
    if (skip()) return;
    await h.env().admin.query(
      `INSERT INTO erp_provisioning_request
         (id, tenant_id, kind, status, terminal_at, site_name, template_id, template_version, vat_registered, vat_revision_id)
       VALUES ($1, $2, 'tenant.provision', 'succeeded', now(), 'rt1694-a', 'rt-retail-eg', 1, false, $3)`,
      [PROVISION_ROW, TENANT_A, rev2],
    );
    const res = await h.get(setting(TENANT_A), SES_OWNER_ALL).expect(200);
    h.conforms("TenantVatSetting", res.body);
    expect((res.body as { apply: { status: string; appliedAt: string | null } }).apply.status).toBe("applied");
  });

  it("is pending after a change to the provisioned site (no request carries it yet)", async () => {
    if (skip()) return;
    const res = await publish(TENANT_A, SES_OWNER_ALL, body(rev2, true)).expect(201);
    expect((res.body as { apply: unknown }).apply).toEqual({ status: "pending", appliedAt: null, failureCode: null });
  });
});

describe("RTV-133: while VAT per product is on", () => {
  const VAT_GATE = "RT_VAT_LINE_TREATMENT_ENABLED";
  const PRODUCT = "0a000000-0000-7000-8000-000001330001";
  const SALE = "0a000000-0000-7000-8000-000001330011";
  const CREDIT_SALE = "0a000000-0000-7000-8000-000001330012";
  type Readiness = {
    productsWithoutCategory: { undecided: number; otherRate: number };
    waitingSales: { total: number; needCategory: number; beforeBooksStart: number; creditHeld: number };
  };
  type Answer = { latestRevisionId: string; vatRegistered: boolean; lineTreatment?: Readiness };
  const read = async (): Promise<Answer> => {
    const res = await h.get(setting(TENANT_A), SES_OWNER_ALL).expect(200);
    h.conforms("TenantVatSetting", res.body);
    return res.body as Answer;
  };

  beforeAll(async () => {
    if (skip()) return;
    const a = h.env().admin;
    await a.query(`UPDATE tenant_products SET tax_category = 'standard' WHERE tenant_id = $1`, [TENANT_A]);
    await a.query(`UPDATE store_product_overrides SET tax_category = NULL WHERE tenant_id = $1`, [TENANT_A]);
    await a.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
       VALUES ($1, $2, 'RTV-133', 'unclassified', $3, $3)`,
      [PRODUCT, TENANT_A, ACTOR_A],
    );
    process.env[VAT_GATE] = "true";
  });
  afterAll(() => {
    delete process.env[VAT_GATE];
  });

  it("counts a product nobody decided, and refuses to turn VAT on with 409; turning it off is not refused", async () => {
    if (skip()) return;
    const before = await read();
    expect(before.vatRegistered).toBe(true);
    expect(before.lineTreatment!.productsWithoutCategory).toEqual({ undecided: 1, otherRate: 0 });
    const off = await publish(TENANT_A, SES_OWNER_ALL, body(before.latestRevisionId, false)).expect(201);
    h.conforms("TenantVatSetting", off.body);
    const count = await revisionCount();
    const on = await publish(TENANT_A, SES_OWNER_ALL, body((off.body as Answer).latestRevisionId, true));
    expectError(on, 409, "vat_products_without_category");
    expect(await revisionCount()).toBe(count);
  });

  it("a branch's own `other` blocks too, though the product itself is decided; a product no branch has active does not", async () => {
    if (skip()) return;
    const a = h.env().admin;
    await a.query(`UPDATE tenant_products SET tax_category = 'exempt' WHERE id = $1`, [PRODUCT]);
    await a.query(
      `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, tax_category, created_by, updated_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'other', $4, $4)`,
      [TENANT_A, STORE_A_X, PRODUCT, ACTOR_A],
    );
    const s = await read();
    expect(s.lineTreatment!.productsWithoutCategory).toEqual({ undecided: 0, otherRate: 1 });
    expectError(await publish(TENANT_A, SES_OWNER_ALL, body(s.latestRevisionId, true)), 409, "vat_products_without_category");
    // Switched off at the branch: it is not sold there.
    await a.query(`UPDATE store_product_overrides SET is_active = false WHERE product_id = $1`, [PRODUCT]);
    expect((await read()).lineTreatment!.productsWithoutCategory).toEqual({ undecided: 0, otherRate: 0 });
  });

  it("counts the sales still waiting and why, and they do not stop VAT from being turned on", async () => {
    if (skip()) return;
    const a = h.env().admin;
    const before = (await read()).lineTreatment!.waitingSales;
    await a.query(
      `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
                          source_system, external_id, payload_hash, created_by, responsibility_count)
       VALUES ($1, $2, $3, 'EGP', 10, '2026-01-10T10:00:00Z', '2026-01-10', 'pos-133', 'sale-133', repeat('c', 64), $4, 0),
              ($5, $2, $3, 'EGP', 10, '2026-02-01T10:00:00Z', '2026-02-01', 'pos-133', 'credit-133', repeat('d', 64), $4, 1)`,
      [SALE, TENANT_A, STORE_A_X, ACTOR_A, CREDIT_SALE],
    );
    await a.query(
      `INSERT INTO erpnext_posting_status
         (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
       SELECT gen_random_uuid(), $1, $2, s.id, 'sale_post', s.id, s.source_system, s.external_id, s.payload_hash, 'pending'
         FROM sales s WHERE s.id = ANY($3::uuid[])`,
      [TENANT_A, STORE_A_X, [SALE, CREDIT_SALE]],
    );
    const older = await a.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM erpnext_posting_status p JOIN sales s ON s.id = p.sale_id
        WHERE p.tenant_id = $1 AND p.kind = 'sale_post' AND p.status = 'pending' AND s.business_date < '2026-02-01'`,
      [TENANT_A],
    );
    await a.query(
      `INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id)
       VALUES (gen_random_uuid(), $1, '2026-02-01', $2)`,
      [TENANT_A, USER_OWNER_ALL],
    );
    const s = await read();
    expect(s.lineTreatment!.waitingSales).toEqual({
      total: before.total + 2,
      needCategory: before.needCategory + 2,
      creditHeld: before.creditHeld + 1,
      beforeBooksStart: older.rows[0]!.n,
    });
    const on = await publish(TENANT_A, SES_OWNER_ALL, body(s.latestRevisionId, true)).expect(201);
    h.conforms("TenantVatSetting", on.body);
    expect((on.body as Answer).vatRegistered).toBe(true);
  });

  it("off again: the answer has no `lineTreatment`", async () => {
    if (skip()) return;
    delete process.env[VAT_GATE];
    expect(await read()).not.toHaveProperty("lineTreatment");
  });
});
