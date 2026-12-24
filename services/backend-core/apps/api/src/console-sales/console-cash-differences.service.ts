/**
 * ConsoleCashDifferencesService — RTV-144: the cash differences per store
 * (`console-cash-differences.openapi.yaml`). Read only.
 *
 * The figures and the limits are `@data-pulse-2/db`'s `readCashDifferences`. This service adds the
 * Console's store scope (the `console-sales` rule) and runs the read under the tenant's own context.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CASH_DIFFERENCE_LIMITS,
  readCashDifferences,
  runWithTenantContext,
  type StoreCashDifferences,
} from "@data-pulse-2/db";
import type { Pool } from "pg";

import { callerStoreScope, inStoreScope, MembershipRepository, scopeStoreIds } from "../context";
import { PG_POOL } from "../database";
import { StoreNotInScopeError, type ScopedReadInput } from "./console-sales.service";

export interface CashDifferencesInput extends ScopedReadInput {
  /** Lower case; null for every store in the caller's scope. */
  readonly storeId: string | null;
  readonly from: string;
  readonly to: string;
}

export interface CashDifferences {
  readonly from: string;
  readonly to: string;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly limits: typeof CASH_DIFFERENCE_LIMITS;
  readonly stores: readonly StoreCashDifferences[];
}

@Injectable()
export class ConsoleCashDifferencesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  async list(input: CashDifferencesInput): Promise<CashDifferences> {
    const { tenantId, storeId, from, to } = input;
    return await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const scope = await callerStoreScope(client, this.memberships, input);
      if (storeId !== null && !inStoreScope(scope, storeId)) throw new StoreNotInScopeError();
      const storeIds = storeId === null ? scopeStoreIds(scope) : [storeId];
      const { asOf, stores } = await readCashDifferences(client, { tenantId, storeIds, from, to });
      // Another tenant's store, or a deleted one, reads as no store at all.
      if (storeId !== null && stores.length === 0) throw new StoreNotInScopeError();
      return {
        from,
        to,
        asOf: asOf.toISOString(),
        completeness: "received_only",
        limits: CASH_DIFFERENCE_LIMITS,
        stores,
      };
    });
  }
}
