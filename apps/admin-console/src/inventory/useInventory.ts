/**
 * RT-728 query hooks for the inventory read views: a store's movement ledger
 * (keyset paged, newest first), its stock locations, one product's on-hand at
 * the store, and the product's tracking identities. Reads only: there is no
 * mutation here.
 *
 * Keys carry the active tenant and store, so a scope change never shows another
 * scope's rows. Errors are typed, never raw. No read retries on its own
 * (`retry: false`); a 429 carries the server's wait for the banner, and the
 * shared clock gates every Load more / Retry (GatedButton).
 */
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import type {
  OnHand,
  StockMovement,
  StockMovementList,
  TrackingIdentity,
  TrackingIdentityList,
} from "@/lib/inventory-queries";
import { getOnHand, listStoreMovements, listTrackingIdentities } from "@/lib/inventory-queries";
import {
  type InventoryScope,
  type PagedState,
  type ProductTarget,
  type ReadState,
  type StoreTarget,
  inventoryQueryKeys,
  useInventoryPages,
  useInventoryRead,
} from "@/stock-core/inventoryRead";
import { useStoreList } from "@/stores/useStoreQueries";

// RT-1752 the read plumbing lives in stock-core, shared with VNext Stock; these paths stay for
// the inventory, count and tracking screens and their tests.
export {
  type InventoryError,
  type InventoryScope,
  type PagedState,
  type ProductTarget,
  type ReadState,
  useInventoryPages,
  useInventoryRead,
  useStockLocations,
} from "@/stock-core/inventoryRead";

/** Active tenant + store (the query scope) and the active role, from RF-1's context. */
export function useInventoryScope(): InventoryScope {
  const { context } = useActiveContextValue();
  return {
    tenantId: context?.active_tenant?.id ?? null,
    activeStoreId: context?.active_store?.id ?? null,
    role: roleCodeOf(context),
  };
}

/** The store's display name from the tenant's store list, once it has loaded. */
export function useStoreName(tenantId: string | null, storeId: string): string | undefined {
  const { result } = useStoreList(tenantId);
  return result?.kind === "rows" ? result.rows.find((s) => s.id === storeId)?.name : undefined;
}

/** The store's IANA time zone from the tenant's store list, once it has loaded. */
export function useStoreTimeZone(tenantId: string | null, storeId: string): string | undefined {
  const { result } = useStoreList(tenantId);
  return result?.kind === "rows" ? result.rows.find((s) => s.id === storeId)?.timezone : undefined;
}

export function useOnHand(target: ProductTarget): ReadState<OnHand> {
  return useInventoryRead({
    queryKey: inventoryQueryKeys.onHand(target),
    scope: target.scope,
    load: () => getOnHand(target.storeId, target.productId),
  });
}

/** The store's whole ledger (`scope=all`), newest first. */
export function useStoreMovements(target: StoreTarget): PagedState<StockMovement> {
  return useInventoryPages<StockMovement, StockMovementList>({
    queryKey: inventoryQueryKeys.movements(target),
    scope: target.scope,
    fetchPage: (query) => listStoreMovements(target.storeId, query),
  });
}

/** The product's tracking identities; only mounted for owner / tenant_admin. */
export function useTrackingIdentities(target: ProductTarget): PagedState<TrackingIdentity> {
  return useInventoryPages<TrackingIdentity, TrackingIdentityList>({
    queryKey: inventoryQueryKeys.tracking(target),
    scope: target.scope,
    fetchPage: (query) => listTrackingIdentities(target.productId, query),
  });
}
