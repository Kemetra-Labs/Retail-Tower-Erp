/**
 * RTV-20 — the interim `pricing.offline` settings (spec 043 §7.2;
 * `pricing/pricing-offline-settings.yaml`): the value, the system default, which level wins, and
 * the stricter-only rule of a Store override. Pure: no DB, no clock. The Console surface and the
 * till's manifest (`pos-stream/`) both resolve here, so they cannot disagree.
 */

/** Loosest first: the index is the strictness. */
export const OFFLINE_MODES = ["allow_cached", "deny_if_stale", "online_only"] as const;

export interface OfflineSettingsValue {
  readonly offlineMode: (typeof OFFLINE_MODES)[number];
  readonly maxStalenessSeconds: number;
  readonly warnAfterSeconds: number;
  readonly onlineWindowSeconds: number;
  readonly pollIntervalSeconds: number;
}

/** The latest revision of one level. `value` is null exactly for a `clear`, which only a Store has. */
export interface OfflineSettingsRevision {
  readonly id: string;
  readonly value: OfflineSettingsValue | null;
  readonly reason: string;
  readonly createdByUserId: string;
  readonly createdAt: Date;
}

/** The latest revision of the tenant level and of one Store; null when the level never had one. */
export interface LatestRevisions {
  readonly tenant: OfflineSettingsRevision | null;
  readonly store: OfflineSettingsRevision | null;
}

export interface ResolvedOfflineSettings {
  readonly policySource: "system" | "tenant" | "store";
  readonly policyRevisionId: string | null;
  readonly value: OfflineSettingsValue;
}

/** Spec 043 §7.2, v1 defaults. */
const SYSTEM_LEVEL: ResolvedOfflineSettings = {
  policySource: "system",
  policyRevisionId: null,
  value: {
    offlineMode: "allow_cached",
    maxStalenessSeconds: 86_400,
    warnAfterSeconds: 43_200,
    onlineWindowSeconds: 360,
    pollIntervalSeconds: 300,
  },
};

/** The tenant level, and what the Store gets: its latest revision unless that is a `clear`, else the tenant level. */
export function resolveOfflineSettings(latest: LatestRevisions): {
  readonly tenantLevel: ResolvedOfflineSettings;
  readonly effective: ResolvedOfflineSettings;
} {
  const tenantLevel = levelOf("tenant", latest.tenant) ?? SYSTEM_LEVEL;
  return { tenantLevel, effective: levelOf("store", latest.store) ?? tenantLevel };
}

function levelOf(policySource: "tenant" | "store", latest: OfflineSettingsRevision | null): ResolvedOfflineSettings | null {
  if (latest === null || latest.value === null) return null;
  return { policySource, policyRevisionId: latest.id, value: latest.value };
}

/**
 * Whether a Store override is looser than the tenant level in any guarded field (contract "A Store
 * may only be stricter"). Equal is not looser, and `pollIntervalSeconds` is not compared.
 */
export function isLooser(override: OfflineSettingsValue, tenant: OfflineSettingsValue): boolean {
  return (
    OFFLINE_MODES.indexOf(override.offlineMode) < OFFLINE_MODES.indexOf(tenant.offlineMode) ||
    override.maxStalenessSeconds > tenant.maxStalenessSeconds ||
    override.warnAfterSeconds > tenant.warnAfterSeconds ||
    override.onlineWindowSeconds > tenant.onlineWindowSeconds ||
    // `online_only` adds items up to its window old, `deny_if_stale` only up to its staleness.
    (override.offlineMode === "online_only" &&
      tenant.offlineMode === "deny_if_stale" &&
      override.onlineWindowSeconds > tenant.maxStalenessSeconds)
  );
}
