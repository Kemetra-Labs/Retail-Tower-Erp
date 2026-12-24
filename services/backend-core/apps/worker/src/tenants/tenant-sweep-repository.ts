/**
 * The base of a sweep's Postgres repository: each statement runs in one transaction under one tenant's
 * own GUC (never platform admin). Listing the tenants stays in the subclass, where the RTV-21 fence sees it.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

export abstract class TenantSweepRepository {
  constructor(protected readonly pool: Pool) {}


  protected inTenant<T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) => work(client));
  }
}
