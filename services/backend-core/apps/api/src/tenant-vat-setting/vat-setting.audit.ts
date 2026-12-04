/**
 * RT-1694: `tenant_vat_setting.changed`, one row per revision, written in the publish transaction (never by the async
 * `AuditEmitterInterceptor`), with the actor, the tenant, the old and new value, the reason and the revision id. Ids,
 * booleans and the short `reason` (documented "no PII") only.
 */
import type { PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../audit";
import type { StoredVatRevision } from "./vat-setting.repository";

export const VAT_SETTING_CHANGED_ACTION = "tenant_vat_setting.changed";
export const VAT_SETTING_REVISION_TARGET = "tenant_vat_setting_revision";

export interface VatSettingChangedAudit {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly oldValue: boolean;
  readonly revision: StoredVatRevision;
}

export async function insertVatSettingChangedAudit(client: PoolClient, audit: VatSettingChangedAudit): Promise<void> {
  const r = audit.revision;
  const metadata = {
    revision_id: r.id,
    old_vat_registered: audit.oldValue,
    new_vat_registered: r.vatRegistered,
    reason: r.reason,
    changed_at: r.createdAt.toISOString(),
  };
  await insertAuditRowInTransaction(client, {
    tenantId: audit.tenantId,
    actorUserId: audit.actorUserId,
    storeId: null,
    action: VAT_SETTING_CHANGED_ACTION,
    targetType: VAT_SETTING_REVISION_TARGET,
    targetId: r.id,
    requestId: audit.requestId,
    metadata,
  });
}
