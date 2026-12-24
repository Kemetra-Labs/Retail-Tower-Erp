/** The bodies of `owner-recovery.openapi.yaml` (RTV-58), as staff and as the shop see a recovery. */
import type { PoolClient } from "pg";

import type { OwnerRecoveryProof, OwnerRecoveryRecord } from "./owner-recovery.store";
import { shownNames } from "./support-access.bodies";

export interface ShopOwnerRecoveryBody {
  readonly id: string;
  readonly status: OwnerRecoveryRecord["status"];
  readonly wait_hours: number;
  readonly started_at: string;
  readonly ready_at: string | null;
  readonly completed_at: string | null;
  readonly accepted_at: string | null;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
  readonly lost_owner_name: string | null;
  readonly started_by_name: string | null;
}
export interface OwnerRecoveryBody extends ShopOwnerRecoveryBody {
  readonly tenant_id: string;
  readonly lost_owner_user_id: string;
  readonly new_owner_email: string | null;
  readonly reason: string;
  readonly ticket_ref: string | null;
  readonly proof: OwnerRecoveryProof;
}

export async function shopRecoveryBodies(
  client: PoolClient,
  recoveries: readonly OwnerRecoveryRecord[],
): Promise<ShopOwnerRecoveryBody[]> {
  const nameOf = await shownNames(client, recoveries.flatMap((r) => [r.lost_owner_user_id, r.started_by_user_id]));
  return recoveries.map((r) => ({
    id: r.id,
    status: r.lapsed ? "ended" : r.status,
    wait_hours: r.wait_hours,
    started_at: r.started_at.toISOString(),
    ready_at: r.ready_at?.toISOString() ?? null,
    completed_at: r.completed_at?.toISOString() ?? null,
    accepted_at: r.accepted_at?.toISOString() ?? null,
    ended_at: r.ended_at?.toISOString() ?? null,
    end_reason: r.lapsed ? "lapsed" : r.end_reason,
    lost_owner_name: nameOf(r.lost_owner_user_id),
    started_by_name: nameOf(r.started_by_user_id),
  }));
}

export async function staffRecoveryBodies(
  client: PoolClient,
  recoveries: readonly OwnerRecoveryRecord[],
): Promise<OwnerRecoveryBody[]> {
  const shared = await shopRecoveryBodies(client, recoveries);
  return recoveries.map((r, i) => ({
    ...shared[i]!,
    tenant_id: r.tenant_id,
    lost_owner_user_id: r.lost_owner_user_id,
    new_owner_email: r.new_owner_email,
    reason: r.reason,
    ticket_ref: r.ticket_ref,
    proof: r.proof,
  }));
}
