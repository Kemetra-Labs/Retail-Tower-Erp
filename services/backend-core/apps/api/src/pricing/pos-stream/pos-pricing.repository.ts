/**
 * RTV-20 B3 — the POS pricing stream's own reads and writes (0121 revisions, 0132 authority, 0163
 * settings, device state and clock incidents), on the caller's client in its tenant transaction,
 * with an explicit `tenant_id` predicate on every statement.
 */
import type { PoolClient } from "pg";

import { liveStoreTimezone } from "../../stores";
import type { DeviceState } from "./device-state";
import type { ClockIncidentReport } from "./pos-pricing.dto";

/** The device row's scope: the only source of tenant and Store (`PosDeviceAuthGuard`). */
export interface DeviceScope {
  readonly tenantId: string;
  readonly storeId: string;
  readonly deviceId: string;
}

export interface OfflinePolicy {
  readonly offlineMode: string;
  readonly maxStalenessSeconds: number;
  readonly warnAfterSeconds: number;
  readonly onlineWindowSeconds: number;
  readonly pollIntervalSeconds: number;
  readonly policySource: "system" | "tenant" | "store";
  readonly policyRevisionId: string | null;
}

/** Spec 043 §7.2, v1 defaults. */
const SYSTEM_POLICY: OfflinePolicy = {
  offlineMode: "allow_cached",
  maxStalenessSeconds: 86_400,
  warnAfterSeconds: 43_200,
  onlineWindowSeconds: 360,
  pollIntervalSeconds: 300,
  policySource: "system",
  policyRevisionId: null,
};

export interface StoreHead {
  readonly timezone: string;
  /** The Store's current revision and its publish instant, or null when no revision reached it. */
  readonly current: { readonly revision: number; readonly publishedAt: Date } | null;
}

/**
 * The Store's current revision and time zone, or null when the Store is deleted or not the
 * tenant's. The revision is read first: a zone change committed before a publish is then always
 * seen with that publish. A publish and then a zone change between the two reads gives the old
 * revision with the new zone; that pair is already superseded, so its snapshot answers 409.
 */
export async function storeHead(client: PoolClient, scope: DeviceScope): Promise<StoreHead | null> {
  const r = await client.query<{ revision_no: string; published_at: Date }>(
    `SELECT s.revision_no::text AS revision_no, r.published_at
       FROM pricing_revision_stores s
       JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
      WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid
      ORDER BY s.revision_no DESC
      LIMIT 1`,
    [scope.tenantId, scope.storeId],
  );
  const timezone = await liveStoreTimezone(client, scope.tenantId, scope.storeId);
  if (timezone === null) return null;
  const row = r.rows[0];
  return { timezone, current: row === undefined ? null : { revision: Number(row.revision_no), publishedAt: row.published_at } };
}

/** Whether `revision` ever reached the Store. */
export async function storeHadRevision(client: PoolClient, scope: DeviceScope, revision: number): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM pricing_revision_stores WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND revision_no = $3::bigint`,
    [scope.tenantId, scope.storeId, revision],
  );
  return r.rows.length > 0;
}

/** The offline pricing settings in effect: the Store's latest unless it was cleared, else the tenant's, else the defaults. */
export async function offlinePolicy(client: PoolClient, scope: DeviceScope): Promise<OfflinePolicy> {
  const r = await client.query<{
    id: string;
    scope: "tenant" | "store";
    kind: "set" | "clear";
    offline_mode: string;
    max_staleness_seconds: number;
    warn_after_seconds: number;
    online_window_seconds: number;
    poll_interval_seconds: number;
  }>(
    `SELECT DISTINCT ON (p.scope) p.id::text AS id, p.scope, p.kind, p.offline_mode, p.max_staleness_seconds,
            p.warn_after_seconds, p.online_window_seconds, p.poll_interval_seconds
       FROM pricing_offline_policy_revisions p
      WHERE p.tenant_id = $1::uuid AND (p.scope = 'tenant' OR p.store_id = $2::uuid)
      ORDER BY p.scope, p.created_at DESC, p.id DESC`,
    [scope.tenantId, scope.storeId],
  );
  const winner = (["store", "tenant"] as const)
    .map((level) => r.rows.find((row) => row.scope === level))
    .find((row) => row !== undefined && row.kind === "set");
  if (winner === undefined) return SYSTEM_POLICY;
  return {
    offlineMode: winner.offline_mode,
    maxStalenessSeconds: winner.max_staleness_seconds,
    warnAfterSeconds: winner.warn_after_seconds,
    onlineWindowSeconds: winner.online_window_seconds,
    pollIntervalSeconds: winner.poll_interval_seconds,
    policySource: winner.scope,
    policyRevisionId: winner.id,
  };
}

/**
 * Whether a revision that reached the Store after `applied`, up to `current`, is critical or takes
 * effect within one manifest poll of its publication (spec 043 §6.4).
 */
export async function hasUrgentRevision(
  client: PoolClient,
  scope: DeviceScope,
  range: { readonly applied: number; readonly current: number },
  pollIntervalSeconds: number,
): Promise<boolean> {
  const r = await client.query<{ urgent: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM pricing_revision_stores s
         JOIN pricing_revisions r ON r.tenant_id = s.tenant_id AND r.revision_no = s.revision_no
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid
          AND s.revision_no > $3::bigint AND s.revision_no <= $4::bigint
          AND (r.critical OR r.earliest_effective_at <= r.published_at + make_interval(secs => $5))) AS urgent`,
    [scope.tenantId, scope.storeId, range.applied, range.current, pollIntervalSeconds],
  );
  return r.rows[0]!.urgent;
}

/** The time now, not the transaction's start: the till anchors its trusted clock to it. */
export async function serverNow(client: PoolClient): Promise<Date> {
  const r = await client.query<{ now: Date }>(`SELECT clock_timestamp() AS now`);
  return r.rows[0]!.now;
}

/** Records contact with the device; concurrent reads keep the latest. */
export async function recordCheck(client: PoolClient, scope: DeviceScope, at: Date): Promise<void> {
  await client.query(
    `INSERT INTO pricing_device_revision_state (tenant_id, store_id, device_id, last_check_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
     ON CONFLICT (tenant_id, device_id) DO UPDATE
       SET last_check_at = GREATEST(pricing_device_revision_state.last_check_at, EXCLUDED.last_check_at)`,
    [scope.tenantId, scope.storeId, scope.deviceId, at],
  );
}

interface StateRow {
  last_received_revision: string | null;
  last_received_epoch: number;
  last_received_at: Date;
  last_applied_revision: string | null;
  last_applied_epoch: number;
  device_applied_at: Date;
  last_applied_ack_at: Date;
  last_failed_revision: string | null;
  last_failed_epoch: number;
  last_failure_code: string;
  last_failed_at: Date;
  last_clock_state: string | null;
}

/** The device's recorded state under its row lock, created empty when there is none, so acks of one device serialize. */
export async function lockDeviceState(client: PoolClient, scope: DeviceScope): Promise<DeviceState> {
  await client.query(
    `INSERT INTO pricing_device_revision_state (tenant_id, store_id, device_id)
     VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT (tenant_id, device_id) DO NOTHING`,
    [scope.tenantId, scope.storeId, scope.deviceId],
  );
  const r = await client.query<StateRow>(
    `SELECT last_received_revision::text AS last_received_revision, last_received_epoch, last_received_at,
            last_applied_revision::text AS last_applied_revision, last_applied_epoch, device_applied_at, last_applied_ack_at,
            last_failed_revision::text AS last_failed_revision, last_failed_epoch, last_failure_code, last_failed_at,
            last_clock_state
       FROM pricing_device_revision_state
      WHERE tenant_id = $1::uuid AND device_id = $2::uuid
      FOR UPDATE`,
    [scope.tenantId, scope.deviceId],
  );
  const row = r.rows[0]!;
  return {
    received:
      row.last_received_revision === null
        ? null
        : { revision: Number(row.last_received_revision), epoch: row.last_received_epoch, at: row.last_received_at },
    applied:
      row.last_applied_revision === null
        ? null
        : {
            revision: Number(row.last_applied_revision),
            epoch: row.last_applied_epoch,
            deviceAppliedAt: row.device_applied_at,
            at: row.last_applied_ack_at,
          },
    failed:
      row.last_failed_revision === null
        ? null
        : { revision: Number(row.last_failed_revision), epoch: row.last_failed_epoch, code: row.last_failure_code, at: row.last_failed_at },
    clockState: row.last_clock_state,
  };
}

export async function writeDeviceState(client: PoolClient, scope: DeviceScope, state: DeviceState): Promise<void> {
  const { received, applied, failed, clockState } = state;
  await client.query(
    `UPDATE pricing_device_revision_state
        SET last_received_revision = $3, last_received_epoch = $4, last_received_at = $5,
            last_applied_revision = $6, last_applied_epoch = $7, device_applied_at = $8, last_applied_ack_at = $9,
            last_failed_revision = $10, last_failed_epoch = $11, last_failure_code = $12, last_failed_at = $13,
            last_clock_state = $14
      WHERE tenant_id = $1::uuid AND device_id = $2::uuid`,
    [
      scope.tenantId, scope.deviceId,
      received?.revision ?? null, received?.epoch ?? null, received?.at ?? null,
      applied?.revision ?? null, applied?.epoch ?? null, applied?.deviceAppliedAt ?? null, applied?.at ?? null,
      failed?.revision ?? null, failed?.epoch ?? null, failed?.code ?? null, failed?.at ?? null,
      clockState,
    ],
  );
}

/** Stores the incidents not reported before; the first report of a (kind, episode) wins. Ordered, so two resends cannot deadlock. */
export async function insertIncidents(
  client: PoolClient,
  scope: DeviceScope,
  incidents: ClockIncidentReport["incidents"],
): Promise<void> {
  await client.query(
    `INSERT INTO pricing_device_clock_incidents
       (tenant_id, store_id, device_id, kind, untrusted_episode, by_ms, trusted_floor, from_at, anchored_at)
     SELECT $1::uuid, $2::uuid, $3::uuid, i.*
       FROM unnest($4::text[], $5::bigint[], $6::bigint[], $7::timestamptz[], $8::timestamptz[], $9::timestamptz[])
            AS i (kind, episode, by_ms, trusted_floor, from_at, anchored_at)
      ORDER BY i.kind, i.episode
     ON CONFLICT (device_id, kind, untrusted_episode) DO NOTHING`,
    [
      scope.tenantId, scope.storeId, scope.deviceId,
      incidents.map((i) => i.kind),
      incidents.map((i) => i.untrustedEpisode),
      incidents.map((i) => i.byMs),
      incidents.map((i) => i.trustedFloor),
      incidents.map((i) => i.from),
      incidents.map((i) => i.anchoredAt),
    ],
  );
}
