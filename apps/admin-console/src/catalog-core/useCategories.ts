/**
 * RTV-165 category writes. The list is the flat read `useCatalogCategories` shares with the
 * Catalog's filter, the product editor and the offer editor.
 */
import {
  consoleCreateCatalogCategory,
  consoleRenameCatalogCategory,
  consoleRetireCatalogCategory,
} from "@/lib/category-queries";
import type { WrapperResult } from "@/lib/write-outcome";
import { type NameOp, type NameWriteOutcome, classifyNameRefusal } from "./nameWrite";
import { catalogQueryKeys } from "./useCatalog";
import { useChangeName, useCreateName } from "./useNameWrites";

function classifyCategoryWrite(
  result: WrapperResult & { data?: unknown },
  op: NameOp,
): NameWriteOutcome {
  if (result.status < 300 && result.data) return { kind: "ok" };
  return classifyNameRefusal(result, op, "categories");
}

export function useCreateCategory(tenantId: string | null) {
  return useCreateName(catalogQueryKeys.categories(tenantId), async (name, key) =>
    classifyCategoryWrite(await consoleCreateCatalogCategory(name, key), "create"),
  );
}

export function useRenameCategory(tenantId: string | null) {
  return useChangeName(
    catalogQueryKeys.categories(tenantId),
    async (input: { id: string; name: string; expectedUpdatedAt: string }) =>
      classifyCategoryWrite(
        await consoleRenameCatalogCategory(input.id, input.name, input.expectedUpdatedAt),
        "rename",
      ),
  );
}

export function useRetireCategory(tenantId: string | null) {
  return useChangeName(
    catalogQueryKeys.categories(tenantId),
    async (input: { id: string; expectedUpdatedAt: string }) =>
      classifyCategoryWrite(
        await consoleRetireCatalogCategory(input.id, input.expectedUpdatedAt),
        "retire",
      ),
  );
}
