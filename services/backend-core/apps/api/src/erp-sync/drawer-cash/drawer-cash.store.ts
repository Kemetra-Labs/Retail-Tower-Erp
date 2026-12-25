/** RTV-111: the tenant's drawer cash posting switch (`tenant_drawer_cash_settings`, migration 0187). No row reads off. */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

export interface DrawerCashSwitch {
  readonly enabled: boolean;
  readonly changedAt: Date;
  readonly changedByUserId: string;
}

interface SwitchRow {
  readonly posting_enabled: boolean;
  readonly posting_changed_at: Date;
  readonly posting_changed_by: string;
}

const COLUMNS = "posting_enabled, posting_changed_at, posting_changed_by";

const toSwitch = (row: SwitchRow): DrawerCashSwitch => ({
  enabled: row.posting_enabled,
  changedAt: row.posting_changed_at,
  changedByUserId: row.posting_changed_by,
});

export async function readDrawerCashSwitch(client: Queryable, tenantId: string): Promise<DrawerCashSwitch | null> {
  const r = await client.query<SwitchRow>(
    `SELECT ${COLUMNS} FROM tenant_drawer_cash_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return r.rows[0] ? toSwitch(r.rows[0]) : null;
}

export async function writeDrawerCashSwitch(
  client: Queryable,
  next: { readonly tenantId: string; readonly enabled: boolean; readonly userId: string },
): Promise<DrawerCashSwitch> {
  const r = await client.query<SwitchRow>(
    `INSERT INTO tenant_drawer_cash_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET posting_enabled = EXCLUDED.posting_enabled,
           posting_changed_at = EXCLUDED.posting_changed_at,
           posting_changed_by = EXCLUDED.posting_changed_by
     RETURNING ${COLUMNS}`,
    [next.tenantId, next.enabled, next.userId],
  );
  return toSwitch(r.rows[0]!);
}
