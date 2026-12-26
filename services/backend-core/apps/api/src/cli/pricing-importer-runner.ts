/**
 * RT-1485, RTV-21 — the one call site of the `pricing_legacy_import` system privilege (0123), shared by
 * the operator CLIs that write a `legacy_import` set: the legacy import and the cutover.
 */
import { runWithSystemPrivilege } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

export const runAsPricingImporter = <T>(pool: Pool, tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> =>
  runWithSystemPrivilege(pool, { tenantId, privilege: "pricing_legacy_import" }, work);
