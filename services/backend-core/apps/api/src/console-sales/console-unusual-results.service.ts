/**
 * ConsoleUnusualResultsService — RTV-82: the stores whose last full business day is out of pattern
 * against the same weekday (`console-unusual-results.openapi.yaml`). Read only.
 *
 * The figures and the rule are `@data-pulse-2/db`'s `readStoreDays`, shared with the worker's morning
 * summary. This service adds the Console's store scope (the `console-sales` rule) and runs the read
 * under the tenant's own context.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  isTenantStore,
  readStoreDays,
  runWithTenantContext,
  UNUSUAL_MIN_WEEKS,
  UNUSUAL_WEEKS,
  type StoreDay,
} from "@data-pulse-2/db";
import type { Pool } from "pg";

import { callerStoreScope, inStoreScope, MembershipRepository, scopeStoreIds } from "../context";
import { PG_POOL } from "../database";
import { StoreNotInScopeError, type ScopedReadInput } from "./console-sales.service";

/** At most this many stores with a finding are listed; `truncated` says when there are more. */
const UNUSUAL_STORES_MAX = 100;

export interface UnusualResultsInput extends ScopedReadInput {
  /** Lower case; null for every store in the caller's scope. */
  readonly storeId: string | null;
}

interface UnusualStore {
  readonly storeRef: string;
  readonly storeName: string;
  readonly storeTimezone: string;
  readonly businessDate: string;
  readonly weeksCompared: number;
  readonly mayBeIncomplete: boolean;
  readonly findings: StoreDay["findings"];
}

export interface UnusualResults {
  readonly scope: "store" | "all_in_scope";
  readonly storeRef: string | null;
  readonly asOf: string;
  readonly completeness: "received_only";
  readonly weeks: number;
  readonly minWeeks: number;
  readonly storesInScope: number;
  /** Stores with too little history to be judged. Never read as "nothing unusual". */
  readonly storesNotJudged: number;
  readonly stores: readonly UnusualStore[];
  readonly truncated: boolean;
}

/** The wire shape from the judged days: only stores with a finding are listed. */
function assembleUnusualResults(storeId: string | null, asOf: Date, days: readonly StoreDay[]): UnusualResults {
  const found = days.filter((d) => d.findings.length > 0);
  return {
    scope: storeId === null ? "all_in_scope" : "store",
    storeRef: storeId,
    asOf: asOf.toISOString(),
    completeness: "received_only",
    weeks: UNUSUAL_WEEKS,
    minWeeks: UNUSUAL_MIN_WEEKS,
    storesInScope: days.length,
    storesNotJudged: days.filter((d) => !d.judged).length,
    stores: found.slice(0, UNUSUAL_STORES_MAX).map((d) => ({
      storeRef: d.storeId,
      storeName: d.storeName,
      storeTimezone: d.timezone,
      businessDate: d.businessDate,
      weeksCompared: d.weeksCompared,
      mayBeIncomplete: d.mayBeIncomplete,
      findings: d.findings,
    })),
    truncated: found.length > UNUSUAL_STORES_MAX,
  };
}

@Injectable()
export class ConsoleUnusualResultsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  async list(input: UnusualResultsInput): Promise<UnusualResults> {
    return await runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, async (client) => {
      const scope = await callerStoreScope(client, this.memberships, input);
      if (input.storeId !== null && !inStoreScope(scope, input.storeId)) throw new StoreNotInScopeError();
      const storeIds = input.storeId === null ? scopeStoreIds(scope) : [input.storeId];
      // A store that is not this tenant's is refused as the other sales reads refuse it.
      if (input.storeId !== null && !(await isTenantStore(client, input.tenantId, input.storeId))) {
        throw new StoreNotInScopeError();
      }
      const clock = await client.query<{ at: Date }>(`SELECT clock_timestamp() AS at`);
      const at = clock.rows[0]!.at;
      return assembleUnusualResults(input.storeId, at, await readStoreDays(client, { tenantId: input.tenantId, storeIds, at }));
    });
  }
}
