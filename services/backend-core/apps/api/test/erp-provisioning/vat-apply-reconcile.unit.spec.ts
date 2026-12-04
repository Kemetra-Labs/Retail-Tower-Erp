/**
 * RT-1694 (PR review): one tenant's error never holds back the other tenants of a `tenant.vat.apply` reconcile.
 * Each tenant runs under its own savepoint: an error rolls back that tenant only, is reported with the tenant id, and
 * the reconcile moves on. The database behaviour of the reconcile is covered by `vat-apply.http.integration.spec.ts`.
 */
import type { PoolClient } from "pg";

import type { TenantVatSource } from "../../src/erp-provisioning/tenant-vat-source.port";
import { reconcileVatApply } from "../../src/erp-provisioning/vat-apply-reconcile";

const TENANT_1 = "0a000000-0000-7000-8000-000016940301";
const TENANT_2 = "0a000000-0000-7000-8000-000016940302";

function fakeClient(sql: string[]): PoolClient {
  return {
    query: (text: string) => {
      sql.push(text);
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as PoolClient;
}

describe("reconcileVatApply per-tenant savepoint", () => {
  it("rolls back a failing tenant only, reports it, and reconciles the next tenant", async () => {
    const sql: string[] = [];
    const reconciled: string[] = [];
    const failure = Object.assign(new Error("duplicate key"), { code: "23505" });
    const vat: TenantVatSource = {
      latestPerTenant: () =>
        Promise.resolve([
          { tenantId: TENANT_1, revisionId: "01900000-0000-7000-8000-000016940301", vatRegistered: true },
          { tenantId: TENANT_2, revisionId: "01900000-0000-7000-8000-000016940302", vatRegistered: false },
        ]),
      lock: (_client, tenantId) => (tenantId === TENANT_1 ? Promise.reject(failure) : Promise.resolve()),
      latest: (_client, tenantId) => {
        reconciled.push(tenantId);
        return Promise.resolve({ vatRegistered: false, revisionId: null }); // nothing to carry: skipped
      },
    };
    const errors: Array<[string, unknown]> = [];

    const created = await reconcileVatApply(fakeClient(sql), vat, {
      now: new Date(),
      environment: "dev",
      onTenantError: (tenantId, error) => errors.push([tenantId, error]),
    });

    expect(created).toBe(0);
    expect(errors).toEqual([[TENANT_1, failure]]);
    expect(reconciled).toEqual([TENANT_2]);
    expect(sql.filter((s) => /SAVEPOINT/.test(s))).toEqual([
      "SAVEPOINT vat_apply_tenant",
      "ROLLBACK TO SAVEPOINT vat_apply_tenant",
      "SAVEPOINT vat_apply_tenant",
      "RELEASE SAVEPOINT vat_apply_tenant",
    ]);
  });
});
