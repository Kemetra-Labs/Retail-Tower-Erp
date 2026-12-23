/**
 * Count barrier — Jira RT-1420 (RT-292 Gate 6, decisions 824-826), as
 * decided by the captain from a read-only survey of `main` (2026-11-16).
 *
 * RTV-37 (decision 2026-12-23): it guards the SUBMIT, not the cut, and proves everything up to the LAST COUNT. At the cut
 * no till can have reported after it yet, so a store with a live till could almost never start a count. And a sale made
 * between the cut and a count matters just as much as one made before the cut.
 *
 * The submit is allowed only when EVERY device of the store that is not revoked,
 * retired or expired (read from `devices`, never from `device_health`) shows
 * all of:
 *   - a `device_health` row;
 *   - `last_seen_at` (server clock) at least `REPORT_MARGIN_MS` after the last count;
 *   - `sale_queue_pending`, `sale_queue_dead_letter` and `sale_queue_held` all
 *     non-NULL and all 0 (migration 0090, RT-1312; not in the Drizzle schema);
 *   - `void_queue_pending`, `void_queue_held`, `return_queue_pending` and
 *     `return_queue_held` all non-NULL and all 0 (migration 0146, RT-1635): a
 *     void or a return the till has not settled with Backend-Core moves stock
 *     when it lands, exactly like an unsent sale;
 *   - (RT-1636, migration 0148) a reported device sequence window
 *     (`device_seq_floor`, `device_seq_last_issued`, from the same beat), and
 *     every seq in (floor, last_issued] recorded in `device_event_seqs`: a
 *     missing seq is an event Backend-Core never settled. No window reported is
 *     `queue_unknown`; a gap is `queue_pending` (the existing reason codes, so
 *     the contract change stays additive);
 * and (RTV-33) NO sale of the store is `open` in the sale quarantine: once a till has uploaded a refused or held sale it
 * leaves it out of its counts, so only Backend-Core knows the goods may have left without a stock effect. The device that uploaded
 * it is named (`queue_pending`), also when it is revoked, retired or expired by now;
 * and EVERY mapped warehouse of the store (an active `stock` mapping, the ones the
 * import runs on) has a completed `erp_stock_import_runs` run that read every ERP row created up to the last count
 * (`importedUntil`). No other signal is used.
 *
 * RESIDUAL GAP (accepted in RT-1636): a paired, authenticated till could still
 * under-report `last_issued`. Everything it did report is checked by the server.
 */
import type { PoolClient } from 'pg';

import { countRecordedDeviceSeqs } from '../../device-health';
import type { InventoryOpenQuarantine } from '../count-open-quarantine.port';

export interface BarrierDevice {
  readonly deviceId: string;
  readonly hasHealthRow: boolean;
  readonly lastSeenAt: Date | null;
  /** RTV-37: the report carried the till's own clock; without it no later sale of this till can be ordered. */
  readonly clockReported: boolean;
  readonly pending: number | null;
  readonly deadLetter: number | null;
  readonly held: number | null;
  /** RT-1635: the till's unsettled voids and returns; null = not reported (unknown). */
  readonly voidPending: number | null;
  readonly voidHeld: number | null;
  readonly returnPending: number | null;
  readonly returnHeld: number | null;
  /** RT-1636: the till's sequence window from its last stored beat; both null = not reported. */
  readonly seqFloor: number | null;
  readonly seqLastIssued: number | null;
  /** RT-1636: how many seqs in (seqFloor, seqLastIssued] Backend-Core recorded; null when no window. */
  readonly seqRecorded: number | null;
}

/** RT-1636: true when the till reported no sequence window (an older POS). */
export function seqUnknown(d: BarrierDevice): boolean {
  return d.seqFloor === null || d.seqLastIssued === null || d.seqRecorded === null;
}

/** RT-1636: how many issued seqs Backend-Core has not recorded (0 = no gap). Call only when known. */
function seqMissing(d: BarrierDevice): number {
  return (d.seqLastIssued ?? 0) - (d.seqFloor ?? 0) - (d.seqRecorded ?? 0);
}

/** The till's queue counters the barrier needs, in one list: sales, voids, returns. */
function queueCounts(d: BarrierDevice): ReadonlyArray<number | null> {
  return [d.pending, d.deadLetter, d.held, d.voidPending, d.voidHeld, d.returnPending, d.returnHeld];
}

/**
 * RTV-54: the till itself reports a sale, void or return Backend-Core has not settled: a queue above zero, or an issued
 * sequence number never recorded. What the till did not report is not a yes here (the cut asks more: `deviceReason`).
 */
export function reportsUnsettledEvents(d: BarrierDevice): boolean {
  return queueCounts(d).some((n) => n !== null && n > 0) || (!seqUnknown(d) && seqMissing(d) > 0);
}

export interface BarrierWarehouse {
  readonly warehouseMapId: string;
  readonly erpnextWarehouseRef: string;
  /**
   * RTV-37: every ERP row created up to this instant is imported; null = no completed run. A run does not read the rows of
   * its last `settle_seconds`, so this is the latest `started_at - settle_seconds`, never the run's end.
   */
  readonly importedUntil: Date | null;
}

type DeviceBlockReason =
  'no_heartbeat' | 'stale_heartbeat' | 'queue_unknown' | 'queue_pending';
type WarehouseBlockReason = 'import_not_past_cut';

export interface BarrierVerdict {
  readonly allowed: boolean;
  readonly devices: ReadonlyArray<{
    readonly deviceId: string;
    readonly reason: DeviceBlockReason;
  }>;
  readonly warehouses: ReadonlyArray<{
    readonly warehouseRef: string;
    readonly reason: WarehouseBlockReason;
  }>;
}

/**
 * RTV-37: a till reads its queues a little before the server stamps its report, so the report must come this long after
 * the last count to speak for it.
 */
const REPORT_MARGIN_MS = 60_000;

/** The first reason a device blocks the submit, or null when it is drained and current. */
function deviceReason(lastCountAt: Date, d: BarrierDevice): DeviceBlockReason | null {
  if (!d.hasHealthRow || d.lastSeenAt === null) return 'no_heartbeat';
  if (d.lastSeenAt.getTime() < lastCountAt.getTime() + REPORT_MARGIN_MS) return 'stale_heartbeat';
  const counts = queueCounts(d);
  if (counts.some((n) => n === null) || seqUnknown(d) || !d.clockReported) return 'queue_unknown';
  if (counts.some((n) => n !== 0) || seqMissing(d) > 0) return 'queue_pending';
  return null;
}

/**
 * PURE: decide the barrier from what the database reported. `quarantineDeviceIds` are the devices with an open
 * quarantined sale (RTV-33); a device already blocked keeps its first reason, so each device is named once.
 */
export function evaluateBarrier(
  lastCountAt: Date,
  devices: readonly BarrierDevice[],
  warehouses: readonly BarrierWarehouse[],
  quarantineDeviceIds: readonly string[],
): BarrierVerdict {
  const blockedByReport = devices.flatMap((d) => {
    const reason = deviceReason(lastCountAt, d);
    return reason === null ? [] : [{ deviceId: d.deviceId, reason }];
  });
  const reported = new Set(blockedByReport.map((d) => d.deviceId));
  const blockedDevices = [
    ...blockedByReport,
    ...quarantineDeviceIds
      .filter((deviceId) => !reported.has(deviceId))
      .map((deviceId) => ({ deviceId, reason: 'queue_pending' as const })),
  ];
  const blockedWarehouses = warehouses
    .filter(
      (w) =>
        w.importedUntil === null || w.importedUntil.getTime() < lastCountAt.getTime(),
    )
    .map((w) => ({ warehouseRef: w.erpnextWarehouseRef, reason: 'import_not_past_cut' as const }));
  return {
    allowed: blockedDevices.length === 0 && blockedWarehouses.length === 0,
    devices: blockedDevices,
    warehouses: blockedWarehouses,
  };
}

interface DeviceRow {
  device_id: string;
  has_health: boolean;
  last_seen_at: Date | null;
  clock_reported: boolean;
  pending: number | null;
  dead_letter: number | null;
  held: number | null;
  void_pending: number | null;
  void_held: number | null;
  return_pending: number | null;
  return_held: number | null;
  seq_floor: string | null;
  seq_last_issued: string | null;
}

export interface BarrierInputs {
  readonly devices: readonly BarrierDevice[];
  readonly warehouses: readonly BarrierWarehouse[];
}

/**
 * Read the barrier's inputs for one store on the tenant-context client.
 *
 * RTV-33: the quarantine is read AFTER the heartbeats, never before. The till stops counting a sale only in a beat sent
 * after its upload committed, and every statement here sees the latest commits (READ COMMITTED), so a beat that no longer
 * counts the sale implies the item is visible to the later read. The other order could miss both.
 */
export async function readBarrier(
  client: PoolClient,
  store: { readonly tenantId: string; readonly storeId: string },
  lastCountAt: Date,
  quarantine: InventoryOpenQuarantine,
): Promise<BarrierVerdict> {
  const inputs = await readBarrierInputs(client, store.storeId);
  const quarantineDeviceIds = await quarantine.devicesWithOpenItems(client, store.tenantId, store.storeId);
  return evaluateBarrier(lastCountAt, inputs.devices, inputs.warehouses, quarantineDeviceIds);
}

/** The devices and mapped warehouses a store's barrier is decided from (RT-1423 readiness reads them too). */
export async function readBarrierInputs(client: PoolClient, storeId: string): Promise<BarrierInputs> {
  const devices = await client.query<DeviceRow>(
    `SELECT d.id AS device_id,
            (h.device_id IS NOT NULL) AS has_health,
            h.last_seen_at,
            (h.source_clock_at IS NOT NULL) AS clock_reported,
            h.sale_queue_pending     AS pending,
            h.sale_queue_dead_letter AS dead_letter,
            h.sale_queue_held        AS held,
            h.void_queue_pending     AS void_pending,
            h.void_queue_held        AS void_held,
            h.return_queue_pending   AS return_pending,
            h.return_queue_held      AS return_held,
            h.device_seq_floor       AS seq_floor,
            h.device_seq_last_issued AS seq_last_issued
       FROM devices d
       LEFT JOIN device_health h ON h.device_id = d.id
      WHERE d.store_id = $1
        AND d.revoked_at IS NULL
        AND d.retired_at IS NULL
        AND d.expires_at > now()
      ORDER BY d.id`,
    [storeId],
  );
  const warehouses = await client.query<{ id: string; ref: string; imported_until: Date | null }>(
    `SELECT m.id, m.erpnext_warehouse_ref AS ref,
            (SELECT max(r.started_at - make_interval(secs => r.settle_seconds))
               FROM erp_stock_import_runs r
              WHERE r.warehouse_map_id = m.id AND r.status = 'completed' AND r.ended_at IS NOT NULL) AS imported_until
       FROM erpnext_warehouse_map m
      WHERE m.store_id = $1 AND m.purpose = 'stock' AND m.retired_at IS NULL
      ORDER BY m.id`,
    [storeId],
  );
  // RT-1636: BIGINT reads as a string; the DB CHECK bounds it to the safe-integer range.
  const windows = devices.rows.flatMap((r) =>
    r.seq_floor === null || r.seq_last_issued === null
      ? []
      : [{ deviceId: r.device_id, floor: Number(r.seq_floor), lastIssued: Number(r.seq_last_issued) }],
  );
  const recorded = await countRecordedDeviceSeqs(client, windows);
  return {
    devices: devices.rows.map((r) => ({
      deviceId: r.device_id,
      hasHealthRow: r.has_health,
      lastSeenAt: r.last_seen_at,
      clockReported: r.clock_reported,
      pending: r.pending,
      deadLetter: r.dead_letter,
      held: r.held,
      voidPending: r.void_pending,
      voidHeld: r.void_held,
      returnPending: r.return_pending,
      returnHeld: r.return_held,
      seqFloor: r.seq_floor === null ? null : Number(r.seq_floor),
      seqLastIssued: r.seq_last_issued === null ? null : Number(r.seq_last_issued),
      seqRecorded: recorded.get(r.device_id) ?? null,
    })),
    warehouses: warehouses.rows.map((r) => ({
      warehouseMapId: r.id,
      erpnextWarehouseRef: r.ref,
      importedUntil: r.imported_until,
    })),
  };
}
