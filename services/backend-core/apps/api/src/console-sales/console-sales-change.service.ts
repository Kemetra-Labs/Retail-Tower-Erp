/**
 * ConsoleSalesChangeService — RTV-145: one store's sales change against the period before
 * (`console-sales-change.openapi.yaml`). Read only.
 *
 * DATA ACCESS — raw parameterized SQL under `runWithTenantContext` (tenant RLS).
 *   - Tenant: RLS plus an explicit `tenant_id` predicate on every table; the tenant is the session's.
 *   - Store: the fact tables carry tenant-only RLS, so the operator-surface store scope
 *     (`operator-store-scope.ts`) is applied here; a store outside it, or not of the tenant, is
 *     `StoreNotInScopeError` (→ 404).
 *   - One snapshot: every sale, void, return, refund and line figure is read by ONE statement, so the
 *     totals, the days and the products always agree.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { productsWithCategories } from "../catalog";
import { callerStoreScope, inStoreScope, MembershipRepository } from "../context";
import { PG_POOL } from "../database";
import { tillSilentSince } from "../devices";
import { firstSaleDate, readStoreSalesPeriods, type StoreSalesLineRow } from "../sales";
import { storeDayProfile } from "../stores";
import { assembleSalesChange, type ConsoleSalesChange } from "./console-sales-change.projections";
import { periodsOf, type PeriodDays } from "./console-sales-change.query";
import { StoreNotInScopeError, type ScopedReadInput } from "./console-sales.service";

export interface SalesChangeInput extends ScopedReadInput {
  /** Lower case. */
  readonly storeId: string;
  readonly periodDays: PeriodDays;
}

const productRefsOf = (lines: readonly StoreSalesLineRow[]): string[] => [
  ...new Set(lines.flatMap((l) => (l.product_ref === null ? [] : [l.product_ref]))),
];

@Injectable()
export class ConsoleSalesChangeService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  async change(input: SalesChangeInput): Promise<ConsoleSalesChange> {
    // One snapshot: what arrives after `asOf` is in none of the reads below.
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const scope = await callerStoreScope(client, this.memberships, input);
      if (!inStoreScope(scope, input.storeId)) throw new StoreNotInScopeError();
      const asOf = await this.readClock(client);
      const { tenantId, storeId } = input;
      const store = await storeDayProfile(client, tenantId, storeId, asOf);
      if (!store) throw new StoreNotInScopeError();

      const { period, previous } = periodsOf(store.today, input.periodDays);
      const range = { tenantId, storeId, from: previous.from, to: period.to, timezone: store.timezone };
      const { facts, lines } = await readStoreSalesPeriods(client, { ...range, currentFrom: period.from });

      return assembleSalesChange({
        storeRef: storeId,
        storeName: store.name,
        storeTimezone: store.timezone,
        periodDays: input.periodDays,
        asOf: asOf.toISOString(),
        period,
        previous,
        firstSaleDate: await firstSaleDate(client, tenantId, storeId),
        tillNotHeardFrom: await tillSilentSince(client, range),
        facts,
        lines,
        products: await productsWithCategories(client, tenantId, productRefsOf(lines)),
      });
    }, { oneSnapshot: true });
  }

  private async readClock(client: PoolClient): Promise<Date> {
    const r = await client.query<{ as_of: Date }>(`SELECT clock_timestamp() AS as_of`);
    return r.rows[0]!.as_of;
  }
}
