/**
 * RT-1484 — a read-only lookup of the tenant's devices for other modules, on the caller's client
 * inside its tenant transaction (RLS). The devices module owns `devices` (RT-1453), so Pricing asks
 * here how many active devices a Store has (the Impact Preview's `devices`, spec 042 §6).
 */
import type { PoolClient } from "pg";

/** Active (not retired) devices per Store of `storeIds`; a Store with none is absent. */
export async function activeDeviceCountsByStore(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeIds: readonly string[],
): Promise<Map<string, number>> {
  if (storeIds.length === 0) return new Map();
  const r = await client.query<{ store_id: string; n: number }>(
    `SELECT store_id::text AS store_id, count(*)::int AS n
       FROM devices
      WHERE tenant_id = $1::uuid AND store_id = ANY($2::uuid[]) AND retired_at IS NULL
      GROUP BY store_id`,
    [tenantId, storeIds],
  );
  return new Map(r.rows.map((row) => [row.store_id, row.n]));
}

/**
 * RTV-145: whether a till of the store (retired and revoked ones included) was last heard from on or
 * after the start of `from` and before the start of `to`, both dates in the store's timezone: its
 * sales since then may still be unsent. A till heard on the last day is not flagged, or every till
 * switched off overnight would raise the warning every morning.
 */
export async function tillSilentSince(
  client: Pick<PoolClient, "query">,
  input: { tenantId: string; storeId: string; from: string; to: string; timezone: string },
): Promise<boolean> {
  const r = await client.query<{ silent: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM devices
        WHERE tenant_id = $1::uuid AND store_id = $2::uuid
          AND last_seen_at >= ($3::date)::timestamp AT TIME ZONE $5::text
          AND last_seen_at < ($4::date)::timestamp AT TIME ZONE $5::text
     ) AS silent`,
    [input.tenantId, input.storeId, input.from, input.to, input.timezone],
  );
  return r.rows[0]!.silent;
}

/**
 * RTV-21: the Devices a pricing cutover waits for: not revoked, not retired, not expired at the
 * database's clock, so one that can still sign in and sell.
 */
export async function activeDeviceIds(client: Pick<PoolClient, "query">, tenantId: string): Promise<string[]> {
  const r = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM devices
      WHERE tenant_id = $1::uuid AND revoked_at IS NULL AND retired_at IS NULL AND expires_at > clock_timestamp()
      ORDER BY id`,
    [tenantId],
  );
  return r.rows.map((x) => x.id);
}

/** RTV-20: the store's tills that can still work (not retired, not revoked), for Pricing Health. */
export async function storeTills(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeId: string,
): Promise<Array<{ id: string; label: string | null }>> {
  const r = await client.query<{ id: string; label: string | null }>(
    `SELECT id::text AS id, label
       FROM devices
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND retired_at IS NULL AND revoked_at IS NULL
      ORDER BY created_at, id`,
    [tenantId, storeId],
  );
  return r.rows;
}
