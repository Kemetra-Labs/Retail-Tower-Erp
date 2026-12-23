/**
 * RTV-20 — reads and writes of `pricing_offline_policy_revisions` (0163), on the caller's client in
 * its tenant transaction (FORCE RLS), with an explicit `tenant_id` predicate on every statement.
 * Revisions are append-only: one linear chain per level, which the 0163 indexes and trigger guard.
 */
import type { PoolClient } from "pg";

import { newId } from "@data-pulse-2/shared";

import type { LatestRevisions, OfflineSettingsRevision, OfflineSettingsValue } from "./offline-settings";

interface RevisionRow {
  scope: "tenant" | "store";
  store_id: string | null;
  id: string;
  kind: "set" | "clear";
  offline_mode: OfflineSettingsValue["offlineMode"];
  max_staleness_seconds: number;
  warn_after_seconds: number;
  online_window_seconds: number;
  poll_interval_seconds: number;
  reason: string;
  created_by_user_id: string;
  created_at: Date;
}

const COLUMNS = `scope, store_id::text AS store_id, id::text AS id, kind, offline_mode, max_staleness_seconds, warn_after_seconds,
       online_window_seconds, poll_interval_seconds, reason, created_by_user_id::text AS created_by_user_id, created_at`;

function toRevision(row: RevisionRow): OfflineSettingsRevision {
  const value: OfflineSettingsValue | null =
    row.kind === "clear"
      ? null
      : {
          offlineMode: row.offline_mode,
          maxStalenessSeconds: row.max_staleness_seconds,
          warnAfterSeconds: row.warn_after_seconds,
          onlineWindowSeconds: row.online_window_seconds,
          pollIntervalSeconds: row.poll_interval_seconds,
        };
  return { id: row.id, value, reason: row.reason, createdByUserId: row.created_by_user_id, createdAt: row.created_at };
}

/**
 * Serializes every publish of the tenant, whichever level, until COMMIT or ROLLBACK. One lock per
 * tenant, not per level: the stricter-only rule compares the two levels, so a tenant publish and a
 * Store publish that ran side by side could each pass and together leave a looser override.
 */
export async function lockOfflineSettings(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('pricing-offline-settings:' || $1::text, 0))`, [tenantId]);
}

/** The latest revision of the tenant level and of `storeId` (null: the tenant level only), in one snapshot. */
export async function latestRevisions(client: PoolClient, tenantId: string, storeId: string | null): Promise<LatestRevisions> {
  const r = await client.query<RevisionRow>(
    `SELECT DISTINCT ON (scope) ${COLUMNS}
       FROM pricing_offline_policy_revisions
      WHERE tenant_id = $1::uuid AND (scope = 'tenant' OR store_id = $2::uuid)
      ORDER BY scope, created_at DESC, id DESC`,
    [tenantId, storeId],
  );
  const of = (scope: RevisionRow["scope"]): OfflineSettingsRevision | null => {
    const row = r.rows.find((candidate) => candidate.scope === scope);
    return row === undefined ? null : toRevision(row);
  };
  return { tenant: of("tenant"), store: of("store") };
}

/** Every Store of the tenant whose latest revision is a `set`, with its value, by Store id. */
export async function activeOverrides(
  client: PoolClient,
  tenantId: string,
): Promise<{ storeId: string; value: OfflineSettingsValue }[]> {
  const r = await client.query<RevisionRow & { store_id: string }>(
    `SELECT DISTINCT ON (store_id) ${COLUMNS}
       FROM pricing_offline_policy_revisions
      WHERE tenant_id = $1::uuid AND scope = 'store'
      ORDER BY store_id, created_at DESC, id DESC`,
    [tenantId],
  );
  return r.rows.flatMap((row) => {
    const { value } = toRevision(row);
    return value === null ? [] : [{ storeId: row.store_id, value }];
  });
}

export interface NewRevision {
  readonly tenantId: string;
  /** Null for the tenant level. */
  readonly storeId: string | null;
  /** Null for a `clear`. */
  readonly value: OfflineSettingsValue | null;
  readonly reason: string;
  readonly supersedesRevisionId: string | null;
  readonly createdByUserId: string;
  readonly correlationId: string;
}

/** Appends a revision and returns it as stored (the trigger sets `created_at`). Call under `lockOfflineSettings`. */
export async function insertRevision(client: PoolClient, n: NewRevision): Promise<OfflineSettingsRevision> {
  const v = n.value;
  try {
    const r = await client.query<RevisionRow>(
      `INSERT INTO pricing_offline_policy_revisions
         (id, tenant_id, scope, store_id, kind, offline_mode, max_staleness_seconds, warn_after_seconds,
          online_window_seconds, poll_interval_seconds, reason, supersedes_revision_id, created_by_user_id, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING ${COLUMNS}`,
      [
        newId(), n.tenantId, n.storeId === null ? "tenant" : "store", n.storeId, v === null ? "clear" : "set",
        v?.offlineMode, v?.maxStalenessSeconds, v?.warnAfterSeconds, v?.onlineWindowSeconds, v?.pollIntervalSeconds,
        n.reason, n.supersedesRevisionId, n.createdByUserId, n.correlationId,
      ],
    );
    return toRevision(r.rows[0]!);
  } catch (err) {
    // The request was validated, so a CHECK refusal here is the server's fault (the trigger refuses a
    // clock that went backwards). Unwrapped, the exception filter would answer 400.
    if ((err as { code?: unknown }).code !== "23514") throw err;
    throw new Error(`offline pricing settings revision refused by the database: ${(err as Error).message}`);
  }
}
