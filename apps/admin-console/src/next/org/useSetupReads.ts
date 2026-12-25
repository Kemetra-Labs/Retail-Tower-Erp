import { useCatalogList, useCatalogScope } from "@/catalog-core/useCatalog";
import { useDeviceList, useDeviceScope } from "@/lib/useDevices";
import { useWarehouseMappings } from "@/lib/useErpMappings";
import { useItemSetup } from "@/lib/useItemSetup";
import { useMembers } from "@/lib/useMembers";
import { useStoreList } from "@/lib/useStoreList";
import { useTenantAccess } from "@/lib/useTenantAccess";
import { useVatSettingQuery } from "@/lib/useVatSetting";
import type { Read, SetupReads } from "./setupLogic";

/**
 * RTV-151 the checklist's reads: the hooks and cache keys the steps' own screens use, so opening it
 * after them reads nothing twice. They run only while the view is open; the VAT and device reads
 * write an audit row on the server, as their own screens do. A failed re-read counts as failed even
 * when older data is still in the cache, and so does an answer without the contract's shape.
 */
function readOf<T>(loading: boolean, failed: boolean, data: T | undefined): Read<T> {
  if (failed) return { kind: "failed" };
  if (loading) return { kind: "loading" };
  return data === undefined ? { kind: "failed" } : { kind: "ok", data };
}

/** A read that carries its refusal in its result. */
function readOfResult<R, T>(loading: boolean, failed: boolean, result: R, pick: (r: R) => T) {
  return readOf<NonNullable<T>>(loading, failed, pick(result) ?? undefined);
}

const PRODUCTS = { status: "active", limit: 100 } as const;
const ONE_ACTIVE_TILL = { trust_state: "active", page_size: 1 } as const;

export function useSetupReads(tenantId: string): { reads: SetupReads; again: () => void } {
  const access = useTenantAccess(tenantId, true);
  const stores = useStoreList(tenantId);
  const vat = useVatSettingQuery(tenantId);
  const warehouses = useWarehouseMappings(tenantId, true);
  const products = useCatalogList(useCatalogScope(), PRODUCTS);
  const items = useItemSetup(tenantId);
  const tills = useDeviceList(useDeviceScope(), ONE_ACTIVE_TILL);
  const members = useMembers(tenantId);

  const reads: SetupReads = {
    access: readOfResult(access.isLoading, access.isError, access.data, (d) => d),
    stores: readOfResult(stores.isLoading, stores.isError, stores.result, (r) =>
      r?.kind === "rows" && Array.isArray(r.rows) ? r.rows : undefined,
    ),
    vat: readOfResult(vat.isLoading, vat.isError, vat.data, (r) =>
      r?.kind === "ok" ? r.setting : undefined,
    ),
    warehouses: readOf(
      warehouses.isLoading,
      !!(warehouses.failure ?? warehouses.staleFailure),
      warehouses.rows,
    ),
    products: readOf(products.isLoading, !!(products.error ?? products.inlineError), {
      rows: products.rows,
      ended: products.ended,
    }),
    items: readOfResult(
      items.isLoading,
      !!(items.failure ?? items.staleFailure),
      items.data,
      (d) => (d?.counts ? d : undefined),
    ),
    till: readOf(tills.isLoading, !!(tills.error ?? tills.inlineError), tills.rows.length > 0),
    people: readOfResult(members.isLoading, members.isError, members.result, (r) =>
      r?.kind === "rows" ? r.rows.filter((m) => !m.revoked).length : undefined,
    ),
  };
  const again = () => {
    void access.refetch();
    stores.refetch();
    void vat.refetch();
    warehouses.retry();
    products.restart();
    items.retry();
    tills.retry();
    members.refetch();
  };
  return { reads, again };
}
