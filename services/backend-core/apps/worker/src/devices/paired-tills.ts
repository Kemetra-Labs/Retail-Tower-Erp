/**
 * RTV-153 — the worker's read of the tills that are still paired, owned by `devices` (module-map.json).
 * A revoked (unpaired) or retired till is absent. SELECT only, on the CALLER's client, and only the columns the
 * sync-failure alert role is granted (never a token hash).
 */
import type { PoolClient } from "pg";

export interface PairedTill {
  readonly deviceId: string;
  readonly storeId: string;
  readonly label: string | null;
  /** The till's last authenticated call of any kind; null when it never made one. */
  readonly lastSeenAt: Date | null;
}

export async function pairedTills(client: Pick<PoolClient, "query">, tenantId: string): Promise<PairedTill[]> {
  const r = await client.query<{ id: string; store_id: string; label: string | null; last_seen_at: Date | null }>(
    `SELECT id, store_id, label, last_seen_at FROM devices
      WHERE tenant_id = $1 AND revoked_at IS NULL AND retired_at IS NULL
      ORDER BY store_id, id`,
    [tenantId],
  );
  return r.rows.map((row) => ({ deviceId: row.id, storeId: row.store_id, label: row.label, lastSeenAt: row.last_seen_at }));
}
