/**
 * RTV-20 B2 (0163): the POS pricing stream (RTV-20 B3 on) reads and inserts
 * offline pricing settings, device pricing state and clock incidents. The only
 * UPDATE is column-level (RT-1249 mechanism): what a till last reported, never
 * its tenant, Store or device. Settings and incidents are append-only. No
 * DELETE policy; never DELETE or TRUNCATE. The auth lookup role has BYPASSRLS,
 * so any grant would expose every tenant's settings and tills.
 * `change_sets.critical` (also 0163) is in pricing.grants.ts.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const TABLES = [
  "pricing_offline_policy_revisions",
  "pricing_device_revision_state",
  "pricing_device_clock_incidents",
] as const;

const DEVICE_STATE_UPDATE_COLUMNS = [
  "last_received_revision",
  "last_received_epoch",
  "last_received_at",
  "last_applied_revision",
  "last_applied_epoch",
  "device_applied_at",
  "last_applied_ack_at",
  "last_failed_revision",
  "last_failed_epoch",
  "last_failure_code",
  "last_failed_at",
  "last_clock_state",
  "last_check_at",
] as const;

export const GRANTS: GrantFragment = {
  deployScripts: ["pos-pricing-stream-domain-grants.sql"],
  domainRequired: TABLES.flatMap((t) => [
    [t, "SELECT"],
    [t, "INSERT"],
  ]),
  domainRequiredColumns: DEVICE_STATE_UPDATE_COLUMNS.map((c) => ["pricing_device_revision_state", c, "UPDATE"] as const),
  lookupForbidden: TABLES.map((t) => [t, ALL_TABLE_PRIVILEGES]),
  lookupAllowed: [],
};
