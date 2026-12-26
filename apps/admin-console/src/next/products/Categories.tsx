import { canWriteCatalog } from "@/catalog-core/productFormLogic";
import {
  type CatalogScope,
  catalogQueryKeys,
  useCatalogCategories,
} from "@/catalog-core/useCatalog";
import {
  useCreateCategory,
  useRenameCategory,
  useRetireCategory,
} from "@/catalog-core/useCategories";
import { useStoreLimited } from "@/context/useStoreAccess";
import { NameList } from "./NameList";
import { CATEGORY_PANELS, categoryProductsPath } from "./categoriesLogic";
import type { ProductsCopy } from "./copy";
import type { NameKind } from "./nameKind";

/**
 * RTV-165 the Categories view (the shared name list): add, rename and retire the tenant's product
 * categories. Owner and tenant admin with access to every store manage them; Backend-Core is the
 * authority. A retire is refused while products or offers use the category.
 */
const CATEGORY_KIND: NameKind = {
  ns: "categories",
  dom: "category",
  panels: CATEGORY_PANELS,
  title: (c) => c.tCategories,
  words: (c) => c.categoryWords,
  listKey: catalogQueryKeys.categories,
  useList: (tenantId) => {
    const list = useCatalogCategories(tenantId, true);
    return {
      rows: list.categories.map((x) => ({
        id: x.categoryId,
        name: x.name,
        updatedAt: x.updatedAt,
      })),
      isLoading: list.isLoading,
      failed: list.failed,
      failure: list.failure,
      retry: list.retry,
    };
  },
  useWrites: (tenantId) => {
    const create = useCreateCategory(tenantId);
    const rename = useRenameCategory(tenantId);
    const retire = useRetireCategory(tenantId);
    return {
      pending: create.isPending || rename.isPending || retire.isPending,
      create: create.mutateAsync,
      rename: rename.mutateAsync,
      retire: retire.mutateAsync,
    };
  },
  useCanManage: (role) => {
    const limited = useStoreLimited();
    return canWriteCatalog(role) && !limited;
  },
  productsPath: categoryProductsPath,
};

export function Categories(
  p: Readonly<{ c: ProductsCopy; scope: CatalogScope }>,
): React.JSX.Element {
  return <NameList {...p} kind={CATEGORY_KIND} />;
}
