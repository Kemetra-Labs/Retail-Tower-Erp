/**
 * RTV-20 B5 — the reads behind Pricing Health (0121 revisions, 0163 device state and clock incidents),
 * on the caller's client in its tenant transaction, with an explicit `tenant_id` predicate everywhere.
 */
import type { PoolClient } from "pg";

import { earliestActivations } from "../change-sets/price-change-set-publication-status";

import { ROLLED_BACK_SHOWN_DAYS, type DeviceFacts, type RevisionActivation } from "./device-health";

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

/**
 * When each revision after `afterRevision` that reached the Store first takes effect there (spec 043 §10.1,
 * spec 042 §3). A revision with no price line, such as an import, takes its own instant, if it has one.
 */
export async function revisionActivations(
  client: PoolClient,
  tenantId: string,
  storeId: string,
  afterRevision: number,
): Promise<RevisionActivation[]> {
  const r = await client.query<{ revision_no: string; id: string; version: number; at: Date | null }>(
    `SELECT r.revision_no::text AS revision_no, c.id::text AS id, c.version, r.earliest_effective_at AS at
       FROM pricing_revision_stores s
       JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
       JOIN change_sets c ON c.tenant_id = r.tenant_id AND c.id = r.change_set_id
      WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.revision_no > $3::bigint`,
    [tenantId, storeId, afterRevision],
  );
  const sets = r.rows.map((row) => ({ id: row.id, version: row.version, revisionNo: Number(row.revision_no) }));
  const inStore = await earliestActivations(client, tenantId, sets, storeId);
  return r.rows.flatMap((row) => {
    const atMs = inStore.get(row.id) ?? row.at?.getTime();
    return atMs === undefined ? [] : [{ revision: Number(row.revision_no), atMs }];
  });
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

/** What is recorded about each till of `deviceIds`; a till that never talked to the server is absent. */
export async function recordedDevices(
  client: PoolClient,
  tenantId: string,
  deviceIds: readonly string[],
): Promise<Map<string, RecordedDevice>> {
  if (deviceIds.length === 0) return new Map();
  const r = await client.query<Row>(
    `SELECT s.device_id::text AS device_id, s.last_received_revision::text AS received,
            s.last_applied_revision::text AS applied, s.last_applied_ack_at AS applied_at,
            s.last_failed_revision::text AS failed, s.last_failure_code AS failure_code,
            s.last_clock_state AS clock_state, s.last_check_at,
            EXISTS (SELECT 1 FROM pricing_device_clock_incidents i
                     WHERE i.tenant_id = s.tenant_id AND i.device_id = s.device_id AND i.kind = 'rolled_back'
                       AND i.reported_at > now() - make_interval(days => $3)) AS rolled_back
       FROM pricing_device_revision_state s
      WHERE s.tenant_id = $1::uuid AND s.device_id = ANY($2::uuid[])`,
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
