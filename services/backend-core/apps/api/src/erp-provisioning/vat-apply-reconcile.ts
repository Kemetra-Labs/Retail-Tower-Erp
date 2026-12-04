/**
 * RT-1694 — the `tenant.vat.apply` requests (provisioning-feed.yaml 1.3.0-draft, "VAT switch"): the owner's latest VAT
 * revision is carried to a site that already exists.
 *
 * A reconcile, not a trigger: for each tenant whose latest revision no request has carried, whose site is provisioned
 * (a succeeded `tenant.provision`, or a registration the provisioner adopted) and whose `tenant.provision` is not
 * open, it cancels the tenant's open `tenant.vat.apply` request (a newer revision wins) and creates one for the latest
 * revision, routed to the site's host. It runs before a pull, so a publish, a provision that succeeded with an older
 * revision, and a crash between the two all converge at the next pull, and nothing is lost.
 *
 * Runs in ONE platform-admin transaction (the 0109 insert and update policies), pointed at each tenant in turn for the
 * tenant-scoped reads (revisions, registrations) and the audit rows. Each tenant is re-checked under its revision
 * lock (`TenantVatSource.lock`, the publish's lock), so two pulls create one request, and the open-request unique
 * index (0157) is the backstop.
 *
 * Activation (compatibility gate): only when `RT_VAT_APPLY_ENABLED` is `true` on this deployment, which is switched on
 * only after a provisioner that handles the kind is deployed on the ERP host. Off by default: nothing is created and a
 * change to an existing site stays `pending`.
 */
import type { PoolClient } from "pg";

import { readProvisionerSiteBindings } from "../connector";
import { AUDIT, insertProvisioningAudit } from "./provisioning-audit";
import { deriveSiteName, SYSTEM_ACTOR_USER_ID, TEMPLATE_ID, TEMPLATE_VERSION } from "./provisioning.config";
import { pointAtTenant } from "./provisioner-context";
import {
  carriedVatRevisions,
  insertVatApplyRequest,
  lockOpenVatApply,
  readActiveTenantRequest,
  readSucceededTenantRequest,
  writeRequest,
} from "./provisioning-request.repository";
import type { TenantLatestRevision, TenantVatSource } from "./tenant-vat-source.port";

/** The deployment switch. Anything but the exact `true` is off. */
export function vatApplyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env["RT_VAT_APPLY_ENABLED"] ?? "").trim() === "true";
}

/** At most this many requests are created per reconcile; the rest wait for the next pull. */
const VAT_APPLY_RECONCILE_LIMIT = 20;

/** Where a `tenant.vat.apply` request goes: the site's registration and the one host that serves it. */
interface VatApplySite {
  readonly registrationId: string;
  readonly hostLabel: string;
}

/**
 * The site of a provisioned tenant, or null when it cannot be routed (no site, a host that was never recorded, a
 * disabled registration, or more than one adopted registration).
 */
async function resolveVatApplySite(client: PoolClient, tenantId: string): Promise<VatApplySite | null> {
  const bindings = await readProvisionerSiteBindings(client, tenantId);
  const provisioned = await readSucceededTenantRequest(client, tenantId);
  if (provisioned !== null) {
    const bound = bindings.find((b) => b.registrationId === provisioned.connectorRegistrationId);
    if (!bound || provisioned.provisionedHostLabel === null) return null;
    return { registrationId: bound.registrationId, hostLabel: provisioned.provisionedHostLabel };
  }
  const adopted = bindings.filter((b) => b.provisionerHostLabel !== null);
  if (adopted.length !== 1) return null;
  return { registrationId: adopted[0]!.registrationId, hostLabel: adopted[0]!.provisionerHostLabel! };
}

type Outcome = "created" | "skipped";

/**
 * When the replacement of an open request may be offered: after the later of the open request's live lease and its
 * own wait (a replacement that was itself waiting for an earlier cancelled lease passes that wait on), or now.
 */
function laterPending(open: { readonly leaseExpiresAt: Date | null; readonly notBefore: Date | null }, now: Date): Date | null {
  const pending = [open.leaseExpiresAt, open.notBefore].filter((d): d is Date => d !== null && d.getTime() > now.getTime());
  return pending.reduce<Date | null>((a, b) => (a === null || b.getTime() > a.getTime() ? b : a), null);
}

/** One tenant, under its revision lock. */
async function reconcileTenant(
  client: PoolClient,
  vat: TenantVatSource,
  candidate: TenantLatestRevision,
  input: { readonly now: Date; readonly environment: string },
): Promise<Outcome> {
  const tenantId = candidate.tenantId;
  await pointAtTenant(client, tenantId);
  await vat.lock(client, tenantId);
  const latest = await vat.latest(client, tenantId);
  if (latest.revisionId === null) return "skipped";
  if ((await carriedVatRevisions(client, [latest.revisionId])).size > 0) return "skipped";
  // An open tenant.provision carries the value itself; its succeeded result is compared at a later pull.
  if ((await readActiveTenantRequest(client, tenantId)) !== null) return "skipped";
  const site = await resolveVatApplySite(client, tenantId);
  if (site === null) return "skipped";

  const open = await lockOpenVatApply(client, tenantId);
  let notBefore: Date | null = null;
  if (open !== null) {
    notBefore = laterPending(open, input.now);
    await writeRequest(
      client,
      open,
      { status: "cancelled", lease: "clear", lastErrorClass: null, lastReason: "superseded by a newer VAT revision" },
      input.now,
      0,
    );
    await insertProvisioningAudit(client, {
      actorUserId: SYSTEM_ACTOR_USER_ID,
      tenantId,
      action: AUDIT.cancelled,
      targetType: "erp_provisioning_request",
      targetId: open.id,
      metadata: { kind: open.kind, reason: "superseded", vat_revision_id: open.vatRevisionId },
    });
  }
  const created = await insertVatApplyRequest(client, {
    tenantId,
    siteName: deriveSiteName(tenantId, input.environment),
    templateId: TEMPLATE_ID,
    templateVersion: TEMPLATE_VERSION,
    connectorRegistrationId: site.registrationId,
    routedHostLabel: site.hostLabel,
    vatRegistered: latest.vatRegistered,
    vatRevisionId: latest.revisionId,
    notBefore,
  });
  await insertProvisioningAudit(client, {
    actorUserId: SYSTEM_ACTOR_USER_ID,
    tenantId,
    action: AUDIT.requested,
    targetType: "erp_provisioning_request",
    targetId: created.id,
    metadata: {
      kind: created.kind,
      connector_registration_id: site.registrationId,
      routed_host_label: site.hostLabel,
      vat_revision_id: latest.revisionId,
      vat_registered: latest.vatRegistered,
    },
  });
  return "created";
}

/** Each tenant runs under its own savepoint, so one tenant's error rolls back only that tenant. */
const TENANT_SAVEPOINT = "vat_apply_tenant";

/**
 * Create the missing `tenant.vat.apply` requests. The caller opens the platform-admin transaction and checks the
 * deployment switch. Each tenant runs under a savepoint: an error for one tenant (a constraint, the 0157 backstop)
 * rolls back that tenant only, is reported to `onTenantError`, and the reconcile moves on, so one tenant can never
 * hold back the others at every pull. Returns the number created.
 */
export async function reconcileVatApply(
  client: PoolClient,
  vat: TenantVatSource,
  input: {
    readonly now: Date;
    readonly environment: string;
    readonly limit?: number;
    readonly onTenantError?: (tenantId: string, error: unknown) => void;
  },
): Promise<number> {
  const limit = input.limit ?? VAT_APPLY_RECONCILE_LIMIT;
  const latest = await vat.latestPerTenant(client);
  const carried = await carriedVatRevisions(client, latest.map((l) => l.revisionId));
  let created = 0;
  for (const candidate of latest) {
    if (created >= limit) break;
    if (carried.has(candidate.revisionId)) continue;
    await client.query(`SAVEPOINT ${TENANT_SAVEPOINT}`);
    try {
      const outcome = await reconcileTenant(client, vat, candidate, input);
      await client.query(`RELEASE SAVEPOINT ${TENANT_SAVEPOINT}`);
      if (outcome === "created") created += 1;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${TENANT_SAVEPOINT}`);
      input.onTenantError?.(candidate.tenantId, error);
    }
  }
  return created;
}
