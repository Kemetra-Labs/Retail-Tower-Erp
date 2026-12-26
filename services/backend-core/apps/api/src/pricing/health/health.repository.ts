/**
 * RTV-20 B5 — the reads behind Pricing Health (0121 revisions, 0163 device state and clock incidents),
 * on the caller's client in its tenant transaction, with an explicit `tenant_id` predicate everywhere.
 */
import type { PoolClient } from "pg";

import { earliestActivations } from "../change-sets/price-change-set-publication-status";

import { ROLLED_BACK_SHOWN_DAYS, type DeviceFacts } from "./device-health";

export interface StoreRevisions {
  readonly headRevision: number | null;
  readonly criticalRevision: number | null;
}

export async function storeRevisions(client: PoolClient, tenantId: string, storeId: string): Promise<StoreRevisions> {
  const r = await client.query<{ head: string | null; critical: string | null }>(
    `SELECT (SELECT revision_no::text FROM pricing_revision_stores
              WHERE tenant_id = $1::uuid AND store_id = $2::uuid
              ORDER BY revision_no DESC LIMIT 1) AS head,
            (SELECT s.revision_no::text FROM pricing_revision_stores s
               JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
              WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND r.critical
              ORDER BY s.revision_no DESC LIMIT 1) AS critical`,
    [tenantId, storeId],
  );
  const { head, critical } = r.rows[0]!;
  return { headRevision: asNumber(head), criticalRevision: asNumber(critical) };
}

/** Revisions read at a time, newest first: the first one in effect ends the search. */
const ACTIVATION_PAGE = 20;

/**
 * The newest revision after `afterRevision` that has already changed a price in the Store (spec 043 §6.4,
 * spec 042 §3), or null. Only the set's own preview rows for this Store count. A revision can reach a Store
 * it changes nothing in, and an import has no such rows: neither is reported, rather than guessed at.
 */
export async function revisionInEffect(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  afterRevision: number,
  nowMs: number,
): Promise<number | null> {
  let below: string | null = null;
  for (;;) {
    const page: { rows: { revision_no: string; id: string; version: number }[] } = await client.query(
      `SELECT r.revision_no::text AS revision_no, c.id::text AS id, c.version
         FROM pricing_revision_stores s
         JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
         JOIN change_sets c ON c.tenant_id = r.tenant_id AND c.id = r.change_set_id
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.revision_no > $3::bigint
          AND ($4::bigint IS NULL OR s.revision_no < $4::bigint)
        ORDER BY s.revision_no DESC
        LIMIT $5`,
      [tenantId, storeId, afterRevision, below, ACTIVATION_PAGE],
    );
    const sets = page.rows.map((row) => ({ id: row.id, version: row.version, revisionNo: Number(row.revision_no) }));
    const inStore = await earliestActivations(client, tenantId, sets, storeId);
    const found = sets.find((set) => (inStore.get(set.id) ?? Number.POSITIVE_INFINITY) <= nowMs);
    if (found !== undefined) return found.revisionNo;
    if (page.rows.length < ACTIVATION_PAGE) return null;
    below = page.rows[page.rows.length - 1]!.revision_no;
  }
}

export interface RecordedDevice extends DeviceFacts {
  readonly appliedAt: Date | null;
  readonly failureCode: string | null;
}

interface Row {
  device_id: string;
  received: string | null;
  applied: string | null;
  applied_at: Date | null;
  failed: string | null;
  failure_code: string | null;
  clock_state: string | null;
  last_check_at: Date | null;
  rolled_back: boolean;
}

/** What is recorded about each till of `deviceIds`. A till can report a clock incident before it has any state. */
export async function recordedDevices(
  client: PoolClient,
  tenantId: string,
  deviceIds: readonly string[],
): Promise<Map<string, RecordedDevice>> {
  if (deviceIds.length === 0) return new Map();
  const r = await client.query<Row>(
    `SELECT d.id::text AS device_id, s.last_received_revision::text AS received,
            s.last_applied_revision::text AS applied, s.last_applied_ack_at AS applied_at,
            s.last_failed_revision::text AS failed, s.last_failure_code AS failure_code,
            s.last_clock_state AS clock_state, s.last_check_at,
            EXISTS (SELECT 1 FROM pricing_device_clock_incidents i
                     WHERE i.tenant_id = $1::uuid AND i.device_id = d.id AND i.kind = 'rolled_back'
                       AND i.reported_at > now() - make_interval(days => $3)) AS rolled_back
       FROM unnest($2::uuid[]) AS d(id)
       LEFT JOIN pricing_device_revision_state s ON s.tenant_id = $1::uuid AND s.device_id = d.id`,
    [tenantId, deviceIds, ROLLED_BACK_SHOWN_DAYS],
  );
  return new Map(
    r.rows.map((row) => [
      row.device_id,
      {
        receivedRevision: asNumber(row.received),
        appliedRevision: asNumber(row.applied),
        appliedAt: row.applied_at,
        failedRevision: asNumber(row.failed),
        failureCode: row.failure_code,
        clockState: row.clock_state,
        lastCheckAt: row.last_check_at,
        rolledBackRecently: row.rolled_back,
      },
    ]),
  );
}

function asNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}
