/**
 * SupportAccessService: the requests, answers and lists of `support-access.openapi.yaml`
 * (RTV-58). Staff ask for access to a shop; its owner approves, declines or
 * stops it. It records permission only: it does not change what any other
 * route admits.
 *
 * Staff side: `users.is_platform_admin`, own grants only, platform context.
 * Shop side: a real, active `owner` membership (or `tenant_admin`, to read),
 * looked up here in the change's own transaction. A staff account is refused,
 * member or not, by the flag read when the request was authenticated: staff
 * and shop logins are separate (owner decision 2026-12-23). `RolesGuard` is not used, because it lets a platform admin
 * through. The shop side never runs with the platform setting.
 *
 * A `repair` is the owner's second yes for one group of technical repairs. It
 * needs the same staff member's active `view` grant and ends with it. An
 * `emergency` starts in SupportEmergencyService; it is listed, ended and stopped here.
 *
 * Without migrations 0170 to 0172 or the hand-run grants every operation is a 503.
 */
import { Logger, type ConflictException } from "@nestjs/common";

import type { Principal } from "../auth";
import type { ResolvedContext } from "../context";
import { isCoolingOff } from "./owner-recovery.store";
import {
  pageOf,
  shopBodies,
  shopBody,
  staffBodies,
  staffBody,
  type GrantPage,
  type ShopGrantBody,
  type StaffGrantBody,
} from "./support-access.bodies";
import { alreadyOpen, conflict, forbidden, isPgError, notFound, SupportAccessCallers, type ShopCaller } from "./support-access.callers";
import type {
  ListOwnSupportAccessQuery,
  ListShopSupportAccessQuery,
  RequestSupportAccessInput,
} from "./support-access.dto";
import {
  approveGrant,
  declineGrant,
  endGrant,
  holdActiveView,
  holdParentOf,
  insertGrant,
  listGrants,
  lockGrant,
  recordApproved,
  recordEnded,
  recordRequested,
  type SupportAccessRecord,
} from "./support-access.store";
import { tryNotifyRequest } from "./support-notice.store";

export class SupportAccessService extends SupportAccessCallers {
  private readonly logger = new Logger(SupportAccessService.name);

  // ----- staff -------------------------------------------------------------

  async listOwn(principal: Principal | undefined, query: ListOwnSupportAccessQuery): Promise<GrantPage<StaffGrantBody>> {
    const staffUserId = await this.requireStaff(principal);
    return this.asStaff(async (client) => {
      const rows = await listGrants(client, {
        staffUserId,
        tenantId: query.tenant_id,
        status: query.status,
        after: query.cursor,
        limit: query.limit + 1,
      });
      const { served, next_cursor } = pageOf(rows, query.limit);
      return { items: await staffBodies(client, served), next_cursor };
    });
  }

  async request(
    principal: Principal | undefined,
    input: RequestSupportAccessInput,
    requestId: string | null,
  ): Promise<StaffGrantBody> {
    const staffUserId = await this.requireStaff(principal);
    try {
      return await this.asStaff(async (client) => {
        await this.requireEnterable(client, input.tenant_id, staffUserId);
        const parentId =
          input.kind === "repair" ? await holdActiveView(client, input.tenant_id, staffUserId) : null;
        if (input.kind === "repair" && parentId === null) throw viewRequired();
        const grant = await insertGrant(client, {
          tenantId: input.tenant_id,
          staffUserId,
          reason: input.reason,
          ticketRef: input.ticket_ref ?? null,
          repair: input.kind === "repair" && parentId !== null ? { group: input.repair_group, parentId } : null,
        }).catch((err: unknown) => {
          // The view expired between our check and the insert.
          throw parentId !== null && isPgError(err, "42501") ? viewRequired() : err;
        });
        await recordRequested(client, grant, { kind: "platform_admin", userId: staffUserId, requestId });
        const untold = await tryNotifyRequest(client, input.tenant_id, grant.id);
        if (untold !== null) this.logger.warn(`No notice for support access request ${grant.id} (${untold})`);
        return staffBody(client, grant);
      });
    } catch (err) {
      throw alreadyOpen(err) ?? err;
    }
  }

  withdraw(principal: Principal | undefined, id: string, requestId: string | null): Promise<StaffGrantBody> {
    return this.endOwn(principal, id, requestId, "requested");
  }

  end(principal: Principal | undefined, id: string, requestId: string | null): Promise<StaffGrantBody> {
    return this.endOwn(principal, id, requestId, "active");
  }

  private async endOwn(
    principal: Principal | undefined,
    id: string,
    requestId: string | null,
    from: "requested" | "active",
  ): Promise<StaffGrantBody> {
    const staffUserId = await this.requireStaff(principal);
    return this.asStaff(async (client) => {
      requireStatus(await lockGrant(client, id, { staffUserId }), from);
      const { ended, repairs } = await orStale(
        from,
        endGrant(client, id, from === "requested" ? "withdrawn" : "ended_by_staff"),
      );
      await recordEnded(client, [ended, ...repairs], { kind: "platform_admin", userId: staffUserId, requestId });
      return staffBody(client, ended);
    });
  }

  // ----- shop --------------------------------------------------------------

  async listShop(context: ResolvedContext | undefined, query: ListShopSupportAccessQuery): Promise<GrantPage<ShopGrantBody>> {
    return this.asShop(context, ["owner", "tenant_admin"], async (client, { tenantId }) => {
      const rows = await listGrants(client, {
        tenantId,
        status: query.status,
        after: query.cursor,
        limit: query.limit + 1,
      });
      const { served, next_cursor } = pageOf(rows, query.limit);
      return { items: await shopBodies(client, served), next_cursor };
    });
  }

  approve(
    context: ResolvedContext | undefined,
    id: string,
    hours: number,
    requestId: string | null,
  ): Promise<ShopGrantBody> {
    return this.asShop(context, ["owner"], async (client, caller) => {
      if ((await this.memberships.lockTenantStatus(caller.tenantId, client)) !== "active") throw notFound();
      await holdParentOf(client, id);
      const grant = requireUndecidedByOther(await lockGrant(client, id, caller), caller);
      if (await isCoolingOff(client, caller.tenantId, grant.staff_user_id)) {
        throw conflict("recovery_cooling_off", "This staff member added an owner to this shop in the last 7 days; another one must ask");
      }
      const approved = await orStale("requested", approveGrant(client, id, caller.userId, hours));
      await recordApproved(client, approved, { kind: "shop_owner", userId: caller.userId, requestId }, hours);
      return shopBody(client, approved);
    });
  }

  decline(context: ResolvedContext | undefined, id: string, requestId: string | null): Promise<ShopGrantBody> {
    return this.asShop(context, ["owner"], async (client, caller) => {
      requireUndecidedByOther(await lockGrant(client, id, caller), caller);
      const declined = await orStale("requested", declineGrant(client, id, caller.userId));
      await recordEnded(client, [declined], { kind: "shop_owner", userId: caller.userId, requestId });
      return shopBody(client, declined);
    });
  }

  stop(context: ResolvedContext | undefined, id: string, requestId: string | null): Promise<ShopGrantBody> {
    return this.asShop(context, ["owner"], async (client, caller) => {
      requireStatus(await lockGrant(client, id, caller), "active");
      const { ended: stopped, repairs } = await orStale("active", endGrant(client, id, "stopped_by_owner"));
      await recordEnded(client, [stopped, ...repairs], { kind: "shop_owner", userId: caller.userId, requestId });
      return shopBody(client, stopped);
    });
  }
}

function requireStatus(grant: SupportAccessRecord | null, status: "requested" | "active"): SupportAccessRecord {
  if (grant === null) throw notFound();
  if (grant.status !== status) throw stale(status);
  return grant;
}

function requireUndecidedByOther(grant: SupportAccessRecord | null, caller: ShopCaller): SupportAccessRecord {
  if (grant?.staff_user_id === caller.userId) throw forbidden("You cannot decide on your own request");
  return requireStatus(grant, "requested");
}

/**
 * The table's guard refuses (42501) a grant that lapsed or expired, or an owner
 * who lost the role, between our check and the write. The caller's view is
 * stale: the same 409. A missing table permission was ruled out before.
 */
async function orStale<T>(from: "requested" | "active", write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    throw isPgError(err, "42501") ? stale(from) : err;
  }
}

function stale(expected: "requested" | "active"): ConflictException {
  return expected === "requested"
    ? conflict("support_access_not_pending", "The request was already answered, withdrawn or lapsed")
    : conflict("support_access_not_active", "The access is not active");
}

function viewRequired(): ConflictException {
  return conflict("support_view_required", "Ask for a repair while you have active view access for this tenant");
}
