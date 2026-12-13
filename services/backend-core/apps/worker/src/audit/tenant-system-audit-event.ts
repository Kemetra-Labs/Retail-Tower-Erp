/**
 * RT-1551 — a tenant-level system audit row (no store, actor label `system`), written by `audit` (module-map.json:
 * `audit_events`). Moved from `catalog-import/import-retention.repository.ts` (RT-1503); the statement is unchanged:
 * no `ON CONFLICT`, so a second write with the same id fails as it did before.
 *
 * It runs on the CALLER's client, so the caller's transaction and tenant GUC stay in force.
 */
import type { PoolClient } from "pg";

export interface TenantSystemAuditEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  /** Already serialised JSON text (the caller's key order is kept). */
  readonly metadataJson: string;
}

const INSERT_TENANT_SYSTEM_AUDIT_SQL = `
INSERT INTO audit_events
  (id, actor_user_id, actor_label, tenant_id, store_id, action, target_type, target_id, request_id, metadata)
VALUES ($1, NULL, 'system', $2, NULL, $3, $4, $5, NULL, $6::jsonb)
`;

export async function insertTenantSystemAuditEvent(
  client: Pick<PoolClient, "query">,
  row: TenantSystemAuditEvent,
): Promise<void> {
  await client.query(INSERT_TENANT_SYSTEM_AUDIT_SQL, [
    row.id,
    row.tenantId,
    row.action,
    row.targetType,
    row.targetId,
    row.metadataJson,
  ]);
}
