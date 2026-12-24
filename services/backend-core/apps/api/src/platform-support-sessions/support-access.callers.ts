/** Who may call the support access operations (RTV-58), and the refusals they share. */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { runWithTenantContext } from "@data-pulse-2/db";

import type { Principal } from "../auth";
import type { MembershipRepository, ResolvedContext } from "../context";
import { hasShownName } from "./support-access.bodies";
import { supportAccessTable } from "./support-access.store";
import { withSupportSessionCtx } from "./support-session.lifecycle";

/** Who decides for the shop, taken from the resolved context. */
export interface ShopCaller {
  readonly tenantId: string;
  readonly userId: string;
}

/** Who calls and in which database context: shared by the support access services. */
export abstract class SupportAccessCallers {
  constructor(
    /** The domain pool (NOBYPASSRLS). */
    private readonly pool: Pool,
    protected readonly memberships: MembershipRepository,
  ) {}

  protected async requireStaff(principal: Principal | undefined): Promise<string> {
    if (principal?.kind !== "session") throw new UnauthorizedException("Unauthorized");
    if (!(await this.memberships.isPlatformAdmin(principal.userId))) throw forbidden("Platform admin required");
    return principal.userId;
  }

  /** Throws the 503 when a table, or this role's permission on it, is missing. */
  protected async requireAvailable(client: PoolClient): Promise<void> {
    if ((await supportAccessTable(client)) !== "usable") throw unavailable();
  }

  protected asStaff<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return withSupportSessionCtx(this.pool, async (client) => {
      await this.requireAvailable(client);
      return work(client);
    });
  }

  /** The tenant exists and is active, held so until the transaction ends, and the shop will see a real name. */
  protected async requireEnterable(client: PoolClient, tenantId: string, staffUserId: string): Promise<void> {
    const status = await this.memberships.lockTenantStatus(tenantId, client);
    if (status === null) throw notFound();
    if (status !== "active") throw conflict("tenant_not_active", "The tenant is not active");
    if (!(await hasShownName(client, staffUserId))) {
      throw conflict("staff_name_required", "Set a display name on your account first");
    }
  }

  /** One transaction in the shop's own context, after checking the caller's real role in it. */
  protected async asShop<T>(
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
      await this.requireAvailable(client);
      return work(client, caller);
    });
  }
}

/** A table, or this role's permission on it, is missing. */
export function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: "support_access_unavailable",
    message: "Support access is not available on this server",
  });
}

export function isPgError(err: unknown, code: string): err is { code: string; constraint?: string } {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === code;
}

/** The 409 for a second open grant of the same kind, or null when `err` is something else. */
export function alreadyOpen(err: unknown): ConflictException | null {
  return isPgError(err, "23505") && err.constraint === "support_access_grants_one_open"
    ? conflict("support_access_already_open", "You already have this request or access open for this tenant")
    : null;
}

export function notFound(): NotFoundException {
  return new NotFoundException("Not Found");
}

export function forbidden(message: string): ForbiddenException {
  return new ForbiddenException({ code: "forbidden", message });
}

export function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ code, message });
}
