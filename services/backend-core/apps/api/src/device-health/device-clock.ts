/**
 * RTV-37 — how far each till's clock is from the server's, from its latest report: `last_seen_at` (server) minus
 * `source_clock_at` (till), in milliseconds. A till that reported no clock is left out. Only the latest report is kept, so
 * an error the till has corrected since is not visible here.
 */
import type { PoolClient } from "pg";

export async function readDeviceClocks(
  client: PoolClient,
  deviceIds: readonly string[],
): Promise<Map<string, { readonly offsetMs: number; readonly reportedAt: Date }>> {
  if (deviceIds.length === 0) return new Map();
  const r = await client.query<{ device_id: string; last_seen_at: Date; source_clock_at: Date }>(
    `SELECT device_id, last_seen_at, source_clock_at
       FROM device_health
      WHERE device_id = ANY($1::uuid[]) AND last_seen_at IS NOT NULL AND source_clock_at IS NOT NULL`,
    [[...new Set(deviceIds)]],
  );
  return new Map(r.rows.map((d) => [
      d.device_id,
      { offsetMs: d.last_seen_at.getTime() - d.source_clock_at.getTime(), reportedAt: d.last_seen_at },
    ]));
}
