/** What a staff member changed on a shop's tills during an emergency entry (RTV-58), from the audit rows. */
import { and, desc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import { auditEvents } from "@data-pulse-2/db/schema";

import type { SupportAccessRecord } from "./support-access.store";

export interface TillAction {
  readonly action: "till_revoked" | "till_retired" | "pairing_code_cancelled";
  readonly at: string;
  readonly target_id: string;
}

export const TILL_ACTIONS_MAX = 50;
const TILL_ACTION_NAMES: Readonly<Record<string, TillAction["action"]>> = {
  "pos.device.revoked": "till_revoked",
  "pos.device.retired": "till_retired",
  "pos.device.pairing_code.cancelled": "pairing_code_cancelled",
};

/** By grant id, newest first, one more than is shown. */
export async function tillActionsOf(
  client: PoolClient,
  emergencies: readonly SupportAccessRecord[],
): Promise<ReadonlyMap<string, readonly TillAction[]>> {
  const byGrant = new Map<string, readonly TillAction[]>();
  // sequential: one connection, and emergency entries are few.
  for (const grant of emergencies) byGrant.set(grant.id, await tillActionsDuring(client, grant));
  return byGrant;
}

async function tillActionsDuring(client: PoolClient, grant: SupportAccessRecord): Promise<TillAction[]> {
  const rows = await drizzle(client)
    .select({ action: auditEvents.action, at: auditEvents.occurredAt, targetId: auditEvents.targetId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.tenantId, grant.tenant_id),
        eq(auditEvents.actorUserId, grant.staff_user_id),
        inArray(auditEvents.action, Object.keys(TILL_ACTION_NAMES)),
        isNotNull(auditEvents.targetId),
        gte(auditEvents.occurredAt, grant.starts_at!),
        lte(auditEvents.occurredAt, grant.ended_at ?? grant.expires_at!),
      ),
    )
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(TILL_ACTIONS_MAX + 1);
  return rows.map((row) => ({
    action: TILL_ACTION_NAMES[row.action]!,
    at: row.at.toISOString(),
    target_id: row.targetId!,
  }));
}
