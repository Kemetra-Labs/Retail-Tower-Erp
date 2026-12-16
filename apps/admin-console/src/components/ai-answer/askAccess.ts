/**
 * RT-1852: the store scope an Ask panel may offer, as the server decides it (`msx.scope.ts`,
 * `context/store-scope.ts`). Shared by the Manager Sales, Shift & Cash and Ops panels so that none
 * of them offers what the server will refuse, and all of them fail closed when the context cannot
 * say.
 */
import type { ActiveContextValue } from "@/context/useActiveContext";

type Context = ActiveContextValue["context"];
type Membership = NonNullable<NonNullable<Context>["memberships"]>[number];

/** The roles the server widens past the session's active store (`msx.scope.ts`). */
const TENANT_WIDE_ROLES: readonly string[] = ["owner", "tenant_admin"];

export interface AskAccess {
  /** The caller's membership of the tenant; undefined when the context does not list it. */
  membership: Membership | undefined;
  /** May ask about every store of the tenant (an empty store list). */
  tenantWide: boolean;
  /** The one store the server narrows this caller to (its active store), or null. */
  onlyStoreId: string | null;
}

/**
 * The caller's Ask scope as the server decides it: a missing membership is no access at all (the
 * server refuses with its 404); a role the server does not widen is narrowed to the session's
 * active store when one is set; otherwise `all` store access is tenant-wide.
 */
export function askAccessOf(context: Context, tenantId: string): AskAccess {
  const membership = context?.memberships?.find((m) => m.tenant_id === tenantId);
  if (membership === undefined) return { membership, tenantWide: false, onlyStoreId: null };
  const role = context?.active_role_code ?? "";
  const activeStoreId = context?.active_store?.id ?? null;
  if (activeStoreId !== null && !TENANT_WIDE_ROLES.includes(role)) {
    return { membership, tenantWide: false, onlyStoreId: activeStoreId };
  }
  return {
    membership,
    tenantWide: membership.store_access_kind !== "specific",
    onlyStoreId: null,
  };
}
