/**
 * RT-1338 brand reads and writes (react-query). The list is the tenant's whole non-retired set
 * (not paginated), keyed by tenant so a tenant switch re-queries. The same list feeds the product
 * form's brand select, the catalog's brand filter and the offer editor's brand picker.
 */
import {
  type CatalogBrand,
  consoleCreateCatalogBrand,
  consoleListCatalogBrands,
  consoleRenameCatalogBrand,
} from "@/lib/brand-queries";
import { errorRequestIdOf } from "@/lib/write-outcome";
import { useQuery } from "@tanstack/react-query";
import { classifyBrandWrite } from "./brandLogic";
import { useChangeName, useCreateName } from "./useNameWrites";

export const brandQueryKeys = {
  list: (tenantId: string | null) => ["catalog", "brands", tenantId] as const,
};

export interface BrandListState {
  brands: readonly CatalogBrand[];
  isLoading: boolean;
  /** The list could not be read: forms keep working without it. */
  failed: boolean;
  /** RT-1743: what the failed read answered (VNext names the request id); absent when it did not fail. */
  failure?: { status: number; requestId?: string };
  retry: () => void;
}

class BrandReadFailure extends Error {
  constructor(
    readonly status: number,
    readonly requestId?: string,
  ) {
    super("brand-read");
  }
}

/** A read that threw without an answer (offline, aborted) reads as status 0. */
function failureOf(error: Error): { status: number; requestId?: string } {
  return error instanceof BrandReadFailure
    ? { status: error.status, requestId: error.requestId }
    : { status: 0 };
}

export function useCatalogBrands(tenantId: string | null, enabled = true): BrandListState {
  const result = useQuery<readonly CatalogBrand[]>({
    queryKey: brandQueryKeys.list(tenantId),
    enabled: enabled && Boolean(tenantId),
    queryFn: async () => {
      const res = await consoleListCatalogBrands();
      if (res.status >= 400 || !res.data) {
        throw new BrandReadFailure(res.status, errorRequestIdOf(res.error));
      }
      return res.data.items;
    },
    retry: false,
  });
  return {
    brands: result.data ?? [],
    isLoading: result.isLoading && Boolean(tenantId),
    failed: result.isError,
    ...(result.error ? { failure: failureOf(result.error) } : {}),
    retry: () => void result.refetch(),
  };
}

export function useCreateBrand(tenantId: string | null) {
  return useCreateName(brandQueryKeys.list(tenantId), async (name, key) =>
    classifyBrandWrite(await consoleCreateCatalogBrand(name, key), "create"),
  );
}

export interface RenameInput {
  brandId: string;
  name: string;
  expectedUpdatedAt: string;
}

export function useRenameBrand(tenantId: string | null) {
  return useChangeName(brandQueryKeys.list(tenantId), async (input: RenameInput) =>
    classifyBrandWrite(
      await consoleRenameCatalogBrand(input.brandId, input.name, input.expectedUpdatedAt),
      "rename",
    ),
  );
}
