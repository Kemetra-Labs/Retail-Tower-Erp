/**
 * The shop's side of `owner-recovery.openapi.yaml` (RTV-58): an owner or tenant admin sees the
 * recoveries of the shop and stops one. Never staff. Staff's side is in `memberships`.
 */
import { ServiceUnavailableException, type ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";

import type { ResolvedContext } from "../context";
import { shopRecoveryBodies, type ShopOwnerRecoveryBody } from "./owner-recovery.bodies";
import { endOwnerRecovery, listOwnerRecoveries, lockOwnerRecovery, ownerRecoveryTable } from "./owner-recovery.store";
import { conflict, forbidden, isPgError, notFound, SupportAccessCallers } from "./support-access.callers";

const ROLES = ["owner", "tenant_admin"];

export class ShopOwnerRecoveryService extends SupportAccessCallers {
  protected override requireAvailable(client: PoolClient): Promise<void> {
    return requireOwnerRecovery(client, "endable");
  }

  list(context: ResolvedContext | undefined): Promise<{ readonly items: readonly ShopOwnerRecoveryBody[] }> {
    return this.asShop(context, ROLES, async (client, { tenantId }) => ({
      items: await shopRecoveryBodies(client, await listOwnerRecoveries(client, tenantId)),
    }));
  }

  cancel(context: ResolvedContext | undefined, id: string, requestId: string | null): Promise<ShopOwnerRecoveryBody> {
    return this.asShop(context, ROLES, async (client, { tenantId, userId }) => {
      const recovery = await lockOwnerRecovery(client, tenantId, { id });
      if (recovery === null) throw notFound();
      if (isClosed(recovery) || recovery.lapsed) throw recoveryClosed();
      const ended = await endOwnerRecovery(client, recovery, "cancelled_by_shop", { userId, label: null, requestId }).catch((err: unknown) => {
        // The caller lost the role between our check and the write.
        throw isPgError(err, "42501") ? forbidden("This needs the shop's owner or tenant admin") : err;
      });
      return (await shopRecoveryBodies(client, [ended]))[0]!;
    });
  }
}

export function isClosed(recovery: { readonly status: string }): boolean {
  return recovery.status === "accepted" || recovery.status === "ended";
}

export function recoveryClosed(): ConflictException {
  return conflict("owner_recovery_closed", "This recovery was accepted or has ended");
}

export async function requireOwnerRecovery(client: PoolClient, need: "endable" | "usable"): Promise<void> {
  if (!(await ownerRecoveryTable(client))[need]) throw recoveryUnavailable();
}

export function recoveryUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: "owner_recovery_unavailable",
    message: "Restoring a lost owner is not available on this server",
  });
}
