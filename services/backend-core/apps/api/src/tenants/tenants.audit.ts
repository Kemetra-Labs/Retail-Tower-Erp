/**
 * RTV-48: the audit rows of the tenant writes (FR-AUDIT-1), each written on the caller's client in
 * the same transaction as the change, so the change and its row commit or roll back together.
 *
 * Ids, codes and field names only (FR-AUDIT-3): a rename says that `name` changed, never the name.
 * The delete row is platform-scoped, because a deleted tenant's own audit list can no longer be
 * opened. Self-signup writes its own row (`signups/`) and does not come through here.
 */
import { UnauthorizedException } from "@nestjs/common";
import type { PoolClient } from "pg";

import { insertAuditRowInTransaction, insertPlatformAuditRowInTransaction } from "../audit";
import type { TenantRecord } from "./tenants.repository";

/** Who made the change, and in which request. */
interface TenantChangeActor {
  readonly actorUserId: string;
  readonly requestId: string | null;
}

const TARGET_TYPE = "tenant";

/**
 * The user an audit row of a tenant write names. `RolesGuard` lets no user-less token reach these
 * writes; one that did is refused rather than recorded without an actor.
 */
export function changeActor(principal: { readonly userId: string | null }, requestId: string | null): TenantChangeActor {
  if (!principal.userId) throw new UnauthorizedException("Unauthorized");
  return { actorUserId: principal.userId, requestId };
}

export async function auditTenantCreated(client: PoolClient, tenant: TenantRecord, by: TenantChangeActor): Promise<void> {
  await insertAuditRowInTransaction(client, {
    ...by,
    tenantId: tenant.id,
    storeId: null,
    action: "tenant.created",
    targetType: TARGET_TYPE,
    targetId: tenant.id,
    metadata: { slug: tenant.slug },
  });
}

/** Writes nothing when the request changed neither the name nor the status. */
export async function auditTenantUpdated(
  client: PoolClient,
  before: TenantRecord,
  after: TenantRecord,
  by: TenantChangeActor,
): Promise<void> {
  const statusChanged = before.status !== after.status;
  const changedFields = [
    ...(before.name !== after.name ? ["name"] : []),
    ...(statusChanged ? ["status"] : []),
  ];
  if (changedFields.length === 0) return;
  await insertAuditRowInTransaction(client, {
    ...by,
    tenantId: after.id,
    storeId: null,
    action: "tenant.updated",
    targetType: TARGET_TYPE,
    targetId: after.id,
    metadata: {
      changed_fields: changedFields,
      ...(statusChanged ? { status_before: before.status, status_after: after.status } : {}),
    },
  });
}

export async function auditTenantDeleted(client: PoolClient, tenant: TenantRecord, by: TenantChangeActor): Promise<void> {
  await insertPlatformAuditRowInTransaction(client, {
    ...by,
    action: "tenant.deleted",
    targetType: TARGET_TYPE,
    targetId: tenant.id,
    metadata: { slug: tenant.slug },
  });
}
