/**
 * StoresService — slice US2 (T134).
 *
 * Implements the five store-CRUD endpoints from
 * `specs/001-foundation-auth-tenant-store/contracts/stores.openapi.yaml`.
 *
 * Active-tenant context (NOT path-as-context)
 * -------------------------------------------
 * Every store route is scoped to the caller's **active tenant**, which
 * `TenantContextGuard` resolves into `request.context.tenantId` before
 * this service is reached. The controller passes that resolved
 * `ResolvedContext` straight in; we never read it from the path or
 * derive it from the principal here.
 *
 * Authorization layering
 * ----------------------
 *   - Authentication: `AuthGuard` (controller class-level).
 *   - Active tenant: `TenantContextGuard` (controller class-level) —
 *     a missing active tenant turns into 401 BEFORE this service runs.
 *   - Tenant role gating for write operations: `RolesGuard` per-method
 *     on the controller. POST uses `denyAs: 403` (insufficient role
 *     within an already-resolved active tenant); PATCH/DELETE use the
 *     default `denyAs: 404` (FR-ISO-4 — wrong-role looks like
 *     not-found alongside cross-tenant). All three are filtered before
 *     this service runs.
 *
 * Store-access policy on `read`
 * -----------------------------
 * `GET /stores/:id` is NOT a pure role gate. A `kind='specific'`
 * member (typically `store_staff`) is allowed in their tenant generally
 * but only sees stores they have a `store_access` row for. That check
 * is data-shaped, not role-shaped — the guard can't express it
 * cleanly — so it lives here, calling
 * `MembershipRepository.canAccessStore`. Platform admins and
 * `kind='all'` members skip the check entirely.
 *
 * Error contract
 * --------------
 *   - 401 (no active tenant)             → TenantContextGuard
 *   - 403 (POST insufficient role)       → RolesGuard (denyAs: 403)
 *   - 404 (PATCH/DELETE wrong role / cross-tenant / unknown id) →
 *     RolesGuard for the role branches; this service for the data
 *     branches (RLS-filtered null + the `kind='specific'` no-access
 *     case).
 *   - 409 (duplicate code in tenant)     → maps `23505` on
 *     `stores_tenant_code_uidx` to `ConflictException`.
 *
 * Store time zone (spec 038 / RT-401, decisions 212–215)
 * ------------------------------------------------------
 *   - create accepts an optional zone; omitted means `UTC` (213).
 *   - a change runs in one transaction with the store row locked:
 *     no-op → stale `expected_current_timezone` (409) → unknown zone
 *     (400) → open shift (409) → write + `store.timezone.changed` audit.
 *   - `previewTimezoneChange` is the read-only impact review (214).
 *   - persisted business dates are never rewritten (215).
 */
import { rebuildOfferPackForStoreChange } from "../offers/offer-pack.rebuild";
import { storeDeletionBlocked } from "./deletion/store-deletion.errors";
import {
  evaluateStoreDeletionBlockers,
  factsStoreOf,
  readStoreDeletionFacts,
} from "./deletion/store-deletion.facts";
import { deleteStoreWithAudit } from "./deletion/store-deletion.write";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { newId } from "@data-pulse-2/shared";
import {
  runWithTenantContext,
  type TenantContext,
} from "@data-pulse-2/db";
import { PG_POOL } from "../database";
import { lockStoreAuthorization } from "../pos-cashier-admissions";
import { MembershipRepository } from "../context/membership.repository";
import type { ResolvedContext } from "../context/types";
import {
  StoresRepository,
  type StoreRecord,
  type ZoneFacts,
} from "./stores.repository";
import {
  STORE_PRICING_LIFECYCLE,
  type StorePricingLifecycle,
} from "./store-pricing-lifecycle.port";
import {
  INVALID_TIMEZONE,
  STORE_HAS_OPEN_SHIFT,
  STORE_TIMEZONE_CHANGED_ACTION,
  TIMEZONE_CHANGED_CONCURRENTLY,
  TIMEZONE_PREVIEW_CAVEATS,
} from "./timezone";

/** The `StoreTimezoneChangePreview` contract shape. */
export interface TimezoneChangePreview {
  readonly storeId: string;
  readonly currentTimezone: string;
  readonly proposedTimezone: string;
  readonly noOp: boolean;
  readonly now: Date;
  readonly utcOffsetMinutesCurrent: number;
  readonly utcOffsetMinutesProposed: number;
  readonly businessDateCurrent: string;
  readonly businessDateProposed: string;
  readonly businessDateChangesNow: boolean;
  readonly openShiftCount: number;
  readonly blockers: ReadonlyArray<{ code: typeof STORE_HAS_OPEN_SHIFT; count: number }>;
  readonly canApply: boolean;
  readonly caveats: readonly string[];
}

/** A zone change as the validated PATCH body carries it. */
export interface TimezoneChange {
  readonly timezone: string;
  readonly expectedCurrentTimezone: string;
}

/** Who asked, for the audit row. */
export interface StoreWriteMeta {
  readonly requestId: string | null;
}

/** Default `StoreWriteMeta` when the caller has no request id. */
const NO_REQUEST_META: StoreWriteMeta = Object.freeze({ requestId: null });

/**
 * Same indirection seam used by `TenantsService`: production passes
 * the real `runWithTenantContext`; tests inject a passthrough that
 * fabricates a `PoolClient`-shaped object so orchestration logic can
 * be exercised without a real Postgres pool.
 */
type TenantTxRunner = <T>(
  pool: Pool,
  ctx: TenantContext,
  work: (client: PoolClient) => Promise<T>,
) => Promise<T>;

/**
 * Translate a `ResolvedContext` into the `TenantContext` shape the
 * `runWithTenantContext` middleware accepts. The two types are
 * intentionally distinct:
 *
 *   - `ResolvedContext` carries everything the API resolved about the
 *     request (userId, storeId, source, ...).
 *   - `TenantContext` carries only what RLS needs (tenantId,
 *     isPlatformAdmin).
 *
 * This function is the one boundary between them. Throwing here would
 * be wrong — the guard already rejected callers without an active
 * tenant; so we trust `ctx.tenantId` is non-null and assert via the
 * NotFoundException fallback if it isn't.
 */
function txCtx(ctx: ResolvedContext): TenantContext {
  return {
    tenantId: ctx.tenantId,
    // RT-142: these are ordinary tenant-context routes, so they act as the
    // SELECTED tenant even for a platform admin. Passing the admin flag into
    // the GUC would enable RLS's platform-admin branch and let list / read /
    // update / delete reach every tenant's stores. Cross-tenant work stays
    // explicit: a platform admin switches the active tenant first. A missing
    // tenant (tokenless edge) sees nothing — fail closed.
    isPlatformAdmin: false,
  };
}

@Injectable()
export class StoresService {
  private readonly tx: TenantTxRunner;

  constructor(
    @Inject(PG_POOL)
    private readonly pool: Pool,
    private readonly stores: StoresRepository,
    private readonly memberships: MembershipRepository,
    /** RT-1525: Pricing's side of a Store lifecycle write (the publish lock, the bootstrap row). Not optional. */
    @Inject(STORE_PRICING_LIFECYCLE)
    private readonly pricingLifecycle: StorePricingLifecycle,
    /** Optional injected runner for tests. Production callers omit it. */
    @Optional() tx?: TenantTxRunner,
  ) {
    this.tx = tx ?? runWithTenantContext;
  }

  // ===== LIST =======================================================

  /**
   * `GET /api/v1/stores`. Lists all live stores in the active tenant.
   * RLS filters cross-tenant rows; the repository's WHERE clause adds
   * the `deleted_at IS NULL` predicate.
   *
   * `list` is intentionally NOT store-access-gated — within your
   * active tenant you see every store. The store-access policy
   * (kind='specific' + store_access rows) controls which stores you
   * can *operate on* (read details, switch active context to), not
   * the high-level catalog.
   */
  async list(ctx: ResolvedContext): Promise<StoreRecord[]> {
    return await this.tx(this.pool, txCtx(ctx), (client) =>
      this.stores.listInTenant(client),
    );
  }

  // ===== CREATE =====================================================

  /**
   * `POST /api/v1/stores`. RolesGuard already verified the caller is
   * `owner` or `tenant_admin` (denyAs: 403 — see controller).
   *
   * Atomically: inserts one `stores` row inside `runWithTenantContext`.
   * Code uniqueness within the tenant is enforced by the partial
   * unique index `stores_tenant_code_uidx` on `(tenant_id, lower(code))
   * WHERE deleted_at IS NULL`. A duplicate raises 23505 which we
   * surface as 409.
   */
  async create(
    ctx: ResolvedContext,
    input: { code: string; name: string; timezone?: string | undefined },
  ): Promise<StoreRecord> {
    if (!ctx.tenantId) {
      // Defensive: TenantContextGuard should have already rejected
      // callers without an active tenant. The class invariant on
      // `TenantContext` requires `tenantId !== null` for non-admin
      // writes; surface as 404 (defensive) rather than crash.
      throw notFound();
    }
    const storeId = newId();
    try {
      return await this.tx(this.pool, txCtx(ctx), async (client) => {
        // RT-1484 (spec 042 §8): a Store lifecycle write takes the tenant's pricing publish lock
        // first, so a Change Set publish's target-Store re-check and this create serialize.
        await this.pricingLifecycle.lockForStoreWrite(client, ctx.tenantId as string);
        if (input.timezone !== undefined) {
          await this.requireKnownZone(client, input.timezone);
        }
        const created = await this.stores.create(client, {
          id: storeId,
          tenantId: ctx.tenantId as string,
          code: input.code,
          name: input.name,
          timezone: input.timezone,
        });
        // RT-1337: an offer with `allStores: true` includes stores added later.
        await rebuildOfferPackForStoreChange(client, ctx.tenantId as string);
        // The new Store starts at the tenant's head revision (spec 041 data-model §2.6).
        await this.pricingLifecycle.bootstrapStore(client, pricingBootstrapOf(ctx, storeId));
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err, "stores_tenant_code_uidx")) {
        throw new ConflictException("Store code already in use.");
      }
      throw err;
    }
  }

  // ===== READ =======================================================

  /**
   * `GET /api/v1/stores/:store_id`. Two-stage check:
   *
   *   1. **Store-access policy** — for `kind='specific'` members, the
   *      caller must have an explicit `store_access` row. Platform
   *      admins and `kind='all'` members skip this. Failure is 404.
   *
   *   2. **RLS-scoped lookup** — `findById` runs inside
   *      `runWithTenantContext`, so cross-tenant ids return null
   *      regardless of step (1). Null → 404.
   *
   * Step (1) is needed even though step (2) would also block bad
   * cross-store reads, because `kind='specific'` members in their
   * own tenant pass RLS but should still be denied — the secret being
   * protected here is "which stores you have access to", not "which
   * tenant you're in".
   */
  async read(
    ctx: ResolvedContext,
    storeId: string,
  ): Promise<StoreRecord> {
    if (!ctx.tenantId) throw notFound();

    // Both stages run inside ONE `runWithTenantContext` with the
    // caller's resolved tenant context. That satisfies RLS on
    // `memberships`, `store_access`, AND `stores` via the standard
    // tenant-isolation predicate (no bootstrap nil-UUID hack needed
    // because the caller has a real active tenant). Sharing a
    // transaction also gives the access check and the row read a
    // consistent snapshot.
    return await this.tx(this.pool, txCtx(ctx), async (client) => {
      // Stage 1: store-access policy for non-admin, non-token callers.
      // Token principals don't have memberships in this slice — we let
      // them through to RLS. Platform-admin sessions skip the check.
      if (!ctx.isPlatformAdmin && ctx.source === "session" && ctx.userId) {
        const membership = await this.memberships.findActiveMembership(
          ctx.userId,
          ctx.tenantId as string,
          client,
        );
        if (!membership) {
          // No active membership in this tenant. Should be impossible
          // if TenantContextGuard ran (it requires an active membership
          // for non-admin sessions), but defensively map to 404.
          throw notFound();
        }
        const ok = await this.memberships.canAccessStore(
          membership.membershipId,
          ctx.tenantId as string,
          storeId,
          membership.storeAccessKind,
          client,
        );
        if (!ok) throw notFound();
      }

      // Stage 2: RLS-scoped read.
      const row = await this.stores.findById(client, storeId);
      if (!row) throw notFound();
      return row;
    });
  }

  // ===== UPDATE =====================================================

  /**
   * `PATCH /api/v1/stores/:store_id`. RolesGuard already verified the
   * caller is `owner` or `tenant_admin` (default denyAs: 404 — wrong
   * role looks like not-found per FR-ISO-4).
   *
   * RLS scopes the UPDATE to the active tenant, so cross-tenant ids
   * silently affect 0 rows; the repository returns null and we map
   * to 404. Same shape handles concurrent-soft-delete races.
   */
  async update(
    ctx: ResolvedContext,
    storeId: string,
    next: {
      name?: string | undefined;
      is_active?: boolean | undefined;
    },
    timezoneChange?: TimezoneChange,
    meta: StoreWriteMeta = NO_REQUEST_META,
  ): Promise<StoreRecord> {
    return await this.tx(this.pool, txCtx(ctx), async (client) => {
      // RT-1484 (spec 042 §8): activation, deactivation and a time-zone change are Store lifecycle
      // writes: the tenant's pricing publish lock first, before the store row lock.
      if (timezoneChange !== undefined || next.is_active !== undefined) {
        await this.pricingLifecycle.lockForStoreWrite(client, ctx.tenantId as string);
      }
      // Review round 1 (m5): only a real activation (inactive → active) bootstraps the Store. The
      // pre-read runs under the publish lock, which every lifecycle write takes first.
      const activates = next.is_active === true && (await this.stores.findById(client, storeId))?.isActive === false;
      const row = timezoneChange
        ? await this.updateWithTimezone(client, ctx, storeId, next, timezoneChange, meta)
        : await this.stores.update(client, storeId, { name: next.name, isActive: next.is_active });
      if (!row) throw notFound();
      // An activation starts the Store at the head revision (spec 041 data-model §2.6).
      if (activates) await this.pricingLifecycle.bootstrapStore(client, pricingBootstrapOf(ctx, storeId));
      return row;
    });
  }

  /**
   * The zone-change branch of `update`, on the caller's transaction. The
   * store row stays locked from the first read to commit, so every check
   * below still holds when the write lands.
   */
  private async updateWithTimezone(
    client: PoolClient,
    ctx: ResolvedContext,
    storeId: string,
    next: { name?: string | undefined; is_active?: boolean | undefined },
    change: TimezoneChange,
    meta: StoreWriteMeta,
  ): Promise<StoreRecord> {
    const current = await this.stores.findByIdForUpdate(client, storeId);
    if (!current) throw notFound();

    const changesZone = change.timezone !== current.timezone;
    if (changesZone) {
      if (change.expectedCurrentTimezone !== current.timezone) {
        throw new ConflictException({
          code: TIMEZONE_CHANGED_CONCURRENTLY,
          message: "The store's time zone changed since it was previewed.",
        });
      }
      await this.requireKnownZone(client, change.timezone);
      if ((await this.stores.countOpenShifts(client, storeId)) > 0) {
        throw new ConflictException({
          code: STORE_HAS_OPEN_SHIFT,
          message: "The time zone cannot change while a shift is open at this store.",
        });
      }
    } else if (next.name === undefined && next.is_active === undefined) {
      // A no-op zone with nothing else to write (FR-010).
      return current;
    }

    const row = await this.stores.update(client, storeId, {
      name: next.name,
      isActive: next.is_active,
      timezone: changesZone ? change.timezone : undefined,
    });
    if (!row) throw notFound();

    if (changesZone) {
      await this.stores.insertTimezoneChangedAudit(client, {
        tenantId: current.tenantId,
        storeId,
        actorUserId: ctx.userId,
        requestId: meta.requestId,
        action: STORE_TIMEZONE_CHANGED_ACTION,
        from: current.timezone,
        to: change.timezone,
      });
    }
    return row;
  }

  // ===== TIME ZONE PREVIEW ==========================================

  /**
   * `GET /api/v1/stores/:store_id/timezone-change-preview`. Read-only
   * impact review (decision 214). RolesGuard already gated the caller as
   * for PATCH. The blockers are advisory here; `update` re-checks them
   * under the row lock.
   */
  async previewTimezoneChange(
    ctx: ResolvedContext,
    storeId: string,
    proposedTimezone: string,
  ): Promise<TimezoneChangePreview> {
    return await this.tx(this.pool, txCtx(ctx), async (client) => {
      const store = await this.stores.findById(client, storeId);
      if (!store) throw notFound();

      const proposed = await this.requireKnownZone(client, proposedTimezone);
      const current = await this.stores.describeZone(client, store.timezone);
      if (!current) {
        throw new Error(
          "StoresService.previewTimezoneChange: stored zone is unknown to PostgreSQL",
        );
      }
      const openShiftCount = await this.stores.countOpenShifts(client, storeId);

      const noOp = proposedTimezone === store.timezone;
      const blockers: TimezoneChangePreview["blockers"] =
        openShiftCount > 0
          ? [{ code: STORE_HAS_OPEN_SHIFT, count: openShiftCount }]
          : [];
      return {
        storeId,
        currentTimezone: store.timezone,
        proposedTimezone,
        noOp,
        now: current.now,
        utcOffsetMinutesCurrent: current.utcOffsetMinutes,
        utcOffsetMinutesProposed: proposed.utcOffsetMinutes,
        businessDateCurrent: current.businessDate,
        businessDateProposed: proposed.businessDate,
        businessDateChangesNow: current.businessDate !== proposed.businessDate,
        openShiftCount,
        blockers,
        canApply: !noOp && blockers.length === 0,
        caveats: [...TIMEZONE_PREVIEW_CAVEATS],
      };
    });
  }

  /** Stage 2 of the zone validation: PostgreSQL must know the name. */
  private async requireKnownZone(
    client: PoolClient,
    timezone: string,
  ): Promise<ZoneFacts> {
    const facts = await this.stores.describeZone(client, timezone);
    if (!facts) {
      throw new BadRequestException({
        code: INVALID_TIMEZONE,
        message: "Unknown time zone.",
      });
    }
    return facts;
  }

  // ===== DELETE =====================================================

  /**
   * `DELETE /api/v1/stores/:store_id`. RolesGuard already verified `owner`/`tenant_admin`.
   *
   * RT-1439 (RT-1437 B2, D3): the same four guards as `consoleDeleteStore` apply here, on the
   * same evaluator (`deletion/store-deletion.facts.ts`), so this route is no bypass of them:
   * 409 `store_has_open_shift`, `store_has_unretired_device`, `store_device_queue_unsynced` or
   * `store_has_open_count_session` (every guard that holds in `error.details.blockers`); and the
   * deletion writes one `store.deleted` audit row (`channel: "api"`) in its own transaction.
   * The store row is locked `FOR UPDATE` first, so the checks still hold when the write lands.
   *
   * Not idempotent: a second call on the same id is 404 (the contract's 204/404 split: 204 for
   * "I deleted it now"; 404 for "you can't see it"). Cross-tenant ids are filtered by RLS and
   * are the same 404. The route still has no reason, preview or re-authentication, and still
   * admits `tenant_admin`: closing that is a contract decision (see RT-1439).
   */
  async softDelete(
    ctx: ResolvedContext,
    storeId: string,
    meta: StoreWriteMeta = NO_REQUEST_META,
  ): Promise<void> {
    await this.tx(this.pool, txCtx(ctx), async (client) => {
      // RT-1484 (spec 042 §8): the pricing publish lock first, before the store row lock.
      await this.pricingLifecycle.lockForStoreWrite(client, ctx.tenantId as string);
      // RT-1619: the cashier-admission store lock BEFORE the store row lock (an admit's INSERT takes FOR KEY SHARE on the row).
      await lockStoreAuthorization(client, ctx.tenantId as string, storeId);
      const store = await this.stores.findByIdForUpdate(client, storeId);
      if (!store) throw notFound();
      const facts = await readStoreDeletionFacts(client, factsStoreOf(store), store.tenantId, { withEligibility: false });
      const blockers = evaluateStoreDeletionBlockers(facts);
      if (blockers.length > 0) throw storeDeletionBlocked(blockers);
      const role =
        ctx.userId !== null && ctx.tenantId !== null
          ? await this.memberships.findRoleCodeForUserInTenant(ctx.userId, ctx.tenantId, client)
          : null;
      await deleteStoreWithAudit(client, this.stores, ctx.tenantId as string, facts, {
        channel: "api",
        actorUserId: ctx.userId,
        actorRole: role ?? (ctx.isPlatformAdmin ? "platform_admin" : null),
        requestId: meta.requestId,
        reason: null,
        previewFingerprint: null,
      });
    });
  }
}

/** Nil UUID: the bootstrap row's actor when the caller is a token principal with no user. */
const NIL_ACTOR = "00000000-0000-0000-0000-000000000000";

/** The Store bootstrap row's facts: the tenant, the Store, the actor and a fresh correlation id. */
function pricingBootstrapOf(
  ctx: ResolvedContext,
  storeId: string,
): { tenantId: string; storeId: string; actorUserId: string; correlationId: string } {
  return { tenantId: ctx.tenantId as string, storeId, actorUserId: ctx.userId ?? NIL_ACTOR, correlationId: newId() };
}

function notFound(): NotFoundException {
  return new NotFoundException("Not Found");
}

/**
 * Detect a Postgres unique-constraint violation (`SQLSTATE 23505`) on
 * a specific constraint name.
 *
 * Drizzle wraps the underlying `pg` error in a `DrizzleQueryError`
 * whose `.cause` carries the `pg.DatabaseError` with `code='23505'` and
 * the constraint name. We recurse one level into `.cause` so wrapping
 * doesn't defeat the check. The wrapped error's `.message` also
 * includes the constraint name (Drizzle prints "Failed query: …" with
 * the original error appended), so the message-substring branch is a
 * belt-and-suspenders fallback for driver versions that flatten the
 * cause chain.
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
  return (
    typeof e.message === "string" && e.message.includes(constraintName)
  );
}
