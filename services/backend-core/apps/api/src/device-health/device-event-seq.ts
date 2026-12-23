/**
 * RT-1636 (RT-1491 slice C, Gaps 1 and 3): the per-device event sequence ledger
 * (`device_event_seqs`, migration 0148), a public port of `device-health`.
 *
 * The POS stamps every stock-affecting event (sale, void, return) with a strictly
 * increasing `deviceSeq`. Once Backend-Core has SETTLED that event (stored it,
 * replayed it, or refused it with a final business answer), the route records
 * the seq here; a quarantine upload records the number of a refused sale the
 * route never saw (RTV-51). The heartbeat reports the till's window (`pairing_floor`,
 * `last_issued`), and the Count Cut barrier requires every seq in that window to
 * be recorded: a missing one is an event the server never settled.
 *
 * Both functions run on the caller's client, so its tenant context (RLS) and
 * transaction stay in force.
 */
import type { PoolClient } from "pg";

export type DeviceEventKind = "sale" | "void" | "return";

export interface DeviceEventSeqInput {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly deviceSeq: number;
  readonly kind: DeviceEventKind;
}

/**
 * Record one settled event's seq. Idempotent: a replay or a duplicate is
 * `ON CONFLICT DO NOTHING` and returns `duplicate`, so it never advances or
 * corrupts the coverage. The first recorded kind wins.
 */
export async function recordDeviceEventSeq(
  client: PoolClient,
  input: DeviceEventSeqInput,
): Promise<"recorded" | "duplicate"> {
  const res = await client.query(
    `INSERT INTO device_event_seqs (tenant_id, device_id, device_seq, event_kind)
     VALUES ($1::uuid, $2::uuid, $3::bigint, $4::text)
     ON CONFLICT (device_id, device_seq) DO NOTHING`,
    [input.tenantId, input.deviceId, input.deviceSeq, input.kind],
  );
  return res.rowCount === 1 ? "recorded" : "duplicate";
}

interface DeviceSeqWindow {
  readonly deviceId: string;
  /** Exclusive lower bound: the till's counter when the window began. */
  readonly floor: number;
  /** Inclusive upper bound: the highest seq the till has issued. */
  readonly lastIssued: number;
}

/**
 * For each window, how many seqs in (floor, lastIssued] are recorded for that
 * device. The window is complete (no gap) when the count equals
 * `lastIssued - floor`. One query; an empty window reads 0 without a lookup.
 */
export async function countRecordedDeviceSeqs(
  client: PoolClient,
  windows: readonly DeviceSeqWindow[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const open = windows.filter((w) => w.lastIssued > w.floor);
  for (const w of windows) out.set(w.deviceId, 0);
  if (open.length === 0) return out;
  const res = await client.query<{ device_id: string; recorded: string }>(
    `SELECT w.device_id, count(s.device_seq)::text AS recorded
       FROM unnest($1::uuid[], $2::bigint[], $3::bigint[]) AS w(device_id, floor, last_issued)
       LEFT JOIN device_event_seqs s
         ON s.device_id = w.device_id
        AND s.device_seq > w.floor
        AND s.device_seq <= w.last_issued
      GROUP BY w.device_id`,
    [open.map((w) => w.deviceId), open.map((w) => w.floor), open.map((w) => w.lastIssued)],
  );
  for (const r of res.rows) out.set(r.device_id, Number(r.recorded));
  return out;
}
