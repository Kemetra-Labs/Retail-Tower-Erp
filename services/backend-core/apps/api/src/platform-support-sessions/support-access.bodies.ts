/** The bodies of `support-access.openapi.yaml` (RTV-58), as staff and as the shop see a grant. */
import type { PoolClient } from "pg";

import type { SupportContactAttempt } from "@data-pulse-2/db";

import { userDisplayNames } from "../auth";
import { encodeSupportAccessCursor, type SupportAccessStatus } from "./support-access.dto";
import type { SupportAccessRecord } from "./support-access.store";
import { grantsWithOverdueNotice } from "./support-notice.store";
import { TILL_ACTIONS_MAX, tillActionsOf, type TillAction } from "./support-till-actions";

interface GrantBody {
  readonly id: string;
  readonly kind: string;
  readonly repair_group: string | null;
  readonly parent_grant_id: string | null;
  readonly status: SupportAccessStatus;
  readonly reason: string;
  readonly ticket_ref: string | null;
  readonly requested_at: string;
  readonly request_expires_at: string | null;
  readonly starts_at: string | null;
  readonly expires_at: string | null;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
}
/** What both sides see of an emergency entry. */
interface EmergencyBody {
  readonly contact_attempts: readonly SupportContactAttempt[];
  readonly report: string | null;
  readonly reported_at: string | null;
  readonly needs_review: boolean;
  readonly reviewed_at: string | null;
}
export interface StaffGrantBody extends GrantBody {
  readonly tenant_id: string;
  readonly emergency?: EmergencyBody & { readonly notice_overdue: boolean };
}
export interface ShopGrantBody extends GrantBody {
  readonly staff_name: string | null;
  readonly decided_by_name: string | null;
  readonly emergency?: EmergencyBody & {
    readonly reviewed_by_name: string | null;
    readonly till_actions: readonly TillAction[];
    readonly till_actions_truncated: boolean;
  };
}
export interface GrantPage<T> {
  readonly items: readonly T[];
  readonly next_cursor: string | null;
}

export async function hasShownName(client: PoolClient, userId: string): Promise<boolean> {
  return shownName((await userDisplayNames(client, [userId])).get(userId)) !== null;
}

/** The names of these users as the other side may see them. */
export async function shownNames(client: PoolClient, userIds: readonly string[]): Promise<(userId: string | null) => string | null> {
  const names = await userDisplayNames(client, userIds);
  return (userId) => (userId === null ? null : shownName(names.get(userId)));
}

/** A name fit to show the other side: with something visible in it, and never an email address. */
function shownName(name: string | undefined): string | null {
  const trimmed = (name ?? "").trim();
  return !/[^\p{C}\p{Z}\p{DI}\u2800]/u.test(trimmed) || trimmed.includes("@") ? null : trimmed;
}

function grantBody(grant: SupportAccessRecord): GrantBody {
  return {
    id: grant.id,
    kind: grant.kind,
    repair_group: grant.repair_group,
    parent_grant_id: grant.parent_grant_id,
    status: grant.status,
    reason: grant.reason,
    ticket_ref: grant.ticket_ref,
    requested_at: grant.requested_at.toISOString(),
    request_expires_at: grant.request_expires_at?.toISOString() ?? null,
    starts_at: grant.starts_at?.toISOString() ?? null,
    expires_at: grant.expires_at?.toISOString() ?? null,
    ended_at: grant.ended_at?.toISOString() ?? null,
    end_reason: grant.end_reason,
  };
}

function emergencyBody(grant: SupportAccessRecord): EmergencyBody {
  return {
    contact_attempts: grant.contact_attempts ?? [],
    report: grant.staff_report,
    reported_at: grant.reported_at?.toISOString() ?? null,
    needs_review: isOver(grant) && grant.reviewed_at === null,
    reviewed_at: grant.reviewed_at?.toISOString() ?? null,
  };
}

/** The access started and is over. */
export function isOver(grant: SupportAccessRecord): boolean {
  return grant.status === "ended" || grant.status === "expired";
}

export async function staffBodies(client: PoolClient, grants: readonly SupportAccessRecord[]): Promise<StaffGrantBody[]> {
  const overdue = await grantsWithOverdueNotice(client, emergenciesOf(grants).map((g) => g.id));
  return grants.map((grant) => ({
    tenant_id: grant.tenant_id,
    ...grantBody(grant),
    ...(grant.kind === "emergency"
      ? { emergency: { ...emergencyBody(grant), notice_overdue: overdue.has(grant.id) } }
      : {}),
  }));
}

export async function staffBody(client: PoolClient, grant: SupportAccessRecord): Promise<StaffGrantBody> {
  return (await staffBodies(client, [grant]))[0]!;
}

export async function shopBodies(client: PoolClient, grants: readonly SupportAccessRecord[]): Promise<ShopGrantBody[]> {
  const nameOf = await shownNames(
    client,
    grants.flatMap((g) => [g.staff_user_id, g.decided_by_user_id, g.reviewed_by_user_id].filter((id) => id !== null)),
  );
  const tills = await tillActionsOf(client, emergenciesOf(grants));
  return grants.map((grant) => ({
    staff_name: nameOf(grant.staff_user_id),
    decided_by_name: nameOf(grant.decided_by_user_id),
    ...grantBody(grant),
    ...(grant.kind === "emergency"
      ? {
          emergency: {
            ...emergencyBody(grant),
            reviewed_by_name: nameOf(grant.reviewed_by_user_id),
            till_actions: (tills.get(grant.id) ?? []).slice(0, TILL_ACTIONS_MAX),
            till_actions_truncated: (tills.get(grant.id) ?? []).length > TILL_ACTIONS_MAX,
          },
        }
      : {}),
  }));
}

export async function shopBody(client: PoolClient, grant: SupportAccessRecord): Promise<ShopGrantBody> {
  return (await shopBodies(client, [grant]))[0]!;
}

function emergenciesOf(grants: readonly SupportAccessRecord[]): readonly SupportAccessRecord[] {
  return grants.filter((grant) => grant.kind === "emergency");
}

/** One row more than `limit` was read, to know whether another page follows. */
export function pageOf(
  rows: readonly SupportAccessRecord[],
  limit: number,
): { readonly served: readonly SupportAccessRecord[]; readonly next_cursor: string | null } {
  const served = rows.slice(0, limit);
  const last = served.at(-1);
  return {
    served,
    next_cursor:
      rows.length > limit && last ? encodeSupportAccessCursor({ at: last.requested_at_key, id: last.id }) : null,
  };
}
