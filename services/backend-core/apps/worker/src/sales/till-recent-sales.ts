/**
 * RTV-153 — whether a till sent a sale recently, owned by `sales` (module-map.json). SELECT only, on the CALLER's client.
 */
import type { PoolClient } from "pg";

/** The tills of `tills` with a sale that occurred after their own `since` and no later than their own `until`. */
export async function tillsWithSaleSince(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  tills: readonly { readonly deviceId: string; readonly since: Date; readonly until: Date }[],
): Promise<Set<string>> {
  if (tills.length === 0) return new Set();
  const r = await client.query<{ device_id: string }>(
    `SELECT t.device_id
       FROM unnest($2::uuid[], $3::timestamptz[], $4::timestamptz[]) AS t(device_id, since, until)
      WHERE EXISTS (SELECT 1 FROM sales sa
                     WHERE sa.tenant_id = $1 AND sa.device_id = t.device_id AND sa.occurred_at > t.since
                       AND sa.occurred_at <= t.until)`,
    [tenantId, tills.map((t) => t.deviceId), tills.map((t) => t.since), tills.map((t) => t.until)],
  );
  return new Set(r.rows.map((row) => row.device_id));
}
