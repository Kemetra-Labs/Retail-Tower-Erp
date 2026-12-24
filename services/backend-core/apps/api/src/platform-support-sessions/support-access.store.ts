/**
 * Support access grants (RTV-58, migrations 0170 to 0172): the SQL and the audit rows.
 *
 * Plain functions over one `PoolClient`, so a change and its audit row share a
 * transaction. The caller authorises the actor and opens the right context:
 * platform for staff, the tenant's own (never platform) for the shop. The
 * table's guard trigger sets every time and refuses a transition out of order.
 */
import { and, eq, gt, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { alias } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";

import type { SupportAccessEndReason, SupportAccessKind, SupportContactAttempt, SupportRepairGroup } from "@data-pulse-2/db";
import { supportAccessGrants, tenants } from "@data-pulse-2/db/schema";
import { newId } from "@data-pulse-2/shared";

import { bestEffort, type Failure } from "./best-effort";
import type { SupportAccessCursor, SupportAccessStatus } from "./support-access.dto";
import { insertSupportAuditRow } from "./support-session.store";

const repairGrants = alias(supportAccessGrants, "repair_grants");

const SUPPORT_ACCESS_REQUESTED = "platform.support_access.requested";
const SUPPORT_ACCESS_APPROVED = "platform.support_access.approved";
const SUPPORT_ACCESS_ENDED = "platform.support_access.ended";
const SUPPORT_ACCESS_EMERGENCY_STARTED = "platform.support_access.emergency_started";
const SUPPORT_ACCESS_REPORTED = "platform.support_access.reported";
const SUPPORT_ACCESS_REVIEW_CLOSED = "platform.support_access.review_closed";

export interface SupportAccessRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly staff_user_id: string;
  readonly kind: SupportAccessKind;
  readonly repair_group: SupportRepairGroup | null;
  readonly parent_grant_id: string | null;
  readonly reason: string;
  readonly ticket_ref: string | null;
  readonly requested_at: Date;
  readonly request_expires_at: Date | null;
  readonly starts_at: Date | null;
  readonly expires_at: Date | null;
  readonly ended_at: Date | null;
  readonly end_reason: SupportAccessEndReason | null;
  readonly status: SupportAccessStatus;
  /** `requested_at` with microseconds, for the cursor. */
  readonly requested_at_key: string;
  readonly decided_by_user_id: string | null;
  /** The rest is set only on an `emergency`. */
  readonly contact_attempts: readonly SupportContactAttempt[] | null;
  readonly staff_report: string | null;
  readonly reported_at: Date | null;
  readonly reviewed_at: Date | null;
  readonly reviewed_by_user_id: string | null;
}

const STATUS = `CASE WHEN g.ended_at IS NOT NULL THEN 'ended'
       WHEN g.starts_at IS NOT NULL THEN CASE WHEN g.expires_at > clock_timestamp() THEN 'active' ELSE 'expired' END
       WHEN g.request_expires_at > clock_timestamp() THEN 'requested'
       ELSE 'lapsed' END`;

const SELECT_GRANT = `SELECT g.id, g.tenant_id, g.staff_user_id, g.kind, g.repair_group, g.parent_grant_id, g.reason, g.ticket_ref,
       g.requested_at, g.request_expires_at, g.starts_at, g.expires_at, g.ended_at, g.end_reason,
       ${STATUS} AS status,
       to_char(g.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS requested_at_key,
       g.decided_by_user_id, g.contact_attempts, g.staff_report, g.reported_at, g.reviewed_at, g.reviewed_by_user_id
  FROM support_access_grants g`;

/**
 * Whether this role may use the table (its grant script is run by hand).
 * `outdated`: 0170 is applied and 0172 is not.
 */
export async function supportAccessTable(
  client: PoolClient,
): Promise<"usable" | "absent" | "outdated" | "not_permitted"> {
  const { rows } = await client.query<{ present: boolean; current: boolean; permitted: boolean }>(
    `SELECT t.oid IS NOT NULL AS present,
            EXISTS (SELECT 1 FROM pg_attribute a
                     WHERE a.attrelid = t.oid AND a.attname = 'contact_attempts' AND NOT a.attisdropped) AS current,
            COALESCE(has_table_privilege(t.oid, 'SELECT') AND has_table_privilege(t.oid, 'INSERT')
                     AND has_table_privilege(t.oid, 'UPDATE'), false) AS permitted
       FROM (SELECT to_regclass('public.support_access_grants')::oid AS oid) t`,
  );
  const table = rows[0];
  if (table?.present !== true) return "absent";
  if (!table.current) return "outdated";
  return table.permitted ? "usable" : "not_permitted";
}

export interface GrantFilter {
  readonly tenantId?: string | undefined;
  readonly staffUserId?: string | undefined;
  readonly status?: SupportAccessStatus | undefined;
  readonly after?: SupportAccessCursor | undefined;
  readonly limit: number;
}

/** Newest `requested_at` first, then `id` descending. */
export async function listGrants(client: PoolClient, filter: GrantFilter): Promise<SupportAccessRecord[]> {
  const { rows } = await client.query<SupportAccessRecord>(
    `${SELECT_GRANT}
      WHERE ($1::uuid IS NULL OR g.tenant_id = $1::uuid)
        AND ($2::uuid IS NULL OR g.staff_user_id = $2::uuid)
        AND ($3::text IS NULL OR ${STATUS} = $3::text)
        AND ($4::timestamptz IS NULL OR (g.requested_at, g.id) < ($4::timestamptz, $5::uuid))
      ORDER BY g.requested_at DESC, g.id DESC
      LIMIT $6`,
    [
      filter.tenantId ?? null,
      filter.staffUserId ?? null,
      filter.status ?? null,
      filter.after?.at ?? null,
      filter.after?.id ?? null,
      filter.limit,
    ],
  );
  return rows;
}

/** One grant of this tenant or of this staff member, locked until the transaction ends. */
export async function lockGrant(
  client: PoolClient,
  id: string,
  owner: { readonly tenantId: string } | { readonly staffUserId: string },
): Promise<SupportAccessRecord | null> {
  const [column, value] =
    "tenantId" in owner ? ["tenant_id", owner.tenantId] : ["staff_user_id", owner.staffUserId];
  const { rows } = await client.query<SupportAccessRecord>(
    `${SELECT_GRANT} WHERE g.id = $1 AND g.${column} = $2 FOR UPDATE`,
    [id, value],
  );
  return rows[0] ?? null;
}

/** The view grant a repair depends on, held against an end until the transaction ends. Take it before the repair's own lock. */
export async function holdParentOf(client: PoolClient, id: string): Promise<void> {
  await client.query(
    `SELECT 1 FROM support_access_grants p
      WHERE p.id = (SELECT g.parent_grant_id FROM support_access_grants g WHERE g.id = $1) FOR SHARE`,
    [id],
  );
}

/** This staff member's active view grant of this tenant, held against an end until the transaction ends. */
export async function holdActiveView(client: PoolClient, tenantId: string, staffUserId: string): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT g.id FROM support_access_grants g
      WHERE g.tenant_id = $1 AND g.staff_user_id = $2 AND g.kind = 'view'
        AND g.ended_at IS NULL AND g.expires_at > clock_timestamp()
      FOR SHARE`,
    [tenantId, staffUserId],
  );
  return rows[0]?.id ?? null;
}

async function readGrant(client: PoolClient, id: string): Promise<SupportAccessRecord> {
  const { rows } = await client.query<SupportAccessRecord>(`${SELECT_GRANT} WHERE g.id = $1`, [id]);
  return rows[0]!;
}

export async function insertGrant(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly staffUserId: string;
    readonly reason: string;
    readonly ticketRef: string | null;
    readonly repair: { readonly group: SupportRepairGroup; readonly parentId: string } | null;
  },
): Promise<SupportAccessRecord> {
  const id = newId();
  await client.query(
    `INSERT INTO support_access_grants
       (id, tenant_id, staff_user_id, kind, reason, ticket_ref, repair_group, parent_grant_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      input.tenantId,
      input.staffUserId,
      input.repair === null ? "view" : "repair",
      input.reason,
      input.ticketRef,
      input.repair?.group ?? null,
      input.repair?.parentId ?? null,
    ],
  );
  return readGrant(client, id);
}

/** Whether an owner stopped or reviewed an emergency entry into this tenant, by anyone, in the last 24 hours. */
export async function ownerAnsweredEmergencyLately(client: PoolClient, tenantId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM support_access_grants
      WHERE tenant_id = $1 AND kind = 'emergency'
        AND (end_reason = 'stopped_by_owner' AND ended_at > clock_timestamp() - interval '24 hours'
             OR reviewed_at > clock_timestamp() - interval '24 hours')
      LIMIT 1`,
    [tenantId],
  );
  return rows.length > 0;
}

/** Enter without a decision; the table sets the hour. The caller writes the notices in the same transaction. */
export async function insertEmergency(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly staffUserId: string;
    readonly reason: string;
    readonly ticketRef: string | null;
    readonly contactAttempts: readonly SupportContactAttempt[];
  },
): Promise<SupportAccessRecord> {
  const id = newId();
  await client.query(
    `INSERT INTO support_access_grants (id, tenant_id, staff_user_id, kind, reason, ticket_ref, contact_attempts)
     VALUES ($1, $2, $3, 'emergency', $4, $5, $6::jsonb)`,
    [id, input.tenantId, input.staffUserId, input.reason, input.ticketRef, JSON.stringify(input.contactAttempts)],
  );
  return readGrant(client, id);
}

export async function reportEmergency(client: PoolClient, id: string, report: string): Promise<SupportAccessRecord> {
  await client.query(`UPDATE support_access_grants SET staff_report = $2, reported_at = now() WHERE id = $1`, [id, report]);
  return readGrant(client, id);
}

export async function closeEmergencyReview(client: PoolClient, id: string, ownerUserId: string): Promise<SupportAccessRecord> {
  await client.query(
    `UPDATE support_access_grants SET reviewed_at = now(), reviewed_by_user_id = $2 WHERE id = $1`,
    [id, ownerUserId],
  );
  return readGrant(client, id);
}

export async function approveGrant(
  client: PoolClient,
  id: string,
  ownerUserId: string,
  hours: number,
): Promise<SupportAccessRecord> {
  await client.query(
    `UPDATE support_access_grants
        SET decided_at = now(), decided_by_user_id = $2, starts_at = now(),
            expires_at = now() + make_interval(hours => $3::int)
      WHERE id = $1`,
    [id, ownerUserId, hours],
  );
  return readGrant(client, id);
}

export async function declineGrant(client: PoolClient, id: string, ownerUserId: string): Promise<SupportAccessRecord> {
  await client.query(
    `UPDATE support_access_grants
        SET decided_at = now(), decided_by_user_id = $2, ended_at = now(), end_reason = 'declined'
      WHERE id = $1`,
    [id, ownerUserId],
  );
  return readGrant(client, id);
}

/** End one grant. The open repairs of a view end with it; the caller audits them. */
export async function endGrant(
  client: PoolClient,
  id: string,
  reason: Exclude<SupportAccessEndReason, "declined" | "tenant_suspended">,
): Promise<{ readonly ended: SupportAccessRecord; readonly repairs: readonly AuditedGrant[] }> {
  await client.query(`UPDATE support_access_grants SET ended_at = now(), end_reason = $2 WHERE id = $1`, [id, reason]);
  const { rows: repairs } = await client.query<AuditedGrant>(
    `UPDATE support_access_grants SET ended_at = now(), end_reason = $2
      WHERE parent_grant_id = $1 AND ended_at IS NULL
        AND COALESCE(expires_at, request_expires_at) > clock_timestamp()
      RETURNING ${AUDITED}`,
    [id, reason],
  );
  return { ended: await readGrant(client, id), repairs };
}

/**
 * Whether this staff member may view this tenant now, or do this group of
 * repairs in it: an active grant of an active tenant, and for a repair its view
 * grant too. An emergency entry covers `view` and `tills` by itself. For a transaction of its own: it gives up quickly rather than hold
 * a pool client while the table is locked.
 */
export async function hasActiveGrant(
  client: PoolClient,
  tenantId: string,
  staffUserId: string,
  access: "view" | SupportRepairGroup,
): Promise<boolean> {
  await client.query("SELECT set_config('lock_timeout', '250ms', true), set_config('statement_timeout', '1s', true)");
  const live = (grant: typeof supportAccessGrants | typeof repairGrants): SQL | undefined =>
    and(
      eq(grant.tenantId, tenantId),
      eq(grant.staffUserId, staffUserId),
      isNull(grant.endedAt),
      gt(grant.expiresAt, sql`clock_timestamp()`),
    );
  const entries = drizzle(client)
    .select({ id: supportAccessGrants.id })
    .from(supportAccessGrants)
    .innerJoin(tenants, eq(tenants.id, supportAccessGrants.tenantId))
    .$dynamic();
  const entry = and(live(supportAccessGrants), eq(tenants.status, "active"), isNull(tenants.deletedAt));
  const isEmergency = eq(supportAccessGrants.kind, "emergency");
  const isView = eq(supportAccessGrants.kind, "view");
  const rows =
    access === "view"
      ? await entries.where(and(entry, or(isView, isEmergency))).limit(1)
      : await entries
          .leftJoin(
            repairGrants,
            and(eq(repairGrants.parentGrantId, supportAccessGrants.id), eq(repairGrants.repairGroup, access), live(repairGrants)),
          )
          .where(and(entry, or(and(isView, isNotNull(repairGrants.id)), access === "tills" ? isEmergency : undefined)))
          .limit(1);
  return rows.length > 0;
}

// ----- Audit rows (`SupportAccessAuditMetadata`; never the free-text reason) -----

interface SupportAccessActor {
  readonly kind: "platform_admin" | "shop_owner";
  readonly userId: string;
  readonly requestId: string | null;
}

type AuditedGrant = Pick<SupportAccessRecord, "id" | "tenant_id" | "kind" | "repair_group" | "end_reason">;
const AUDITED = "id, tenant_id, kind, repair_group, end_reason";

async function record(
  client: PoolClient,
  action: string,
  grant: AuditedGrant,
  actor: SupportAccessActor,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  await insertSupportAuditRow(client, {
    tenantId: grant.tenant_id,
    actorUserId: actor.userId,
    ...(actor.kind === "shop_owner" ? { actorLabel: null } : {}),
    action,
    requestId: actor.requestId,
    metadata: {
      actor_kind: actor.kind,
      outcome: "succeeded",
      grant_id: grant.id,
      kind: grant.kind,
      ...(grant.repair_group === null ? {} : { repair_group: grant.repair_group }),
      ...extra,
    },
  });
}

export function recordRequested(client: PoolClient, grant: AuditedGrant, actor: SupportAccessActor): Promise<void> {
  return record(client, SUPPORT_ACCESS_REQUESTED, grant, actor);
}

export function recordApproved(
  client: PoolClient,
  grant: AuditedGrant,
  actor: SupportAccessActor,
  hours: number,
): Promise<void> {
  return record(client, SUPPORT_ACCESS_APPROVED, grant, actor, { duration_hours: hours });
}

export function recordEmergencyStarted(client: PoolClient, grant: AuditedGrant, actor: SupportAccessActor): Promise<void> {
  return record(client, SUPPORT_ACCESS_EMERGENCY_STARTED, grant, actor);
}

export function recordReported(client: PoolClient, grant: AuditedGrant, actor: SupportAccessActor): Promise<void> {
  return record(client, SUPPORT_ACCESS_REPORTED, grant, actor);
}

export function recordReviewClosed(client: PoolClient, grant: AuditedGrant, actor: SupportAccessActor): Promise<void> {
  return record(client, SUPPORT_ACCESS_REVIEW_CLOSED, grant, actor);
}

/** One row per grant ended, in the given order. */
export async function recordEnded(
  client: PoolClient,
  grants: readonly AuditedGrant[],
  actor: SupportAccessActor,
): Promise<void> {
  for (const grant of grants) {
    await record(client, SUPPORT_ACCESS_ENDED, grant, actor, { end_reason: grant.end_reason });
  }
}

/**
 * End every open grant of a tenant that stops being, or is about to become,
 * active. Runs in the caller's transaction, under a platform context, after it
 * locked the tenant row. Without the table there is nothing to end; without
 * permission on it the caller goes on and logs the returned reason.
 */
export async function endGrantsOfTenant(
  client: PoolClient,
  tenantId: string,
  by: { readonly actorUserId: string; readonly requestId: string | null },
): Promise<Failure | null> {
  const table = await supportAccessTable(client);
  if (table !== "usable") return table === "absent" ? null : table;
  const endOpen = async (kind: SupportAccessKind): Promise<AuditedGrant[]> =>
    (
      await client.query<AuditedGrant>(
        `UPDATE support_access_grants SET ended_at = now(), end_reason = 'tenant_suspended'
          WHERE tenant_id = $1 AND kind = $2 AND ended_at IS NULL
            AND COALESCE(expires_at, request_expires_at) > clock_timestamp()
          RETURNING ${AUDITED}`,
        [tenantId, kind],
      )
    ).rows;
  // A view before its repairs, the order a stop locks them in.
  const ended = [...(await endOpen("view")), ...(await endOpen("repair")), ...(await endOpen("emergency"))];
  const actor: SupportAccessActor = { kind: "platform_admin", userId: by.actorUserId, requestId: by.requestId };
  await recordEnded(client, ended, actor);
  return null;
}

/** `endGrantsOfTenant` that never fails the caller: a suspension or deletion must not depend on it. */
export function tryEndGrantsOfTenant(
  client: PoolClient,
  tenantId: string,
  by: { readonly actorUserId: string; readonly requestId: string | null },
): Promise<Failure | null> {
  return bestEffort(client, () => endGrantsOfTenant(client, tenantId, by));
}
