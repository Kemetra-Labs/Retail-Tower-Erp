/**
 * RTV-153 — the worker's read of each till's last stored heartbeat, owned by `device-health` (module-map.json).
 * SELECT only, on the CALLER's client.
 */
import type { PoolClient } from "pg";

export interface TillReport {
  readonly deviceId: string;
  /** Server clock at the last stored beat. */
  readonly reportedAt: Date;
  /** The till's own clock at that beat, when it sent one. */
  readonly tillClockAt: Date | null;
  /** Unsent sales at that beat; null when unknown (never 0). */
  readonly unsentSales: number | null;
  /** The oldest unsent sale's time, on the till's clock. */
  readonly oldestUnsentAt: Date | null;
}

export async function lastTillReports(client: Pick<PoolClient, "query">, tenantId: string): Promise<Map<string, TillReport>> {
  const r = await client.query<{
    device_id: string;
    last_seen_at: Date;
    source_clock_at: Date | null;
    sale_queue_pending: number | null;
    sale_queue_oldest_pending_at: Date | null;
  }>(
    `SELECT device_id, last_seen_at, source_clock_at, sale_queue_pending, sale_queue_oldest_pending_at
       FROM device_health WHERE tenant_id = $1`,
    [tenantId],
  );
  return new Map(
    r.rows.map((row) => [
      row.device_id,
      {
        deviceId: row.device_id,
        reportedAt: row.last_seen_at,
        tillClockAt: row.source_clock_at,
        unsentSales: row.sale_queue_pending,
        oldestUnsentAt: row.sale_queue_oldest_pending_at,
      },
    ]),
  );
}
