/**
 * Shared types for the context module — slice 9 (T151).
 *
 * Defines the request shape the guard publishes and the resolved
 * context payload the guard attaches. Kept in its own file so the
 * guard, the future ContextController (T152/T153), the future DB
 * middleware (T154/T155), and protected controllers all consume
 * the same canonical shape without forming a cycle through the
 * guard's implementation file.
 */
import type { AuthedRequest } from "../auth/auth.guard";

/**
 * The fully-resolved active context for an authenticated request.
 *
 * `tenantId === null` is reserved for platform-admin callers operating
 * without an active tenant (FR-TEN-6); every non-admin request MUST
 * resolve a non-null `tenantId` or fail at the guard.
 *
 * `storeId === null` is the normal case for tenant-level requests
 * (FR-CTX-6) — most settings, user-management, billing, etc. are
 * tenant-scoped without a store.
 *
 * `storeId === null` means only "no active store"; it is NOT store
 * authority. Store authority is `storeAccess` (RT-131) — see
 * `resolveStoreScope` in `store-scope.ts`.
 *
 * `source` records which authentication path produced the context;
 * useful for audit trails and downstream "API vs dashboard" branching.
 */
export interface ResolvedContext {
  readonly userId: string | null;
  readonly tenantId: string | null;
  readonly storeId: string | null;
  readonly isPlatformAdmin: boolean;
  readonly source: "session" | "token" | "ai_operator";
  /**
   * The caller's store authority from its membership, independent of the
   * active store. Set by `TenantContextGuard` for session principals
   * (`{ kind: "all" }` for platform admins). Absent means unresolved —
   * consumers MUST treat that as no store, never as tenant-wide.
   */
  readonly storeAccess?: StoreAccess;
  /**
   * RT-1462 / RT-1468: a platform admin's live support session for this tenant (member or not),
   * when they hold one. Set by `TenantContextGuard` for a platform admin only; absent for every
   * other caller and for a platform admin without one. It is the session `SupportSessionGate`
   * already read, so no new platform-admin database context is opened to learn it.
   */
  readonly supportSession?: { readonly id: string; readonly ticketRef: string | null };
  /**
   * RT-1700 (RT-1645 §8): set ONLY by `AiOperatorAuthGuard`, together with `source: "ai_operator"`, on a POS cashier AI
   * route. The cashier acts through a live AI session on this device and its live admission. `AuthGuard` and
   * `TenantContextGuard` never produce it, so no other route accepts this principal.
   */
  readonly aiOperator?: { readonly aiSessionId: string; readonly admissionId: string; readonly deviceId: string };
}

/**
 * A membership's store authority: every store of the tenant (`'all'`), or
 * exactly the stores granted through `store_access` (`'specific'`).
 */
export type StoreAccess =
  | { readonly kind: "all" }
  | { readonly kind: "specific"; readonly storeIds: readonly string[] };

/**
 * Express request after `TenantContextGuard` has resolved the active
 * context. The `context` field is populated on success; on failure
 * the guard throws and `context` is never observed by downstream code.
 */
export type TenantContextRequest = AuthedRequest & {
  context?: ResolvedContext;
  /** Server-resolved device binding for POS operator write requests. */
  posDeviceId?: string;
  /** RT-639: when the presented device credential stops working, for the rotate-soon hint. */
  deviceRotationExpiry?: Date;
};
