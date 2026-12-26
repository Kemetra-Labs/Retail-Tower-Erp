import { canManageBrands } from "@/catalog-core/brandLogic";
import {
  brandQueryKeys,
  useCatalogBrands,
  useCreateBrand,
  useRenameBrand,
} from "@/catalog-core/useBrands";
import type { CatalogScope } from "@/catalog-core/useCatalog";
import { NameList } from "./NameList";
import { BRAND_PANELS, brandProductsPath, brandReadKind } from "./brandsLogic";
import type { ProductsCopy } from "./copy";
import type { NameKind } from "./nameKind";

/**
 * RT-1743 (S5) the Brands view (the shared name list), on the existing brand read and commands
 * (RT-1334). There is no retire, delete, merge or product count in the contract, so none is offered.
 * Its one read, the list, is shared with the Catalog's brand filter.
 */
const BRAND_KIND: NameKind = {
  ns: "brands",
  dom: "brand",
  panels: BRAND_PANELS,
  title: (c) => c.tBrands,
  words: (c) => c.brandWords,
  listKey: brandQueryKeys.list,
  useList: (tenantId) => {
    const list = useCatalogBrands(tenantId);
    const failure = list.failure
      ? { kind: brandReadKind(list.failure.status), requestId: list.failure.requestId }
      : undefined;
    return {
      rows: list.brands.map((b) => ({ id: b.brandId, name: b.name, updatedAt: b.updatedAt })),
      isLoading: list.isLoading,
      failed: list.failed,
      failure,
      retry: list.retry,
    };
  },
  useWrites: (tenantId) => {
    const create = useCreateBrand(tenantId);
    const rename = useRenameBrand(tenantId);
    return {
      pending: create.isPending || rename.isPending,
      create: create.mutateAsync,
      rename: ({ id, ...input }) => rename.mutateAsync({ brandId: id, ...input }),
    };
  },
  useCanManage: canManageBrands,
  productsPath: brandProductsPath,
};

export function Brands(p: Readonly<{ c: ProductsCopy; scope: CatalogScope }>): React.JSX.Element {
  return <NameList {...p} kind={BRAND_KIND} />;
}
