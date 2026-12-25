/**
 * RTV-87: the tenant's registrations that are active, or were within the last `seconds`. Evidence no older than that can
 * have come from any of them, so with exactly one there is no doubt which ERPNext site answered: a test site disabled a
 * minute ago still counts. Read on the CALLER's client in the tenant's context, at the clock of the read.
 */
import type { PoolClient } from "pg";

export async function countRecentConnectorRegistrations(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  seconds: number,
): Promise<number> {
  const r = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM connector_registration
      WHERE tenant_id = $1 AND (disabled_at IS NULL OR disabled_at >= clock_timestamp() - make_interval(secs => $2))`,
    [tenantId, seconds],
  );
  return r.rows[0]!.n;
}
