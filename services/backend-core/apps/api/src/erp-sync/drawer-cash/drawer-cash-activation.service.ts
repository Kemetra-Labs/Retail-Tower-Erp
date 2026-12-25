/**
 * The tenant's drawer cash posting switch (RTV-111). The runtime only: no contract has an operation for it, so there is
 * no HTTP surface (the purchase posting precedent, RT-1691). Each change writes the audit row `drawer_cash.posting.update`
 * in its transaction.
 *
 * It decides NEW shifts: each stores a yes or no when its open is recorded and keeps it. So switching off is always
 * allowed and strands nothing (an open shift that posts finishes posting), and switching on touches no recorded shift.
 *
 * Off -> on FAILS CLOSED while anything is missing: this release allows it at all (`DRAWER_CASH_POSTING`), the books start
 * date is recorded, and the Connector's heartbeat is recent and says that it accepts `drawer_cash`.
 */
import { ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../../audit";
import { UUID_RE_I } from "../../common/ids";
import { latestConnectorEvidence } from "../../connector-health";
import { MembershipRepository, findCallerRoleCode, type ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { latestBooksStart } from "../books-cutover/books-start.store";
import { DRAWER_CASH_KIND } from "./drawer-cash-work-item";
import { DRAWER_CASH_POSTING } from "./drawer-cash.settings";
import { readDrawerCashSwitch, writeDrawerCashSwitch, type DrawerCashSwitch } from "./drawer-cash.store";

const AUDIT_ACTION = "drawer_cash.posting.update";
/** The Connector heartbeat must be this fresh (the count, transfer and purchase switches' window). */
const CONNECTOR_EVIDENCE_MAX_AGE_MS = 15 * 60 * 1000;

export type DrawerCashUnmet =
  | "not_in_this_release"
  | "books_start_not_recorded"
  | "connector_not_seen"
  | "connector_version_unlisted";

export interface DrawerCashCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly context: ResolvedContext;
  readonly requestId: string | null;
}

export interface DrawerCashPostingState {
  readonly enabled: boolean;
  readonly changedAt: string | null;
  readonly changedBy: string | null;
  /** What still stops switching on, in order; empty means ready. */
  readonly unmet: readonly DrawerCashUnmet[];
}

const stateOf = (current: DrawerCashSwitch | null, unmet: readonly DrawerCashUnmet[]): DrawerCashPostingState => ({
  enabled: current?.enabled ?? false,
  changedAt: current?.changedAt.toISOString() ?? null,
  changedBy: current?.changedByUserId ?? null,
  unmet,
});

@Injectable()
export class DrawerCashActivationService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
    @Inject(DRAWER_CASH_POSTING) private readonly postingAllowed: boolean,
  ) {}

  getState(caller: DrawerCashCaller, now: Date = new Date()): Promise<DrawerCashPostingState> {
    return this.run(caller, async (client) =>
      stateOf(await readDrawerCashSwitch(client, caller.tenantId), await this.unmet(client, caller.tenantId, now)),
    );
  }

  setEnabled(caller: DrawerCashCaller, enabled: boolean, now: Date = new Date()): Promise<DrawerCashPostingState> {
    return this.run(caller, async (client) => {
      // Serialises two changes, so each audit row names the true old value.
      await lockPostingFeedSequence(client, caller.tenantId);
      const current = await readDrawerCashSwitch(client, caller.tenantId);
      const unmet = await this.unmet(client, caller.tenantId, now);
      const old = current?.enabled ?? false;
      if (old === enabled) return stateOf(current, unmet);
      if (enabled && unmet.length > 0) {
        throw new ConflictException({
          code: "drawer_cash_posting_readiness_unmet",
          message: "Drawer cash posting cannot be switched on yet.",
          details: { unmet },
        });
      }
      const next = await writeDrawerCashSwitch(client, { tenantId: caller.tenantId, enabled, userId: caller.userId });
      await insertAuditRowInTransaction(client, {
        tenantId: caller.tenantId,
        actorUserId: caller.userId,
        storeId: null,
        action: AUDIT_ACTION,
        targetType: "tenant_drawer_cash_settings",
        targetId: caller.tenantId,
        requestId: caller.requestId !== null && UUID_RE_I.test(caller.requestId) ? caller.requestId : null,
        metadata: { old, new: enabled },
      });
      return stateOf(next, unmet);
    });
  }

  /** One transaction under the caller's tenant, for an owner or a tenant_admin only. */
  private run<T>(caller: DrawerCashCaller, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: caller.tenantId, isPlatformAdmin: false }, async (client) => {
      const role = await findCallerRoleCode(this.memberships, client, { tenantId: caller.tenantId, context: caller.context });
      if (role !== "owner" && role !== "tenant_admin") {
        throw new ForbiddenException({ code: "forbidden", message: "Only an owner or tenant_admin can read or change this switch." });
      }
      return work(client);
    });
  }

  private async unmet(client: PoolClient, tenantId: string, now: Date): Promise<DrawerCashUnmet[]> {
    const start = await latestBooksStart(client, tenantId);
    const { lastSeenAt, acceptedKinds } = await latestConnectorEvidence(client, tenantId);
    const seen = lastSeenAt !== null && now.getTime() - lastSeenAt.getTime() <= CONNECTOR_EVIDENCE_MAX_AGE_MS;
    const checks: ReadonlyArray<readonly [DrawerCashUnmet, boolean]> = [
      ["not_in_this_release", this.postingAllowed],
      ["books_start_not_recorded", start !== null],
      ["connector_not_seen", seen],
      ["connector_version_unlisted", acceptedKinds?.includes(DRAWER_CASH_KIND) === true],
    ];
    return checks.filter(([, met]) => !met).map(([code]) => code);
  }
}
