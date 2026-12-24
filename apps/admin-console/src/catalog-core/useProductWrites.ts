import { type ApiResult, errorCodeOf, requestIdOf } from "@/lib/backend-envelope";
/**
 * RT-768 mutation hooks for the product writes (CAT-C2a): edit (PATCH), retire
 * (POST) and, since RTV-124, the default price (PUT). None takes an Idempotency-Key in the contract: the
 * `expectedUpdatedAt` precondition is what makes a repeated request safe (a
 * second one is a 409 `stale_write`). The query client sets `mutations.retry:
 * false`, so nothing here retries on its own; the operator decides.
 *
 * A result carries the mapped failure (`mapProductWriteError`), so components
 * branch on data, not on thrown errors. A request that never completed throws
 * and the component shows its generic banner.
 *
 * On success the returned detail replaces the cached product and the item lists
 * are marked stale, so the next list read sees the change. Nothing else is
 * cached across a scope change: every key carries the tenant.
 */
import {
  type CatalogDefaultPriceSet,
  type CatalogProductDetail,
  type CatalogProductUpdate,
  consoleRetireCatalogProduct,
  consoleSetProductDefaultPrice,
  consoleUpdateCatalogProduct,
} from "@/lib/catalog-queries";
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type ProductWriteFailure,
  type ProductWriteOp,
  type ProductWriteRender,
  mapProductWriteError,
} from "./productFormLogic";
import { type PriceWriteRender, mapPriceWriteError } from "./productPriceLogic";
import { catalogProductKey, normalizeProduct, pickerQueryKeys } from "./useCatalogProduct";

type WriteResult<R> = { ok: true; detail: CatalogProductDetail } | { ok: false; render: R };
export type ProductWriteResult = WriteResult<ProductWriteRender>;

type WriteResponse = ApiResult<CatalogProductDetail>;

function resultOf<R>(
  op: ProductWriteOp,
  res: WriteResponse,
  map: (failure: ProductWriteFailure) => R,
): WriteResult<R> {
  if (res.status < 400 && res.data) return { ok: true, detail: normalizeProduct(res.data) };
  return {
    ok: false,
    render: map({
      op,
      status: res.status,
      code: errorCodeOf(res.error),
      requestId: requestIdOf(res.error),
    }),
  };
}

/** The item lists and the shared product picker (RT-767) both show names and status. */
export function markListsStale(qc: QueryClient, tenantId: string | null): void {
  void qc.invalidateQueries({ queryKey: ["catalog", "products", tenantId] });
  void qc.invalidateQueries({ queryKey: pickerQueryKeys.all(tenantId) });
}

/** After a write: the cache holds the server's answer, the lists are stale. */
function settle(
  qc: QueryClient,
  tenantId: string | null,
  productId: string,
  result: WriteResult<{ kind: string }>,
): void {
  if (result.ok) {
    qc.setQueryData(catalogProductKey(tenantId, productId), result.detail);
    markListsStale(qc, tenantId);
  } else if (["retired", "stale", "unsure"].includes(result.render.kind)) {
    // The item moved under the user, or may have changed (a price whose answer was lost). Mark it stale without reading it now: the
    // form on screen keeps what was typed, and the next view of it re-reads.
    void qc.invalidateQueries({
      queryKey: catalogProductKey(tenantId, productId),
      refetchType: "none",
    });
    markListsStale(qc, tenantId);
  }
}

export function useUpdateProduct(tenantId: string | null, productId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CatalogProductUpdate): Promise<ProductWriteResult> =>
      resultOf("update", await consoleUpdateCatalogProduct(productId, body), mapProductWriteError),
    onSuccess: (result) => settle(qc, tenantId, productId, result),
  });
}

export function useSetProductPrice(tenantId: string | null, productId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CatalogDefaultPriceSet): Promise<WriteResult<PriceWriteRender>> =>
      resultOf("update", await consoleSetProductDefaultPrice(productId, body), mapPriceWriteError),
    onSuccess: (result) => settle(qc, tenantId, productId, result),
    // The answer was lost, so the price may have been written.
    onError: () => settle(qc, tenantId, productId, { ok: false, render: { kind: "unsure" } }),
  });
}

export function useRetireProduct(tenantId: string | null, productId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (expectedUpdatedAt: string): Promise<ProductWriteResult> =>
      resultOf(
        "retire",
        await consoleRetireCatalogProduct(productId, expectedUpdatedAt),
        mapProductWriteError,
      ),
    onSuccess: (result) => settle(qc, tenantId, productId, result),
  });
}
