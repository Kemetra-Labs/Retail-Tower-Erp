/**
 * SupportAccessService: the eight operations of `support-access.openapi.yaml`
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
 * needs the same staff member's active `view` grant and ends with it.
 *
 * Without migrations 0170 and 0171 or the hand-run grants every operation is a 503.
 */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { runWithTenantContext } from "@data-pulse-2/db";

import { userDisplayNames, type Principal } from "../auth";
import type { MembershipRepository, ResolvedContext } from "../context";
import {
  encodeSupportAccessCursor,
  type ListOwnSupportAccessQuery,
  type ListShopSupportAccessQuery,
  type RequestSupportAccessInput,
  type SupportAccessStatus,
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
  supportAccessTable,
  type SupportAccessRecord,
} from "./support-access.store";
import { withSupportSessionCtx } from "./support-session.lifecycle";

interface GrantBody {
  readonly id: string;
  readonly kind: string;
  readonly repair_group: string | null;
  readonly parent_grant_id: string | null;
  readonly status: SupportAccessStatus;
  readonly reason: string;
  readonly ticket_ref: string | null;
  readonly requested_at: string;
  readonly request_expires_at: string;
  readonly starts_at: string | null;
  readonly expires_at: string | null;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
}
export interface StaffGrantBody extends GrantBody {
  readonly tenant_id: string;
}
export interface ShopGrantBody extends GrantBody {
  readonly staff_name: string | null;
  readonly decided_by_name: string | null;
}
export interface GrantPage<T> {
  readonly items: readonly T[];
  readonly next_cursor: string | null;
}

/** Who decides for the shop, taken from the resolved context. */
interface ShopCaller {
  readonly tenantId: string;
  readonly userId: string;
}

export class SupportAccessService {
  constructor(
    /** The domain pool (NOBYPASSRLS). */
    private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
  ) {}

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
      return { items: served.map(staffBody), next_cursor };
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
        const tenantStatus = await this.memberships.lockTenantStatus(input.tenant_id, client);
        if (tenantStatus === null) throw notFound();
        if (tenantStatus !== "active") throw conflict("tenant_not_active", "The tenant is not active");
        if (!(await hasShownName(client, staffUserId))) {
          throw conflict("staff_name_required", "Set a display name on your account first");
        }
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
        return staffBody(grant);
      });
    } catch (err) {
      if (isPgError(err, "23505") && err.constraint === "support_access_grants_one_open") {
        throw conflict("support_access_already_open", "You already have this request or access open for this tenant");
      }
      throw err;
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
      return staffBody(ended);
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
      requireUndecidedByOther(await lockGrant(client, id, caller), caller);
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

  // ----- internals ---------------------------------------------------------

  private async requireStaff(principal: Principal | undefined): Promise<string> {
    if (principal?.kind !== "session") throw new UnauthorizedException("Unauthorized");
    if (!(await this.memberships.isPlatformAdmin(principal.userId))) throw forbidden("Platform admin required");
    return principal.userId;
  }

  private asStaff<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return withSupportSessionCtx(this.pool, async (client) => {
      await requireAvailable(client);
      return work(client);
    });
  }

  /** One transaction in the shop's own context, after checking the caller's real role in it. */
  private async asShop<T>(
    context: ResolvedContext | undefined,
    roles: readonly string[],
    work: (client: PoolClient, caller: ShopCaller) => Promise<T>,
  ): Promise<T> {
    if (!context?.userId || !context.tenantId) throw new UnauthorizedException("Unauthorized");
    if (context.isPlatformAdmin) throw forbidden("Use the shop's own login; a staff account cannot act for a shop");
    const caller: ShopCaller = { tenantId: context.tenantId, userId: context.userId };
    return runWithTenantContext(this.pool, { tenantId: caller.tenantId, isPlatformAdmin: false }, async (client) => {
      const role = await this.memberships.findRoleCodeForUserInTenant(caller.userId, caller.tenantId, client);
      if (role === null) throw notFound();
      if (!roles.includes(role)) throw forbidden(`This needs the shop's ${roles.join(" or ")}`);
      await requireAvailable(client);
      return work(client, caller);
    });
  }
}

async function requireAvailable(client: PoolClient): Promise<void> {
  if ((await supportAccessTable(client)) === "usable") return;
  throw new ServiceUnavailableException({
    code: "support_access_unavailable",
    message: "Support access is not available on this server",
  });
}

function requireStatus(grant: SupportAccessRecord | null, status: "requested" | "active"): SupportAccessRecord {
  if (grant === null) throw notFound();
  if (grant.status !== status) throw stale(status);
  return grant;
}

function requireUndecidedByOther(grant: SupportAccessRecord | null, caller: ShopCaller): void {
  if (grant?.staff_user_id === caller.userId) throw forbidden("You cannot decide on your own request");
  requireStatus(grant, "requested");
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

async function hasShownName(client: PoolClient, userId: string): Promise<boolean> {
  return shownName((await userDisplayNames(client, [userId])).get(userId)) !== null;
}

/** A name fit to show the other side: not blank, and never an email address. */
function shownName(name: string | undefined): string | null {
  const trimmed = (name ?? "").trim();
  return trimmed === "" || trimmed.includes("@") ? null : trimmed;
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
    request_expires_at: grant.request_expires_at.toISOString(),
    starts_at: grant.starts_at?.toISOString() ?? null,
    expires_at: grant.expires_at?.toISOString() ?? null,
    ended_at: grant.ended_at?.toISOString() ?? null,
    end_reason: grant.end_reason,
  };
}

function staffBody(grant: SupportAccessRecord): StaffGrantBody {
  return { tenant_id: grant.tenant_id, ...grantBody(grant) };
}

async function shopBodies(client: PoolClient, grants: readonly SupportAccessRecord[]): Promise<ShopGrantBody[]> {
  const names = await userDisplayNames(
    client,
    grants.flatMap((g) => (g.decided_by_user_id === null ? [g.staff_user_id] : [g.staff_user_id, g.decided_by_user_id])),
  );
  return grants.map((grant) => ({
    staff_name: shownName(names.get(grant.staff_user_id)),
    decided_by_name: grant.decided_by_user_id === null ? null : shownName(names.get(grant.decided_by_user_id)),
    ...grantBody(grant),
  }));
}

async function shopBody(client: PoolClient, grant: SupportAccessRecord): Promise<ShopGrantBody> {
  return (await shopBodies(client, [grant]))[0]!;
}

/** One row more than `limit` was read, to know whether another page follows. */
function pageOf(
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

function isPgError(err: unknown, code: string): err is { code: string; constraint?: string } {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === code;
}

function notFound(): NotFoundException {
  return new NotFoundException("Not Found");
}

function forbidden(message: string): ForbiddenException {
  return new ForbiddenException({ code: "forbidden", message });
}

function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ code, message });
}
