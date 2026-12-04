/**
 * RT-1694 slice 2 — the tenant "VAT registered" switch over HTTP against real Postgres (Testcontainers, every
 * migration incl. 0156, the NOBYPASSRLS `app_test` pool), the real module graph (`TenantContextGuard`, `RolesGuard`,
 * `VatSettingOwnerGuard`, `MembershipRepository`) and the real `IdempotencyInterceptor` over a fake Redis. Only cookie
 * authentication is faked: a header names the session (the RT-192 / RT-387 pattern).
 *
 * `tenant-vat-setting.openapi.yaml` 1.0.0-draft, every operation:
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
import { TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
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
