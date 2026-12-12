/**
 * RT-1752 the inventory read plumbing that the classic inventory screens and VNext Stock share:
 * the read scope and targets, the query keys, typed read errors, one read and keyset-paged reads,
 * and the store's stock locations. Moved from `inventory/useInventory.ts` (RT-728), which
 * re-exports it. Reads only.
 *
 * Keys carry the active tenant and store, so a scope change never shows another scope's rows.
 * Errors are typed, never raw. No read retries on its own (`retry: false`); a 429 carries the
 * server's wait for the banner.
 */
import {
  type ApiResult,
  errorCodeStringOf,
  requestIdOf,
  dataOrThrow as sharedDataOrThrow,
} from "@/lib/backend-envelope";
import {
  type OnHand,
  type PageQuery,
  type StockLocationList,
  type StockMovement,
  type StockMovementList,
  type TrackingIdentity,
  type TrackingIdentityList,
  getOnHand,
  listStockLocations,
  listStoreMovements,
  listTrackingIdentities,
} from "@/lib/inventory-queries";
import { type UseQueryResult, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ReadErrorKind, nextCursorOf, readErrorKind } from "./inventoryReadLogic";

export type InventoryError = {
  kind: ReadErrorKind;
  requestId?: string;
  retryAfter?: number;
  /** RT-1515: the envelope's `error.code`, for views that key their copy by it. */
  code?: string;
};

export interface InventoryScope {
  tenantId: string | null;
  activeStoreId: string | null;
  role: string | null;
}

/** One store's inventory, read within the active scope. */
export interface StoreTarget {
  scope: InventoryScope;
  storeId: string;
}

/** One product at one store, reached from a movement row. */
export interface ProductTarget extends StoreTarget {
  productId: string;
}

function scopeKey({ scope }: StoreTarget) {
  return ["inventory", scope.tenantId, scope.activeStoreId] as const;
}

export const inventoryQueryKeys = {
  movements: (t: StoreTarget) => [...scopeKey(t), "movements", t.storeId] as const,
  locations: (t: StoreTarget) => [...scopeKey(t), "locations", t.storeId] as const,
  onHand: (t: ProductTarget) => [...scopeKey(t), "on-hand", t.storeId, t.productId] as const,
  // Identities are tenant-wide, not store-scoped.
  tracking: (t: ProductTarget) => [...scopeKey(t), "tracking", t.productId] as const,
};

class InventoryFetchError extends Error {
  constructor(readonly detail: InventoryError) {
    super("inventory");
  }
}

function errorOf(error: unknown): InventoryError | undefined {
  if (!error) return undefined;
  return error instanceof InventoryFetchError ? error.detail : { kind: "generic" };
}

function dataOrThrow<P>(res: ApiResult<P>): P {
  return sharedDataOrThrow(
    res,
    (r) =>
      new InventoryFetchError({
        kind: readErrorKind(r.status),
        requestId: requestIdOf(r.error),
        retryAfter: r.retryAfter,
        code: errorCodeStringOf(r.error),
      }),
  );
}

// --- Single reads -------------------------------------------------------------------

export interface ReadState<T> {
  data?: T;
  isLoading: boolean;
  /** A failure with nothing on screen. */
  error?: InventoryError;
  /** A re-read failed while the earlier answer stays on screen. */
  inlineError?: InventoryError;
  retry: () => void;
}

function readState<T>(result: UseQueryResult<T>): ReadState<T> {
  const failure = errorOf(result.error);
  const has = result.data !== undefined;
  return {
    data: result.data,
    isLoading: result.isLoading,
    error: has ? undefined : failure,
    inlineError: has ? failure : undefined,
    retry: () => void result.refetch(),
  };
}

/** One read: requested only with a tenant, never retried on its own. */
export function useInventoryRead<T>(read: {
  queryKey: readonly unknown[];
  scope: InventoryScope;
  load: () => Promise<ApiResult<T>>;
}): ReadState<T> {
  const result = useQuery({
    queryKey: read.queryKey,
    enabled: Boolean(read.scope.tenantId),
    queryFn: () => read.load().then(dataOrThrow),
    retry: false,
  });
  return readState(result);
}

export function useStockLocations(target: StoreTarget): ReadState<StockLocationList> {
  return useInventoryRead({
    queryKey: inventoryQueryKeys.locations(target),
    scope: target.scope,
    load: () => listStockLocations(target.storeId),
  });
}

// --- Paged reads --------------------------------------------------------------------

export interface PagedState<T> {
  rows: T[];
  isLoading: boolean;
  /** A failure with nothing loaded yet. */
  error?: InventoryError;
  /** A later page (or a re-read) failed: the loaded rows stay. */
  inlineError?: InventoryError;
  /** Retries what failed: the failed page after a Load more, else the read. */
  retry: () => void;
  hasMore: boolean;
  isFetchingNextPage: boolean;
  /** Any fetch in flight: the first page, a re-read or a later page. */
  isFetching: boolean;
  loadMore: () => void;
}

interface InfiniteLike<P> {
  data?: { pages: P[] };
  error: unknown;
  isLoading: boolean;
  isFetchNextPageError: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetching: boolean;
  fetchNextPage: () => Promise<unknown>;
  refetch: () => Promise<unknown>;
}

function pagedState<T, P extends { items: T[] }>(result: InfiniteLike<P>): PagedState<T> {
  const pages = result.data?.pages ?? [];
  const failure = errorOf(result.error);
  const loadMore = () => {
    // Not while any read is in flight: a next page started during a Refresh cancels that refetch.
    if (result.hasNextPage && !result.isFetching) void result.fetchNextPage();
  };
  return {
    rows: pages.flatMap((p) => p.items),
    isLoading: result.isLoading,
    error: pages.length === 0 ? failure : undefined,
    inlineError: pages.length > 0 ? failure : undefined,
    retry: () => (result.isFetchNextPageError ? loadMore() : void result.refetch()),
    hasMore: result.hasNextPage,
    isFetchingNextPage: result.isFetchingNextPage,
    isFetching: result.isFetching,
    loadMore,
  };
}

const FIRST_PAGE: string | undefined = undefined;

/** A keyset-paged read: Load more follows `nextCursor`; a null cursor ends it. */
export function useInventoryPages<T, P extends { items: T[]; nextCursor?: string | null }>(read: {
  queryKey: readonly unknown[];
  scope: InventoryScope;
  fetchPage: (query: PageQuery) => Promise<ApiResult<P>>;
}): PagedState<T> {
  const result = useInfiniteQuery({
    queryKey: read.queryKey,
    enabled: Boolean(read.scope.tenantId),
    initialPageParam: FIRST_PAGE,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      read.fetchPage(pageParam ? { cursor: pageParam } : {}).then(dataOrThrow<P>),
    getNextPageParam: nextCursorOf,
    retry: false,
  });
  return pagedState<T, P>(result);
}

/** RT-1806 S-B1 (moved from inventory/useInventory.ts): the store's whole ledger (`scope=all`), newest first. */
export function useStoreMovements(target: StoreTarget): PagedState<StockMovement> {
  return useInventoryPages<StockMovement, StockMovementList>({
    queryKey: inventoryQueryKeys.movements(target),
    scope: target.scope,
    fetchPage: (query) => listStoreMovements(target.storeId, query),
  });
}

/** RT-1806 S-B2 (moved from inventory/useInventory.ts): one product's on-hand at one store. */
export function useOnHand(target: ProductTarget): ReadState<OnHand> {
  return useInventoryRead({
    queryKey: inventoryQueryKeys.onHand(target),
    scope: target.scope,
    load: () => getOnHand(target.storeId, target.productId),
  });
}

/** RT-1806 S-B2 (moved): the product's tracking identities; only mounted for owner / tenant_admin. */
export function useTrackingIdentities(target: ProductTarget): PagedState<TrackingIdentity> {
  return useInventoryPages<TrackingIdentity, TrackingIdentityList>({
    queryKey: inventoryQueryKeys.tracking(target),
    scope: target.scope,
    fetchPage: (query) => listTrackingIdentities(target.productId, query),
  });
}
