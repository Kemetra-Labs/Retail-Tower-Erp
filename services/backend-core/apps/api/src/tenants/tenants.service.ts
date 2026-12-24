/**
 * TenantsService — slice 12 (T131).
 *
 * Implements the five tenant-CRUD endpoints from
 * `specs/001-foundation-auth-tenant-store/contracts/tenants.openapi.yaml`.
 *
 * Path-as-context (not ALS-as-context)
 * ------------------------------------
 * Tenant ID for `:id`-routes comes from the URL path, NOT from
 * `request.context.tenantId`. The TenantContextGuard
 * pipeline (PRs #19/#20) is for store-scoped and active-tenant-scoped
 * operations; tenant-admin work on a specific tenant ID is
 * fundamentally different — the path IS the context. This service
 * therefore calls `runWithTenantContext` directly with the path
 * tenant id, NOT the request's resolved context.
 *
 * Authorization model
 * -------------------
 * Role-based authorization moved to `RolesGuard` + decorators on
 * `TenantsController` (PR following T200/T201). The guard owns:
 *
 *   - Platform-admin-only gating for `POST /tenants` and
 *     `DELETE /tenants/:id` (`@PlatformAdminOnly()`, 403 on deny).
 *   - Tenant role-set gating for `PATCH /tenants/:id`
 *     (`@RolesFromParam("id", "owner", "tenant_admin")`, 404 on
 *     deny per FR-ISO-4).
 *
 * Methods on this service are reached only after the guard has
 * authorized the caller. The remaining principal-driven branches in
 * `list` / `read` / `update` are NOT authz — they pick the **data
 * path** (admin sees all, member sees own) and the **RLS context**
 * for `runWithTenantContext` (`is_platform_admin` GUC).
 *
 * Error contract (FR-ISO-4 split — enforced by the guard for write
 * routes, by this service for read/list visibility):
 *   - **403** for platform-admin-only operations (`POST`, `DELETE`).
 *     The caller can determine their own platform-admin status via
 *     `GET /context/me`, so a 403 leaks no side-channel info.
 *   - **404** for tenant-membership operations (`GET /:id`,
 *     `PATCH /:id`). Distinguishing "wrong tenant" from "doesn't
 *     exist" would defeat tenant-enumeration defenses.
 *
 * Soft-delete visibility
 * ----------------------
 * The OpenAPI contract is silent on whether platform admins see
 * soft-deleted tenants on GET. Decision: yes. Rationale: restoration
 * UX requires it; the RLS policy already permits cross-tenant reads
 * for `is_platform_admin = 'true'`. Regular users never see
 * soft-deleted rows.
 */
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { newId } from "@data-pulse-2/shared";
import {
  runWithTenantContext,
  type TenantContext,
} from "@data-pulse-2/db";
import type { Principal } from "../auth/auth.guard";
import { PG_POOL } from "../database";
import {
  endGrantsOfTenant,
  endOwnerRecoveryOfTenant,
  tryEndGrantsOfTenant,
  tryEndOwnerRecoveryOfTenant,
  tryNotifySuspension,
} from "../platform-support-sessions";
import { endAdmissionsForTenant } from "../pos-cashier-admissions";
import {
  MembershipRepository,
  type MembershipDetail,
} from "../context/membership.repository";
import {
  auditTenantCreated,
  auditTenantDeleted,
  auditTenantUpdated,
  changeActor,
} from "./tenants.audit";
import {
  TenantsRepository,
  type TenantRecord,
} from "./tenants.repository";

/**
 * The function the service calls to enter a tenant-scoped transaction.
 * Defaults to the real `runWithTenantContext` from `@data-pulse-2/db`;
 * tests inject a passthrough that fabricates a `PoolClient`-shaped
 * object so the orchestration logic can be exercised without a real
 * Postgres pool.
 */
type TenantTxRunner = <T>(
  pool: Pool,
  ctx: TenantContext,
  work: (client: PoolClient) => Promise<T>,
) => Promise<T>;

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);
  private readonly tx: TenantTxRunner;

  constructor(
    @Inject(PG_POOL)
    private readonly pool: Pool,
    private readonly tenants: TenantsRepository,
    private readonly memberships: MembershipRepository,
    /**
     * Optional injected runner for tests. Production callers omit it.
     */
    @Optional() tx?: TenantTxRunner,
  ) {
    this.tx = tx ?? runWithTenantContext;
  }

  // ===== LIST =======================================================

  /**
   * `GET /api/v1/tenants`. Behaviour depends on actor:
   *   - Platform admin → all non-deleted tenants.
   *   - Regular user   → tenants the user has an active membership in.
   *
   * Token principals never follow the platform-admin path (RT-132 D6),
   * including null-tenant tokens: a token with a user lists that user's
   * memberships; a user-less token returns an empty list.
   */
  async list(principal: Principal): Promise<TenantRecord[]> {
    const userId = await this.resolveActingUserId(principal);
    if (await this.isPlatformAdmin(principal, userId)) {
      return this.tx(
        this.pool,
        { tenantId: null, isPlatformAdmin: true },
        (client) => this.tenants.listAll(client),
      );
    }
    if (!userId) return [];
    // This cross-tenant read is constrained by the authenticated user ID.
    // RLS needs a transaction-local bootstrap context to see memberships.
    return this.tx(
      this.pool,
      { tenantId: null, isPlatformAdmin: true },
      (client) => this.tenants.listForUser(client, userId),
    );
  }

  // ===== CREATE =====================================================

  /**
   * `POST /api/v1/tenants`. Platform-admin only (Q1 default A) — gated
   * by `@PlatformAdminOnly()` on the controller, so this service trusts
   * the caller has already been authorized.
   *
   * Atomically:
   *   1. Insert the tenants row (RLS bypassed via is_platform_admin GUC,
   *      which is sound because only platform admins reach this method).
   *   2. Seed default tenant-scoped roles (owner / tenant_admin /
   *      store_manager / store_staff). All 4 rows + tenant row commit
   *      in one transaction.
   *   3. Write the `tenant.created` audit row (RTV-48).
   *
   * Slug uniqueness is enforced by the DB partial unique index
   * `tenants_slug_active_uidx` on `lower(slug)` where
   * `deleted_at IS NULL`. A duplicate raises `23505` which we map to
   * `ConflictException` (409).
   */
  async create(
    principal: Principal,
    input: { slug: string; name: string },
    requestId: string | null,
  ): Promise<TenantRecord> {
    const by = changeActor(principal, requestId);
    const tenantId = newId();
    try {
      return await this.tx(
        this.pool,
        { tenantId, isPlatformAdmin: true },
        async (client) => {
          const tenant = await this.tenants.create(client, {
            id: tenantId,
            slug: input.slug,
            name: input.name,
          });
          await this.tenants.seedDefaultRoles(client, tenantId);
          await auditTenantCreated(client, tenant, by);
          return tenant;
        },
      );
    } catch (err) {
      if (isUniqueViolation(err, "tenants_slug_active_uidx")) {
        throw new ConflictException("Slug already in use.");
      }
      throw err;
    }
  }

  // ===== READ =======================================================

  /**
   * `GET /api/v1/tenants/:id`. Returns 404 (not 403) for non-access:
   *   - tenant doesn't exist
   *   - tenant exists but caller is not a platform admin and has no
   *     active membership
   *   - tenant exists, caller is a regular user, but tenant is
   *     soft-deleted (platform admins still see soft-deleted rows
   *     so they can restore)
   */
  async read(
    principal: Principal,
    tenantId: string,
  ): Promise<TenantRecord> {
    const userId = await this.resolveActingUserId(principal);
    const isAdmin = await this.isPlatformAdmin(principal, userId);

    if (isAdmin) {
      const row = await this.tx(
        this.pool,
        { tenantId, isPlatformAdmin: true },
        (client) => this.tenants.findByIdAdmin(client, tenantId),
      );
      if (!row) throw notFound();
      return row;
    }

    if (!userId) throw notFound();
    const role = await this.tx(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      (client) => this.memberships.findRoleCodeForUserInTenant(userId, tenantId, client),
    );
    if (!role) throw notFound();

    return this.tx(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      async (client) => {
        const row = await this.tenants.findById(client, tenantId);
        if (!row) throw notFound();
        return row;
      },
    );
  }

  /** The caller's membership in `tenantId` covers every store, and a token is not bound to one; the role is `RolesGuard`'s. */
  private async requireAllStoreAccess(
    client: PoolClient,
    principal: Principal,
    userId: string | null,
    tenantId: string,
  ): Promise<void> {
    const boundToken = principal.kind === "token" && principal.storeId !== null;
    const membership = userId && !boundToken ? await this.memberships.findActiveMembership(userId, tenantId, client) : null;
    if (membership?.storeAccessKind !== "all") throw new ForbiddenException("Insufficient role.");
  }

  // ===== UPDATE =====================================================

  /**
   * `PATCH /api/v1/tenants/:id`. Authorization is handled by
   * `RolesGuard` on the controller (`@RolesFromParam("id", "owner",
   * "tenant_admin")`); cross-tenant and insufficient-role attempts are
   * rejected as 404 there per FR-ISO-4 before this service runs.
   *
   * The `isPlatformAdmin` lookup that remains is **not** authz — it
   * selects the RLS context for `runWithTenantContext`. Platform
   * admins commit with `app.is_platform_admin = 'true'` (RLS bypass);
   * tenant members commit with the GUC unset (RLS scopes the UPDATE
   * to their tenant). Removing this would leave the tenant-member path
   * unable to satisfy the `tenants` UPDATE policy.
   *
   * The `notFound()` on the lock handles a narrow race: a concurrent
   * soft-delete between the guard's membership check and this UPDATE.
   * A change of name or status writes one `tenant.updated` audit row in
   * the same transaction (RTV-48).
   */
  async update(
    principal: Principal,
    tenantId: string,
    next: { name?: string | undefined; status?: "active" | "suspended" | undefined },
    requestId: string | null,
  ): Promise<TenantRecord> {
    const by = changeActor(principal, requestId);
    const userId = await this.resolveActingUserId(principal);
    const isAdmin = await this.isPlatformAdmin(principal, userId);

    // Owner decision 2026-12-09: only a platform admin changes `status`.
    // Suspending a tenant locks out every member (the role lookup needs an
    // active tenant) and every till, and only a platform admin can undo it,
    // so a tenant member may rename the tenant but not suspend or reactivate
    // it. The caller already passed `RolesGuard` as a member of this tenant,
    // so a 403 here tells them nothing they could not already see.
    if (next.status !== undefined && !isAdmin) {
      throw new ForbiddenException("Only a platform admin can change a tenant's status.");
    }

    return this.tx(
      this.pool,
      { tenantId, isPlatformAdmin: isAdmin },
      async (client) => {
        // RTV-104: the name is the whole company's, so a member needs all-store access.
        if (!isAdmin) await this.requireAllStoreAccess(client, principal, userId, tenantId);
        const before = await this.tenants.lockLive(client, tenantId);
        if (!before) throw notFound();
        // RTV-58: access left open by a suspension ends before the tenant is active again.
        if (before.status !== "active" && next.status === "active") {
          this.warnSupportAccessLeftOpen(await endGrantsOfTenant(client, tenantId, by), requestId);
          this.warnSupportAccessLeftOpen(await endOwnerRecoveryOfTenant(client, tenantId, by), requestId);
        }
        const row = await this.tenants.update(client, tenantId, next);
        if (!row) throw notFound();
        if (before.status === "active" && row.status !== "active") {
          await this.closeSupportAccess(client, tenantId, by);
          const untold = await tryNotifySuspension(client, tenantId);
          if (untold !== null) this.logger.warn(`A tenant's suspension notice was not written (${untold}); request ${requestId ?? "unknown"}`);
        }
        await auditTenantUpdated(client, before, row, by);
        return row;
      },
    );
  }

  // ===== DELETE =====================================================

  /**
   * `DELETE /api/v1/tenants/:id`. Platform-admin only — gated by
   * `@PlatformAdminOnly()` on the controller. Returns void; controller
   * maps to 204.
   *
   * The delete writes one platform-scoped `tenant.deleted` audit row in the
   * same transaction (RTV-48); a repeat delete writes nothing.
   */
  async softDelete(
    principal: Principal,
    tenantId: string,
    requestId: string | null,
  ): Promise<void> {
    const by = changeActor(principal, requestId);
    await this.tx(
      this.pool,
      { tenantId, isPlatformAdmin: true },
      async (client) => {
        const tenant = await this.tenants.lockLive(client, tenantId);
        if (!tenant) return;
        await this.tenants.softDelete(client, tenantId);
        // RT-1619 (D1, D2): a deleted tenant's live cashier admissions end in this same transaction.
        // Only when this call deleted it: a repeat delete is a no-op and ends nothing.
        await endAdmissionsForTenant(client, { tenantId, actorUserId: null, requestId: null });
        await this.closeSupportAccess(client, tenantId, by);
        await auditTenantDeleted(client, tenant, by);
      },
    );
  }

  /** RTV-58: end the tenant's open support access and owner recovery. Never blocks the suspension or deletion. */
  private async closeSupportAccess(
    client: PoolClient,
    tenantId: string,
    by: { readonly actorUserId: string; readonly requestId: string | null },
  ): Promise<void> {
    this.warnSupportAccessLeftOpen(await tryEndGrantsOfTenant(client, tenantId, by), by.requestId);
    this.warnSupportAccessLeftOpen(await tryEndOwnerRecoveryOfTenant(client, tenantId, by), by.requestId);
  }

  private warnSupportAccessLeftOpen(reason: string | null, requestId: string | null): void {
    if (reason === null) return;
    this.logger.warn(`A tenant's open support access or owner recovery was not ended (${reason}); request ${requestId ?? "unknown"}`);
  }

  // ===== LIST MEMBERS ===============================================

  /**
   * `GET /api/v1/tenants/:id/members`. Returns all non-deleted,
   * non-revoked memberships in `tenantId`.
   *
   * Authorization is handled by `RolesGuard` on the controller
   * (`@RolesFromParam("id", "owner", "tenant_admin")`); callers that
   * reach this method are already confirmed as tenant_admin/owner or
   * platform admin.
   *
   * Runs inside `runWithTenantContext` so the RLS policy
   * `memberships_tenant_isolation` is satisfied via the
   * `app.current_tenant` GUC. Platform admins use
   * `isPlatformAdmin: true` to also satisfy the
   * `app.is_platform_admin` bypass clause.
   */
  async listMembers(
    principal: Principal,
    tenantId: string,
  ): Promise<readonly MembershipDetail[]> {
    const userId = await this.resolveActingUserId(principal);
    const isAdmin = await this.isPlatformAdmin(principal, userId);

    return this.tx(
      this.pool,
      { tenantId, isPlatformAdmin: isAdmin },
      async (client) => {
        return await this.memberships.listForTenant(client, tenantId);
      },
    );
  }

  // ===== INTERNALS ==================================================

  /**
   * Returns the user id behind the principal, or `null` for tokens
   * that don't carry one. Sessions ALWAYS have a userId.
   */
  private async resolveActingUserId(
    principal: Principal,
  ): Promise<string | null> {
    if (principal.kind === "session") return principal.userId;
    return principal.userId; // may be null for device-bound tokens
  }

  /**
   * Resolve platform-admin status. Only session principals consult the
   * `users.is_platform_admin` flag via `MembershipRepository`; a token
   * principal — including one with `tenantId === null` — is never a
   * platform admin (RT-132 D6).
   */
  private async isPlatformAdmin(
    principal: Principal,
    userId: string | null,
  ): Promise<boolean> {
    if (principal.kind !== "session") return false;
    if (!userId) return false;
    return await this.memberships.isPlatformAdmin(userId);
  }

}

function notFound(): NotFoundException {
  return new NotFoundException("Not Found");
}

/**
 * Detect a Postgres unique-constraint violation (`SQLSTATE 23505`) on
 * a specific constraint name. Used to map slug duplicates to 409.
 *
 * Drizzle wraps the underlying `pg` error in a `DrizzleQueryError` whose
 * `.cause` carries the `pg.DatabaseError` with `code='23505'` and the
 * constraint name. We recurse one level into `.cause` so the wrapping
 * doesn't defeat the check.
 */
function isUniqueViolation(err: unknown, constraintName: string): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    code?: string;
    constraint?: string;
    message?: string;
    cause?: unknown;
  };
  if (e.code === "23505") {
    if (e.constraint === constraintName) return true;
    if (typeof e.message === "string" && e.message.includes(constraintName)) {
      return true;
    }
  }
  if (e.cause && typeof e.cause === "object") {
    return isUniqueViolation(e.cause, constraintName);
  }
  return typeof e.message === "string" && e.message.includes(constraintName);
}
