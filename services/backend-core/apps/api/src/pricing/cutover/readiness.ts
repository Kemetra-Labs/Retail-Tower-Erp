/**
 * RTV-21 — the checks of a cutover that read what the tenant's tills and the running releases are
 * (spec 044 §6.3 step 1 and §7.3), and the sizes that decide one or two phases.
 */
import { PRICING_RUNTIME_APPLICATION_NAME } from "@data-pulse-2/db";

import { liveProductIds } from "../../catalog";
import { activeDeviceIds } from "../../devices";
import { allStoreZones } from "../../stores";
import type { Queryable } from "./runs";

/** A till is ready when it read the pricing manifest this recently (spec 044 §7.3). */
const READY_WITHIN = "24 hours";

/** Spec 044 §6.3: above this many sweep-set rows the switch runs in two phases. */
export const TWO_PHASE_ROWS = 500_000;

/** The active devices that have not read the pricing manifest in the last 24 hours, by the database's clock. */
export async function unreadyDevices(client: Queryable, tenantId: string): Promise<string[]> {
  const active = await activeDeviceIds(client, tenantId);
  const read = await client.query<{ id: string }>(
    `SELECT device_id::text AS id FROM pricing_device_revision_state
      WHERE tenant_id = $1::uuid AND last_check_at >= clock_timestamp() - $2::interval`,
    [tenantId, READY_WITHIN],
  );
  const ready = new Set(read.rows.map((r) => r.id));
  return active.filter((id) => !ready.has(id));
}

export interface RuntimeConnections {
  readonly unknownRoles: readonly string[];
  readonly connections: number;
  /** Connections of a runtime role whose release does not name itself Pricing-capable. */
  readonly unmarked: number;
}

/**
 * The connections of the runtime roles to this database. A process that is idle holds none, so this
 * proves only that no connected process is older; the startup guard covers a restart.
 */
export async function runtimeConnections(client: Queryable, roles: readonly string[]): Promise<RuntimeConnections> {
  const known = await client.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])`, [roles]);
  const names = new Set(known.rows.map((r) => r.rolname));
  const r = await client.query<{ n: string; unmarked: string }>(
    `SELECT count(*)::text AS n, count(*) FILTER (WHERE application_name IS DISTINCT FROM $2)::text AS unmarked
       FROM pg_stat_activity WHERE datname = current_database() AND usename = ANY($1::name[]) AND pid <> pg_backend_pid()`,
    [roles, PRICING_RUNTIME_APPLICATION_NAME],
  );
  return { unknownRoles: roles.filter((x) => !names.has(x)), connections: Number(r.rows[0]?.n), unmarked: Number(r.rows[0]?.unmarked) };
}

/** `(Stores + the Book layer) × live products`: the sweep set's size. */
export async function sweepRows(client: Queryable, tenantId: string): Promise<number> {
  const stores = await allStoreZones(client, tenantId);
  return (stores.length + 1) * (await liveProductIds(client, tenantId)).length;
}
