/**
 * RT-1515 (PR 1) query hooks for the read-only shipment-Transfer views: the
 * tenant's Transfers (newest first, keyset paged, by the contract's filters),
 * one Transfer, and its receipts (oldest first, keyset paged). Reads only.
 *
 * They reuse the inventory read plumbing (typed errors carrying `error.code`,
 * no self-retry, a failed continuation keeps the loaded rows). Keys carry the
 * active tenant and store and every filter, so a scope or filter change starts
 * a fresh list and never stitches rows from two snapshots (UX-10.19).
 */
import {
  type ShipmentTransfer,
  type ShipmentTransferFilter,
  type ShipmentTransferList,
  type ShipmentTransferReceipt,
  type ShipmentTransferReceiptList,
  type TrackingIdentity,
  type TrackingIdentityList,
  getShipmentTransfer,
  listShipmentTransferReceipts,
  listShipmentTransfers,
  listTrackingIdentities,
} from "@/lib/inventory-queries";
import { useStoreList } from "@/lib/useStoreList";
import {
  type InventoryScope,
  type PagedState,
  type ReadState,
  useInventoryPages,
  useInventoryRead,
} from "./inventoryRead";

const base = (scope: InventoryScope) => ["transfers", scope.tenantId, scope.activeStoreId] as const;

export function useShipmentTransfers(
  scope: InventoryScope,
  filter: ShipmentTransferFilter,
): PagedState<ShipmentTransfer> {
  return useInventoryPages<ShipmentTransfer, ShipmentTransferList>({
    queryKey: [
      ...base(scope),
      "list",
      filter.storeId ?? "",
      filter.direction ?? "",
      filter.state ?? "",
    ],
    scope,
    fetchPage: (query) => listShipmentTransfers(filter, query),
  });
}

export function useShipmentTransfer(
  scope: InventoryScope,
  transferId: string,
): ReadState<ShipmentTransfer> {
  return useInventoryRead({
    queryKey: [...base(scope), "transfer", transferId],
    scope,
    load: () => getShipmentTransfer(transferId),
  });
}

export function useShipmentTransferReceipts(
  scope: InventoryScope,
  transferId: string,
): PagedState<ShipmentTransferReceipt> {
  return useInventoryPages<ShipmentTransferReceipt, ShipmentTransferReceiptList>({
    queryKey: [...base(scope), "receipts", transferId],
    scope,
    fetchPage: (query) => listShipmentTransferReceipts(transferId, query),
  });
}

/** A batch product's tracking identities, for a Transfer line's batch choice (owner, tenant_admin). */
export function useTransferIdentities(
  scope: InventoryScope,
  productId: string,
): PagedState<TrackingIdentity> {
  return useInventoryPages<TrackingIdentity, TrackingIdentityList>({
    queryKey: [...base(scope), "identities", productId],
    scope,
    fetchPage: (page) => listTrackingIdentities(productId, page),
  });
}

/**
 * A new Transfer's destination choices: every ACTIVE store of the tenant except the source. It reads
 * the tenant's store list, never the caller's own stores, so a store-limited caller may send
 * anywhere (the API decides).
 */
export function useTransferDestinations(tenantId: string | null, sourceId: string) {
  const { result, isError, refetch } = useStoreList(tenantId);
  const rows = result?.kind === "rows" ? result.rows : [];
  return {
    options: rows
      .filter((s) => s.id !== sourceId && s.is_active !== false)
      .map((s) => ({ id: s.id, name: s.name })),
    failed: isError || result?.kind === "error",
    /** The tenant's store list has been read, so an id missing from `options` is really gone. */
    loaded: result?.kind === "rows",
    retry: refetch,
  };
}
