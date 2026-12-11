import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { useShell } from "../frame/context";

/** Roles the server does not narrow to the active store (Backend-Core operator-store-scope, RT-51 D6). */
const TENANT_WIDE_ROLES: ReadonlySet<string> = new Set(["owner", "tenant_admin"]);

export type StoreOption = readonly [id: string, label: string];

/**
 * The stores a pairing code can be issued in, as the server scopes the issue: a tenant-wide role
 * (a platform admin decides as an owner) gets the membership's stores; any other role with an
 * active store gets only that store. A store offered here and refused on submit is a dead end.
 */
export function issueScopeStores(
  rows: readonly { id: string; name?: string | null }[],
  role: string | null,
  activeStoreId: string | null | undefined,
): StoreOption[] {
  const narrowed = !(role !== null && TENANT_WIDE_ROLES.has(role)) && Boolean(activeStoreId);
  return rows
    .filter((s) => !narrowed || s.id === activeStoreId)
    .map((s) => [s.id, s.name ?? s.id] as const);
}

/** The person's stores for a pairing-code issue, narrowed as the server narrows it. */
export function useIssueStores() {
  const owned = useShell().adapter.useStores();
  const { context } = useActiveContextValue();
  const stores = issueScopeStores(owned.rows, roleCodeOf(context), context?.active_store?.id);
  return { stores, state: owned.state, retry: owned.retry };
}

/** A store's label: the roster's name, then the picker's, then the id (the same in both steps). */
export function storeLabel(
  nameOf: (id: string) => string | undefined,
  stores: readonly StoreOption[],
  id: string,
): string {
  return nameOf(id) ?? stores.find(([sid]) => sid === id)?.[1] ?? id;
}
