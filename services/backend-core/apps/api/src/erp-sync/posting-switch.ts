/**
 * A tenant switch that lets one kind of posting go to ERPNext (drawer cash, RTV-111; hand write-offs, RTV-32). The
 * runtime only: no contract has an operation for it, so there is no HTTP surface (the purchase posting precedent,
 * RT-1691). No row reads off. Each change writes its audit row in its transaction.
 *
 * Off -> on FAILS CLOSED while anything is missing: this release allows it at all, the books start date is recorded, and
 * the Connector's heartbeat is recent and says that it accepts the kind.
 */
import { ConflictException, ForbiddenException } from "@nestjs/common";
import { lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../audit";
import { UUID_RE_I } from "../common/ids";
import { latestConnectorEvidence } from "../connector-health";
import { findCallerRoleCode, type MembershipRepository, type ResolvedContext } from "../context";
import { latestBooksStart } from "./books-cutover/books-start.store";

/** The Connector heartbeat must be this fresh (the count, transfer and purchase switches' window). */
const CONNECTOR_EVIDENCE_MAX_AGE_MS = 15 * 60 * 1000;

export type PostingSwitchTable = "tenant_drawer_cash_settings" | "tenant_write_off_posting_settings";

export interface PostingSwitch {
  readonly enabled: boolean;
  readonly changedAt: Date;
  readonly changedByUserId: string;
}

export type PostingSwitchUnmet =
  | "not_in_this_release"
  | "books_start_not_recorded"
  | "connector_not_seen"
  | "connector_version_unlisted";

export interface PostingSwitchCaller {
  readonly tenantId: string;
  readonly userId: string;
  readonly context: ResolvedContext;
  readonly requestId: string | null;
}

export interface PostingSwitchState {
  readonly enabled: boolean;
  readonly changedAt: string | null;
  readonly changedBy: string | null;
  /** What still stops switching on, in order; empty means ready. */
  readonly unmet: readonly PostingSwitchUnmet[];
}

type Queryable = Pick<PoolClient, "query">;

interface SwitchRow {
  readonly posting_enabled: boolean;
  readonly posting_changed_at: Date;
  readonly posting_changed_by: string;
}

const COLUMNS = "posting_enabled, posting_changed_at, posting_changed_by";

const toSwitch = (row: SwitchRow): PostingSwitch => ({
  enabled: row.posting_enabled,
  changedAt: row.posting_changed_at,
  changedByUserId: row.posting_changed_by,
});

export async function readPostingSwitch(
  client: Queryable,
  table: PostingSwitchTable,
  tenantId: string,
): Promise<PostingSwitch | null> {
  const r = await client.query<SwitchRow>(`SELECT ${COLUMNS} FROM ${table} WHERE tenant_id = $1`, [tenantId]);
  return r.rows[0] ? toSwitch(r.rows[0]) : null;
}

async function writePostingSwitch(
  client: Queryable,
  table: PostingSwitchTable,
  next: { readonly tenantId: string; readonly enabled: boolean; readonly userId: string },
): Promise<PostingSwitch> {
  const r = await client.query<SwitchRow>(
    `INSERT INTO ${table} (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET posting_enabled = EXCLUDED.posting_enabled,
           posting_changed_at = EXCLUDED.posting_changed_at,
           posting_changed_by = EXCLUDED.posting_changed_by
     RETURNING ${COLUMNS}`,
    [next.tenantId, next.enabled, next.userId],
  );
  return toSwitch(r.rows[0]!);
}

const stateOf = (current: PostingSwitch | null, unmet: readonly PostingSwitchUnmet[]): PostingSwitchState => ({
  enabled: current?.enabled ?? false,
  changedAt: current?.changedAt.toISOString() ?? null,
  changedBy: current?.changedByUserId ?? null,
  unmet,
});

/** What one switch is about. */
export interface PostingSwitchSpec {
  readonly table: PostingSwitchTable;
  /** The kind the Connector must say it accepts. */
  readonly kind: string;
  readonly auditAction: string;
  readonly unmetCode: string;
  readonly unmetMessage: string;
}

export abstract class TenantPostingSwitchService {
  protected constructor(
    private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
    private readonly postingAllowed: boolean,
    private readonly spec: PostingSwitchSpec,
  ) {}

  getState(caller: PostingSwitchCaller, now: Date = new Date()): Promise<PostingSwitchState> {
    return this.run(caller, async (client) =>
      stateOf(await readPostingSwitch(client, this.spec.table, caller.tenantId), await this.unmet(client, caller.tenantId, now)),
    );
  }

  setEnabled(caller: PostingSwitchCaller, enabled: boolean, now: Date = new Date()): Promise<PostingSwitchState> {
    const { table, auditAction, unmetCode, unmetMessage } = this.spec;
    return this.run(caller, async (client) => {
      // Serialises two changes, so each audit row names the true old value.
      await lockPostingFeedSequence(client, caller.tenantId);
      const current = await readPostingSwitch(client, table, caller.tenantId);
      const unmet = await this.unmet(client, caller.tenantId, now);
      const old = current?.enabled ?? false;
      if (old === enabled) return stateOf(current, unmet);
      if (enabled && unmet.length > 0) {
        throw new ConflictException({ code: unmetCode, message: unmetMessage, details: { unmet } });
      }
      const next = await writePostingSwitch(client, table, { tenantId: caller.tenantId, enabled, userId: caller.userId });
      await insertAuditRowInTransaction(client, {
        tenantId: caller.tenantId,
        actorUserId: caller.userId,
        storeId: null,
        action: auditAction,
        targetType: table,
        targetId: caller.tenantId,
        requestId: caller.requestId !== null && UUID_RE_I.test(caller.requestId) ? caller.requestId : null,
        metadata: { old, new: enabled },
      });
      return stateOf(next, unmet);
    });
  }

  /** One transaction under the caller's tenant, for an owner or a tenant_admin only. */
  private run<T>(caller: PostingSwitchCaller, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: caller.tenantId, isPlatformAdmin: false }, async (client) => {
      const role = await findCallerRoleCode(this.memberships, client, { tenantId: caller.tenantId, context: caller.context });
      if (role !== "owner" && role !== "tenant_admin") {
        throw new ForbiddenException({ code: "forbidden", message: "Only an owner or tenant_admin can read or change this switch." });
      }
      return work(client);
    });
  }

  private async unmet(client: PoolClient, tenantId: string, now: Date): Promise<PostingSwitchUnmet[]> {
    const start = await latestBooksStart(client, tenantId);
    const { lastSeenAt, acceptedKinds } = await latestConnectorEvidence(client, tenantId);
    const seen = lastSeenAt !== null && now.getTime() - lastSeenAt.getTime() <= CONNECTOR_EVIDENCE_MAX_AGE_MS;
    const checks: ReadonlyArray<readonly [PostingSwitchUnmet, boolean]> = [
      ["not_in_this_release", this.postingAllowed],
      ["books_start_not_recorded", start !== null],
      ["connector_not_seen", seen],
      ["connector_version_unlisted", acceptedKinds?.includes(this.spec.kind) === true],
    ];
    return checks.filter(([, met]) => !met).map(([code]) => code);
  }
}
