/**
 * RTV-167 the reads behind «By product»: pages of `consoleGetSalesByProduct` for one range and one
 * store or the whole scope. The key carries the tenant and the whole query. `readAll` walks every
 * page for the download, in the largest page the server allows (normally one request).
 */
import {
  type ByProductFailure,
  type ProductSales,
  type SalesByProduct,
  type SalesByProductQuery,
  consoleGetSalesByProduct,
  mapByProductError,
} from "@/lib/sales-by-product-queries";
import { useInfiniteQuery } from "@tanstack/react-query";

const DOWNLOAD_PAGE_SIZE = 999;

class ByProductFetchError extends Error {
  constructor(readonly failure: ByProductFailure) {
    super("sales-by-product");
  }
}

function failureOf(error: unknown): ByProductFailure | undefined {
  if (!error) return undefined;
  return error instanceof ByProductFetchError ? error.failure : { kind: "failed" };
}

async function readPage(
  query: SalesByProductQuery,
  cursor: string | null,
  pageSize?: number,
): Promise<SalesByProduct> {
  const res = await consoleGetSalesByProduct({
    ...query,
    ...(cursor ? { cursor } : {}),
    ...(pageSize ? { page_size: pageSize } : {}),
  });
  if (res.status !== 200 || !res.data) {
    throw new ByProductFetchError(mapByProductError(res.status, res.error));
  }
  return res.data;
}

/** Every row of the range, with the first page's totals and payments. */
export async function readAllByProduct(query: SalesByProductQuery): Promise<SalesByProduct> {
  const first = await readPage(query, null, DOWNLOAD_PAGE_SIZE);
  const items: ProductSales[] = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await readPage(query, cursor, DOWNLOAD_PAGE_SIZE);
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return { ...first, items, nextCursor: null };
}

export function useSalesByProduct(tenantId: string | null, query: SalesByProductQuery | null) {
  const enabled = Boolean(tenantId) && query !== null;
  const result = useInfiniteQuery({
    queryKey: ["sales-by-product", tenantId, query],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => readPage(query as SalesByProductQuery, pageParam),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
  const pages = result.data?.pages;
  return {
    report: pages?.[0],
    items: pages?.flatMap((p) => p.items) ?? [],
    isLoading: enabled && result.isLoading,
    error: failureOf(result.error),
    hasMore: result.hasNextPage,
    loadingMore: result.isFetchingNextPage,
    loadMore: () => void result.fetchNextPage(),
    retry: () => void result.refetch(),
  };
}
