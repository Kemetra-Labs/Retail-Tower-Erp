/**
 * RT-1694 activation — `tenant.vat.apply` over HTTP against real Postgres (Testcontainers, every migration incl.
 * 0156/0157, the NOBYPASSRLS `app_test` pool, the real module graph). provisioning-feed.yaml 1.3.0-draft "VAT switch":
 *   - the reconcile before a pull creates one request for a provisioned or adopted site whose latest revision no
 *     request carried, routed to the site's host, and none while the deployment switch is off or a tenant.provision
 *     is open;
 *   - the request is offered only to its host, with `erpnextSiteRef`, the VAT pair, no business name and no stores;
 *   - `claimed` → `erp_configured` → `verified` records `succeeded`; every other step, the credential call and a
 *     `succeeded` outcome are refused;
 *   - a newer revision cancels the open request and its replacement waits for the cancelled lease to end.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type request from "supertest";

import { idempotencyProviders } from "../_helpers/idempotency-providers";
import { scopedHttpHarness } from "../_helpers/scoped-http-harness";
import { TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { SES_PLATFORM, seedAccessFixture } from "../tenant-access-entitlement/__support__/access-fixture";
import { auditsOf, ProvisioningTestModule, requestsOf, resetProvisioning } from "./__support__/provisioning-fixture";

const h = scopedHttpHarness({
  label: "RT-1694 tenant.vat.apply",
  contractId: "provisioning-feed",
  module: ProvisioningTestModule,
  seed: seedAccessFixture,
  providers: idempotencyProviders(),
});
const skip = (): boolean => h.skipped();

const USER_OWNER_ALL = "0a000000-0000-7000-8000-0000019202a3";
const FEED = "/api/connector/v1/erpnext/provisioning/requests";
const CREDS = "/api/v1/platform/erp-provisioner-credentials";
const ADOPTED_REG = "0a000000-0000-7000-8000-000016940201";
const PROVISIONED_REG = "0a000000-0000-7000-8000-000016940202";
const PROVISION_ROW = "0a000000-0000-7000-8000-000016940203";
const REV_1 = "01900000-0000-7000-8000-000016940001";
const REV_2 = "01900000-0000-7000-8000-000016940002";
const REV_3 = "01900000-0000-7000-8000-000016940003";
const REV_B = "01900000-0000-7000-8000-000016940004";
const ADOPTED_REG_B = "0a000000-0000-7000-8000-000016940204";
const VAT_APPLY = "tenant.vat.apply";

interface Item {
  provisioningRequestId: string;
  kind: string;
  [k: string]: unknown;
}

const bearer = (req: request.Test, token: string): request.Test => req.set("Authorization", `Bearer ${token}`);

async function issueProvisioner(host: string): Promise<string> {
  const res = await h.post(CREDS, SES_PLATFORM, { hostLabel: host }).expect(201);
  return (res.body as { secret: string }).secret;
}

const ack = (tok: string, id: string, step: string, attempt: number): request.Test =>
  bearer(h.post(`${FEED}/${id}/steps`, null, { step, outcome: "done", attempt }), tok).set("Idempotency-Key", `${id}:${step}:${attempt}`);

async function pull(tok: string): Promise<Item[]> {
  const page = await bearer(h.get(FEED, null), tok).expect(200);
  h.conforms("ProvisioningRequestPage", page.body);
  return (page.body as { items: Item[] }).items;
}

async function seedAdoptedSite(host = "lab-03"): Promise<void> {
  await h.env().admin.query(
    `INSERT INTO connector_registration
       (id, tenant_id, display_name, erpnext_site_ref, environment, created_by, managed_by,
        provisioner_host_label, provisioner_host_binding, provisioner_host_binding_revision)
     VALUES ($1, $2, 'Hand-made site', 'hand-made-site', 'dev', $3, 'provisioner', $4, 'provisional', 1)`,
    [ADOPTED_REG, TENANT_A, USER_OWNER_ALL, host],
  );
}

async function publishRevision(id: string, vatRegistered: boolean, minutesAgo = 0): Promise<void> {
  await h.env().admin.query(
    `INSERT INTO tenant_vat_setting_revisions (id, tenant_id, vat_registered, reason, created_by_user_id, created_at)
     VALUES ($1, $2, $3, 'VAT registration changed', $4, now() - ($5 || ' minutes')::interval)`,
    [id, TENANT_A, vatRegistered, USER_OWNER_ALL, String(minutesAgo)],
  );
}

async function vatApplyRows(): Promise<Array<Record<string, unknown>>> {
  return (await requestsOf(h.env().admin)).filter((r) => r["kind"] === VAT_APPLY);
}

beforeEach(async () => {
  if (skip()) return;
  process.env["RT_VAT_APPLY_ENABLED"] = "true";
  await resetProvisioning(h.env().admin);
  await h.env().admin.query(`DELETE FROM tenant_vat_setting_revisions WHERE tenant_id = ANY($1::uuid[])`, [[TENANT_A, TENANT_B]]);
});

afterAll(() => {
  delete process.env["RT_VAT_APPLY_ENABLED"];
});

describe("creation (the reconcile before a pull)", () => {
  it("creates nothing while the deployment switch is off", async () => {
    if (skip()) return;
    delete process.env["RT_VAT_APPLY_ENABLED"];
    const tok = await issueProvisioner("lab-03");
    await seedAdoptedSite();
    await publishRevision(REV_1, true);
    expect(await pull(tok)).toEqual([]);
    expect(await vatApplyRows()).toHaveLength(0);
  });

  it("creates one request for an adopted site, routed to its host, offered with the site binding and the VAT pair", async () => {
    if (skip()) return;
    const tok = await issueProvisioner("lab-03");
    const other = await issueProvisioner("lab-04");
    await seedAdoptedSite();
    await publishRevision(REV_1, true);

    const items = await pull(tok);
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item).toMatchObject({
      kind: VAT_APPLY,
      tenantId: TENANT_A,
      erpnextSiteRef: "hand-made-site",
      vatRegistered: true,
      vatRevisionId: REV_1,
      connectorRegistrationId: ADOPTED_REG,
      stores: [],
    });
    expect(item).not.toHaveProperty("legalName");
    expect(await pull(tok)).toHaveLength(1); // a second pull creates no second request
    const rows = await vatApplyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ routed_host_label: "lab-03", status: "requested", vat_registered: true, vat_revision_id: REV_1 });
    expect((await auditsOf(h.env().admin, "erp.provisioning.requested")).map((a) => a["target_id"])).toContain(item.provisioningRequestId);

    // Another host never sees it, and its claim is the non-disclosing 404.
    expect(await pull(other)).toEqual([]);
    await ack(other, item.provisioningRequestId, "claimed", 1).expect(404);
  });

  it("waits for an open tenant.provision, then carries a revision the succeeded provision did not", async () => {
    if (skip()) return;
    const admin = h.env().admin;
    const tok = await issueProvisioner("lab-03");
    await admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by, managed_by)
       VALUES ($1, $2, 'ERP site (managed)', 'hand-made-site', 'dev', $3, 'provisioner')`,
      [PROVISIONED_REG, TENANT_A, USER_OWNER_ALL],
    );
    await publishRevision(REV_1, false, 2);
    await admin.query(
      `INSERT INTO erp_provisioning_request
         (id, tenant_id, kind, status, attempt, attempt_floor, lease_holder, lease_id, lease_expires_at, site_name,
          template_id, template_version, connector_registration_id, vat_registered, vat_revision_id)
       VALUES ($1, $2, 'tenant.provision', 'verifying', 1, 1, 'lab-03', gen_random_uuid(), now() + interval '10 minutes',
               $5, 'egypt-retail', 1, $3, false, $4)`,
      [PROVISION_ROW, TENANT_A, PROVISIONED_REG, REV_1, `t${TENANT_A.replace(/-/g, "").slice(0, 20)}-dev`],
    );
    await publishRevision(REV_2, true);
    await pull(tok);
    expect(await vatApplyRows()).toHaveLength(0);

    await admin.query(
      `UPDATE erp_provisioning_request
          SET status = 'succeeded', terminal_at = now(), lease_holder = NULL, lease_id = NULL, lease_expires_at = NULL,
              provisioned_host_label = 'lab-03'
        WHERE id = $1`,
      [PROVISION_ROW],
    );
    const items = await pull(tok);
    expect(items.map((i) => i.kind)).toEqual([VAT_APPLY]);
    expect(items[0]).toMatchObject({ connectorRegistrationId: PROVISIONED_REG, vatRegistered: true, vatRevisionId: REV_2 });
  });
});

describe("the sequence", () => {
  it("claimed, erp_configured, verified records succeeded; other steps, the credential and a succeeded outcome are refused", async () => {
    if (skip()) return;
    const tok = await issueProvisioner("lab-03");
    await seedAdoptedSite();
    await publishRevision(REV_1, true);
    const id = (await pull(tok))[0]!.provisioningRequestId;

    await ack(tok, id, "claimed", 1).expect(200);
    await ack(tok, id, "site_created", 2).expect(400);
    await bearer(h.post(`${FEED}/${id}/credential`, null, {}), tok).expect(404);
    await ack(tok, id, "verified", 3).expect(400);
    await ack(tok, id, "erp_configured", 4).expect(200);
    // The kind finishes on `verified`: a `succeeded` outcome is `409 lease_lost` and changes nothing.
    const succeeded = { outcome: "succeeded", result: { siteName: "hand-made-site", companyRef: "Example Co", templateVersion: 1, fiscalReadiness: "not_assessed", stores: [] } };
    const refused = await bearer(h.post(`${FEED}/${id}/outcome`, null, succeeded), tok).set("Idempotency-Key", `rt1694-outcome-${Date.now()}-pad`).expect(409);
    expect((refused.body as { error?: { code?: string } }).error?.code).toBe("lease_lost");
    expect((await vatApplyRows())[0]!["status"]).toBe("erp_configured");
    await ack(tok, id, "verified", 5).expect(200);

    const row = (await vatApplyRows())[0]!;
    expect(row).toMatchObject({ status: "succeeded", lease_id: null, lease_expires_at: null });
    expect(row["terminal_at"]).not.toBeNull();
    expect((await auditsOf(h.env().admin, "erp.provisioning.succeeded")).map((a) => a["target_id"])).toContain(id);
    expect(await pull(tok)).toEqual([]); // carried: nothing new
  });

  it("a newer revision cancels the open request; the replacement waits for the cancelled lease", async () => {
    if (skip()) return;
    const tok = await issueProvisioner("lab-03");
    await seedAdoptedSite();
    await publishRevision(REV_1, true, 1);
    const first = (await pull(tok))[0]!.provisioningRequestId;
    await ack(tok, first, "claimed", 1).expect(200);

    await publishRevision(REV_2, false);
    expect(await pull(tok)).toEqual([]); // the replacement is held until the cancelled lease ends
    const rows = await vatApplyRows();
    expect(rows.map((r) => [r["vat_revision_id"], r["status"]])).toEqual([
      [REV_1, "cancelled"],
      [REV_2, "requested"],
    ]);
    expect(rows[1]!["not_before"]).not.toBeNull();
    await ack(tok, first, "erp_configured", 2).expect(409);
    expect((await auditsOf(h.env().admin, "erp.provisioning.cancelled")).map((a) => a["target_id"])).toContain(first);

    await h.env().admin.query(`UPDATE erp_provisioning_request SET not_before = now() - interval '1 second' WHERE id = $1`, [rows[1]!["id"]]);
    const items = await pull(tok);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ vatRegistered: false, vatRevisionId: REV_2 });
  });

  it("a second supersession keeps the wait for the first cancelled lease", async () => {
    if (skip()) return;
    const tok = await issueProvisioner("lab-03");
    await seedAdoptedSite();
    await publishRevision(REV_1, true, 2);
    const first = (await pull(tok))[0]!.provisioningRequestId;
    await ack(tok, first, "claimed", 1).expect(200);
    await publishRevision(REV_2, false, 1);
    await pull(tok);
    await publishRevision(REV_3, true);
    expect(await pull(tok)).toEqual([]); // still held: the first lease is live
    const rows = await vatApplyRows();
    expect(rows.map((r) => [r["vat_revision_id"], r["status"]])).toEqual([
      [REV_1, "cancelled"],
      [REV_2, "cancelled"],
      [REV_3, "requested"],
    ]);
    expect(rows[2]!["not_before"]).toEqual(rows[1]!["not_before"]);
  });
});

describe("the deployment switch and the cursor", () => {
  it("an open request is withheld while the switch is off, and offered again once it is on", async () => {
    if (skip()) return;
    const tok = await issueProvisioner("lab-03");
    await seedAdoptedSite();
    await publishRevision(REV_1, true);
    expect(await pull(tok)).toHaveLength(1);
    delete process.env["RT_VAT_APPLY_ENABLED"];
    expect(await pull(tok)).toEqual([]);
    process.env["RT_VAT_APPLY_ENABLED"] = "true";
    expect(await pull(tok)).toHaveLength(1);
  });

  it("a withheld unbound request does not hold the cursor", async () => {
    if (skip()) return;
    const tok = await issueProvisioner("lab-03");
    const page = async (): Promise<{ items: Item[]; cursor: string }> =>
      (await bearer(h.get(FEED, null, { limit: 1 }), tok).expect(200)).body as { items: Item[]; cursor: string };
    const start = (await page()).cursor; // no request: the start cursor
    await seedAdoptedSite();
    await publishRevision(REV_1, true);
    expect((await page()).items).toHaveLength(1);
    await h.env().admin.query(`UPDATE connector_registration SET disabled_at = now() WHERE id = $1`, [ADOPTED_REG]);
    const withheld = await page();
    expect(withheld.items).toEqual([]);
    expect(withheld.cursor).not.toBe(start); // the cursor moved past the withheld row
  });

  it("a pull reads past a page of withheld requests to the next offerable one", async () => {
    if (skip()) return;
    const admin = h.env().admin;
    const tok = await issueProvisioner("lab-03");
    await seedAdoptedSite();
    await publishRevision(REV_1, true);
    expect(await pull(tok)).toHaveLength(1);
    await admin.query(`UPDATE connector_registration SET disabled_at = now() WHERE id = $1`, [ADOPTED_REG]);
    await admin.query(
      `INSERT INTO connector_registration
         (id, tenant_id, display_name, erpnext_site_ref, environment, created_by, managed_by,
          provisioner_host_label, provisioner_host_binding, provisioner_host_binding_revision)
       VALUES ($1, $2, 'Hand-made site', 'manual-site', 'dev', $3, 'provisioner', 'lab-03', 'provisional', 1)`,
      [ADOPTED_REG_B, TENANT_B, USER_OWNER_ALL],
    );
    await admin.query(
      `INSERT INTO tenant_vat_setting_revisions (id, tenant_id, vat_registered, reason, created_by_user_id)
       VALUES ($1, $2, true, 'VAT registration changed', $3)`,
      [REV_B, TENANT_B, USER_OWNER_ALL],
    );
    // One row per page: the first is the withheld request of the disabled site, the next is offerable.
    const res = await bearer(h.get(FEED, null, { limit: 1 }), tok).expect(200);
    expect((res.body as { items: Item[] }).items).toMatchObject([{ kind: VAT_APPLY, tenantId: TENANT_B, vatRevisionId: REV_B }]);
  });
});
