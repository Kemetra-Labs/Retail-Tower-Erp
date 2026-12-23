/**
 * POS pricing stream storage (0163, Jira RTV-20 slice B2; spec 043 design §7.2 / §10.3, spec 044 §14.5 B2; contracts
 * pricing/pos-pricing.yaml and pricing/price-change-sets.yaml 1.1.0-draft).
 *
 *   pricing_offline_policy_revisions  The offline pricing settings of a tenant or one Store, one immutable row per
 *                                     change. No row = the system defaults.
 *   pricing_device_revision_state     What one paired till received, applied and failed to apply, its clock state and
 *                                     its last manifest read. Evidence, never authority.
 *   pricing_device_clock_incidents    Clock problems a till reported when it re-anchored.
 *
 * `change_sets.critical` and `pricing_revisions.critical` (also 0163) are declared in ./pricing.
 *
 * Drizzle cannot declare triggers; those live in 0163's SQL only: the settings chain guard, the append-only triggers,
 * and "a recorded pair never moves back" on the device state.
 *
 * RLS: ENABLE + FORCE on all three; SELECT + INSERT, UPDATE on pricing_device_revision_state only; no DELETE.
 * §XIV: BUSINESS-CLASS. No runtime reads or writes these tables until RTV-20 B3.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { devices } from "../devices";
import { stores } from "../stores";
import { pricingAuthorshipColumns, tenantIdColumn } from "./columns";
import { pricingRevisionStores } from "./pricing";

export const pricingOfflinePolicyRevisions = pgTable(
  "pricing_offline_policy_revisions",
  {
    id: uuid("id").primaryKey(),
    tenantId: tenantIdColumn(),
    scope: text("scope").notNull(),
    storeId: uuid("store_id"),
    kind: text("kind").notNull(),
    offlineMode: text("offline_mode"),
    maxStalenessSeconds: integer("max_staleness_seconds"),
    warnAfterSeconds: integer("warn_after_seconds"),
    onlineWindowSeconds: integer("online_window_seconds"),
    pollIntervalSeconds: integer("poll_interval_seconds"),
    reason: text("reason").notNull(),
    supersedesRevisionId: uuid("supersedes_revision_id"),
    ...pricingAuthorshipColumns(),
  },
  (t) => [
    unique("pricing_offline_policy_revisions_id_tenant_uk").on(t.id, t.tenantId),
    foreignKey({
      name: "pricing_offline_policy_revisions_store_fk",
      columns: [t.tenantId, t.storeId],
      foreignColumns: [stores.tenantId, stores.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "pricing_offline_policy_revisions_supersedes_fk",
      columns: [t.supersedesRevisionId, t.tenantId],
      foreignColumns: [t.id, t.tenantId],
    }).onDelete("restrict"),
    check("pricing_offline_policy_revisions_scope", sql`${t.scope} IN ('tenant', 'store')`),
    check("pricing_offline_policy_revisions_kind", sql`${t.kind} IN ('set', 'clear')`),
    check("pricing_offline_policy_revisions_store_iff_scope", sql`(${t.scope} = 'store') = (${t.storeId} IS NOT NULL)`),
    check("pricing_offline_policy_revisions_clear_is_store", sql`${t.kind} = 'set' OR ${t.scope} = 'store'`),
    check(
      "pricing_offline_policy_revisions_value_whole",
      sql`num_nonnulls(${t.offlineMode}, ${t.maxStalenessSeconds}, ${t.warnAfterSeconds}, ${t.onlineWindowSeconds}, ${t.pollIntervalSeconds}) = CASE ${t.kind} WHEN 'set' THEN 5 ELSE 0 END`,
    ),
    check(
      "pricing_offline_policy_revisions_mode",
      sql`${t.offlineMode} IS NULL OR ${t.offlineMode} IN ('allow_cached', 'deny_if_stale', 'online_only')`,
    ),
    check(
      "pricing_offline_policy_revisions_max_staleness",
      sql`${t.maxStalenessSeconds} IS NULL OR ${t.maxStalenessSeconds} BETWEEN 1 AND 259200`,
    ),
    check("pricing_offline_policy_revisions_warn_after", sql`${t.warnAfterSeconds} IS NULL OR ${t.warnAfterSeconds} >= 1`),
    check(
      "pricing_offline_policy_revisions_poll_interval",
      sql`${t.pollIntervalSeconds} IS NULL OR ${t.pollIntervalSeconds} BETWEEN 60 AND 3600`,
    ),
    check(
      "pricing_offline_policy_revisions_online_window",
      sql`${t.onlineWindowSeconds} IS NULL OR ${t.onlineWindowSeconds} >= ${t.pollIntervalSeconds} + 60`,
    ),
    check("pricing_offline_policy_revisions_reason_length", sql`char_length(${t.reason}) BETWEEN 1 AND 200`),
    check(
      "pricing_offline_policy_revisions_not_self",
      sql`${t.supersedesRevisionId} IS NULL OR ${t.supersedesRevisionId} <> ${t.id}`,
    ),
    uniqueIndex("uq_pricing_offline_policy_revisions_tenant_first")
      .on(t.tenantId)
      .where(sql`${t.scope} = 'tenant' AND ${t.supersedesRevisionId} IS NULL`),
    uniqueIndex("uq_pricing_offline_policy_revisions_store_first")
      .on(t.tenantId, t.storeId)
      .where(sql`${t.scope} = 'store' AND ${t.supersedesRevisionId} IS NULL`),
    uniqueIndex("uq_pricing_offline_policy_revisions_supersedes")
      .on(t.supersedesRevisionId)
      .where(sql`${t.supersedesRevisionId} IS NOT NULL`),
    index("ix_pricing_offline_policy_revisions_scope_latest").on(
      t.tenantId,
      t.scope,
      t.storeId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
  ],
);

export const pricingDeviceRevisionState = pgTable(
  "pricing_device_revision_state",
  {
    tenantId: tenantIdColumn(),
    storeId: uuid("store_id").notNull(),
    deviceId: uuid("device_id").notNull(),
    lastReceivedRevision: bigint("last_received_revision", { mode: "number" }),
    lastReceivedEpoch: integer("last_received_epoch"),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    lastAppliedRevision: bigint("last_applied_revision", { mode: "number" }),
    lastAppliedEpoch: integer("last_applied_epoch"),
    /** The till's trusted lower time bound when it promoted the projection (device time). */
    deviceAppliedAt: timestamp("device_applied_at", { withTimezone: true }),
    /** Server time of the ack. */
    lastAppliedAckAt: timestamp("last_applied_ack_at", { withTimezone: true }),
    lastFailedRevision: bigint("last_failed_revision", { mode: "number" }),
    lastFailedEpoch: integer("last_failed_epoch"),
    lastFailureCode: text("last_failure_code"),
    lastFailedAt: timestamp("last_failed_at", { withTimezone: true }),
    lastClockState: text("last_clock_state"),
    /** Server time of this device's latest manifest read (200 or 304). */
    lastCheckAt: timestamp("last_check_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "pricing_device_revision_state_pk", columns: [t.tenantId, t.deviceId] }),
    foreignKey({
      name: "pricing_device_revision_state_device_fk",
      columns: [t.deviceId, t.tenantId, t.storeId],
      foreignColumns: [devices.id, devices.tenantId, devices.storeId],
    }).onDelete("restrict"),
    foreignKey({
      name: "pricing_device_revision_state_received_fk",
      columns: [t.tenantId, t.storeId, t.lastReceivedRevision],
      foreignColumns: [pricingRevisionStores.tenantId, pricingRevisionStores.storeId, pricingRevisionStores.revisionNo],
    }).onDelete("restrict"),
    foreignKey({
      name: "pricing_device_revision_state_applied_fk",
      columns: [t.tenantId, t.storeId, t.lastAppliedRevision],
      foreignColumns: [pricingRevisionStores.tenantId, pricingRevisionStores.storeId, pricingRevisionStores.revisionNo],
    }).onDelete("restrict"),
    foreignKey({
      name: "pricing_device_revision_state_failed_fk",
      columns: [t.tenantId, t.storeId, t.lastFailedRevision],
      foreignColumns: [pricingRevisionStores.tenantId, pricingRevisionStores.storeId, pricingRevisionStores.revisionNo],
    }).onDelete("restrict"),
    check(
      "pricing_device_revision_state_received_whole",
      sql`num_nonnulls(${t.lastReceivedRevision}, ${t.lastReceivedEpoch}, ${t.lastReceivedAt}) IN (0, 3)`,
    ),
    check(
      "pricing_device_revision_state_applied_whole",
      sql`num_nonnulls(${t.lastAppliedRevision}, ${t.lastAppliedEpoch}, ${t.deviceAppliedAt}, ${t.lastAppliedAckAt}) IN (0, 4)`,
    ),
    check(
      "pricing_device_revision_state_failed_whole",
      sql`num_nonnulls(${t.lastFailedRevision}, ${t.lastFailedEpoch}, ${t.lastFailureCode}, ${t.lastFailedAt}) IN (0, 4)`,
    ),
    check(
      "pricing_device_revision_state_epochs",
      sql`COALESCE(${t.lastReceivedEpoch}, 0) >= 0 AND COALESCE(${t.lastAppliedEpoch}, 0) >= 0 AND COALESCE(${t.lastFailedEpoch}, 0) >= 0`,
    ),
    check(
      "pricing_device_revision_state_failure_code",
      sql`${t.lastFailureCode} IS NULL OR ${t.lastFailureCode} IN ('transport', 'page_inconsistent', 'malformed', 'invalid_segment', 'hash_mismatch', 'downgrade', 'storage')`,
    ),
    check(
      "pricing_device_revision_state_clock_state",
      sql`${t.lastClockState} IS NULL OR ${t.lastClockState} IN ('anchored', 'unverified', 'suspect')`,
    ),
    index("ix_pricing_device_revision_state_store").on(t.tenantId, t.storeId),
  ],
);

export const pricingDeviceClockIncidents = pgTable(
  "pricing_device_clock_incidents",
  {
    tenantId: tenantIdColumn(),
    storeId: uuid("store_id").notNull(),
    deviceId: uuid("device_id").notNull(),
    kind: text("kind").notNull(),
    /** The till's episode number, the one its sale lines carry in `pricingCapture`. */
    untrustedEpisode: bigint("untrusted_episode", { mode: "number" }).notNull(),
    byMs: bigint("by_ms", { mode: "number" }).notNull(),
    trustedFloor: timestamp("trusted_floor", { withTimezone: true }).notNull(),
    /** The contract's `from` (device time, possibly forged). */
    fromAt: timestamp("from_at", { withTimezone: true }).notNull(),
    anchoredAt: timestamp("anchored_at", { withTimezone: true }).notNull(),
    reportedAt: timestamp("reported_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "pricing_device_clock_incidents_pk", columns: [t.deviceId, t.kind, t.untrustedEpisode] }),
    foreignKey({
      name: "pricing_device_clock_incidents_device_fk",
      columns: [t.deviceId, t.tenantId, t.storeId],
      foreignColumns: [devices.id, devices.tenantId, devices.storeId],
    }).onDelete("restrict"),
    check("pricing_device_clock_incidents_kind", sql`${t.kind} IN ('ran_ahead', 'rolled_back')`),
    check("pricing_device_clock_incidents_episode", sql`${t.untrustedEpisode} >= 1`),
    check("pricing_device_clock_incidents_by_ms", sql`${t.byMs} >= 0`),
  ],
);
