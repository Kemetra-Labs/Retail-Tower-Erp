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

const rowKey = (i: ProductSales): string =>
  JSON.stringify([i.currencyCode, i.productRef ?? i.name, i.unit]);

/** Pages are read one at a time, so sales received in between show as a change of the figures. */
const sameFigures = (a: SalesByProduct, b: SalesByProduct): boolean =>
  JSON.stringify([a.totals, a.payments]) === JSON.stringify([b.totals, b.payments]);

/** Null when the figures moved between pages, so the rows cannot be trusted to add up. */
async function readOnce(query: SalesByProductQuery): Promise<SalesByProduct | null> {
  const first = await readPage(query, null, DOWNLOAD_PAGE_SIZE);
  const items: ProductSales[] = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await readPage(query, cursor, DOWNLOAD_PAGE_SIZE);
    if (!sameFigures(first, page)) return null;
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  if (new Set(items.map(rowKey)).size !== items.length) return null;
  return { ...first, items, nextCursor: null };
}

/** Every row of the range, with its totals and payments; read again once if sales moved it. */
export async function readAllByProduct(query: SalesByProductQuery): Promise<SalesByProduct> {
  const all = (await readOnce(query)) ?? (await readOnce(query));
  if (!all) throw new ByProductFetchError({ kind: "failed" });
  return all;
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
  const first = pages?.[0];
  const rows = pages?.flatMap((p) => p.items) ?? [];
  const items = [...new Map(rows.map((i) => [rowKey(i), i])).values()];
  return {
    report: first,
    items,
    changed: pages?.some((p) => first && !sameFigures(first, p)) ?? false,
    isLoading: enabled && result.isLoading,
    // A failed «load more» keeps what is already on screen.
    error: pages ? undefined : failureOf(result.error),
    moreFailed: result.isFetchNextPageError,
    hasMore: result.hasNextPage,
    loadingMore: result.isFetchingNextPage,
    loadMore: () => void result.fetchNextPage(),
    retry: () => void result.refetch(),
  };
}
