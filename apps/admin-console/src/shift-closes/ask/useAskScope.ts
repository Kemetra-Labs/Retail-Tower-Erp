/**
 * RT-1849: the stores an Ask panel offers (as the scope menu lists them) and whether the caller's
 * store access is tenant-wide, shared by the Manager Sales and Shift & Cash panels. Null until the
 * store directory has loaded.
 *
 * RT-1852: the panels offer what the server will answer, and fail closed when the context cannot
 * say (`askAccessOf`).
 */
import { askAccessOf } from "@/components/ai-answer/askAccess";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { type ScopeStore, scopeMenuStores } from "@/shell/scope-stores";
import { useStoreDirectory } from "../useShiftCloses";

export function useAskScope(
  tenantId: string,
): { stores: Array<ScopeStore & { timezone?: string | null }>; tenantWide: boolean } | null {
  const { context } = useActiveContextValue();
  const directory = useStoreDirectory(tenantId);
  if (!directory.ready) return null;
  const access = askAccessOf(context, tenantId);
  if (access.membership === undefined) return { stores: [], tenantWide: false };
  const listed = scopeMenuStores(directory.stores, access.membership, null);
  return {
    stores:
      access.onlyStoreId === null ? listed : listed.filter((s) => s.id === access.onlyStoreId),
    tenantWide: access.tenantWide,
  };
}
