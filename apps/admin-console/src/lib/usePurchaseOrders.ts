/**
 * RTV-59 purchase order reads (react-query), on the purchasing keys so every purchasing write
 * refreshes them. No read retries on its own.
 */
import {
  type PurchaseOrder,
  getPurchaseOrder,
  getPurchaseOrdersSetting,
  listPurchaseOrders,
} from "@/lib/purchase-order-queries";
import {
  type PagedList,
  ReadFailure,
  purchasingKeys,
  readErrorOf,
  readFailureOf,
  usePagedList,
} from "@/lib/usePurchasing";
import { useQuery } from "@tanstack/react-query";

/** Whether the tenant keeps purchase orders. A 404 reads as off; another failure as not known. */
export type OrdersSwitch = "loading" | "on" | "off" | "failed";

export function useOrdersSwitch(tenantId: string | null): {
  state: OrdersSwitch;
  retry: () => void;
} {
  const query = useQuery({
    queryKey: purchasingKeys.list(tenantId, "order-switch"),
    enabled: Boolean(tenantId),
    retry: false,
    queryFn: async () => {
      const res = await getPurchaseOrdersSetting();
      if (res.status === 404) return false;
      if (res.status >= 400 || !res.data) throw readFailureOf(res);
      return res.data.enabled === true;
    },
  });
  const state = (): OrdersSwitch => {
    if (query.data !== undefined) return query.data ? "on" : "off";
    return query.isError ? "failed" : "loading";
  };
  return { state: state(), retry: () => void query.refetch() };
}

/** Every page of a store's orders that still expect goods: all of them, or a failure. */
async function readOnTheWay(storeId: string): Promise<PurchaseOrder[]> {
  const rows: PurchaseOrder[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const res = await listPurchaseOrders(storeId, { view: "on_the_way", pageSize: 200, pageToken });
    if (res.status >= 400 || !res.data) throw readFailureOf(res);
    rows.push(...res.data.items);
    pageToken = res.data.nextPageToken || undefined;
    if (pageToken && seen.has(pageToken)) throw new ReadFailure({ kind: "generic" });
    if (pageToken) seen.add(pageToken);
  } while (pageToken);
  return rows;
}

export type OrdersView = "on_the_way" | "all";

/** The list of one view: everything on the way at once, or all orders a page at a time. */
export function useOrderList(
  tenantId: string,
  storeId: string,
  view: OrdersView,
): PagedList<PurchaseOrder> {
  const way = useQuery({
    queryKey: purchasingKeys.list(tenantId, "orders", storeId, "on_the_way"),
    enabled: view === "on_the_way",
    retry: false,
    queryFn: () => readOnTheWay(storeId),
  });
  const all = usePagedList<PurchaseOrder>(
    purchasingKeys.list(tenantId, "orders", storeId, "all"),
    view === "all",
    (pageToken) => listPurchaseOrders(storeId, { pageToken }),
  );
  if (view === "all") return all;
  return {
    rows: way.data ?? [],
    hasMore: false,
    isLoading: way.isLoading,
    isFetchingNextPage: false,
    error: readErrorOf(way.error),
    loadMore: () => undefined,
    retry: () => void way.refetch(),
  };
}

export function useOrder(tenantId: string, orderId: string) {
  const query = useQuery({
    queryKey: purchasingKeys.list(tenantId, "order", orderId),
    enabled: Boolean(orderId),
    retry: false,
    // Every opening of an order reads it again.
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await getPurchaseOrder(orderId);
      if (res.status >= 400 || !res.data) throw readFailureOf(res);
      return res.data;
    },
  });
  return {
    order: query.data,
    error: readErrorOf(query.error),
    /** Read since this opening, so not only an older cached copy. */
    fresh: query.isFetchedAfterMount,
    retry: () => void query.refetch(),
  };
}
