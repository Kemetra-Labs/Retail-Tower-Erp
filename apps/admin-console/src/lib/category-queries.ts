/**
 * RTV-165 category writes (contract `catalog/console-catalog.yaml`): typed wrappers over the
 * generated `apiClient` for create, rename and retire. The list read is
 * `consoleListCatalogCategories` in `catalog-queries.ts`, whose boundary test pins the product
 * operations, so the writes live here. Same `{ status, data?, error? }` shape as the rest of
 * `src/lib`; no hand-rolled fetch.
 */
import { apiClient } from "@/generated/client";

/** POST /api/v1/catalog/categories: 201 returns the category. A same-key retry replays the 201. */
export async function consoleCreateCatalogCategory(name: string, idempotencyKey: string) {
  const { data, error, response } = await apiClient.POST("/api/v1/catalog/categories", {
    params: { header: { "Idempotency-Key": idempotencyKey } },
    body: { name },
  });
  return { status: response.status, data, error };
}

/** PATCH /api/v1/catalog/categories/{categoryId}: 200 returns it with its new `updatedAt`. */
export async function consoleRenameCatalogCategory(
  categoryId: string,
  name: string,
  expectedUpdatedAt: string,
) {
  const { data, error, response } = await apiClient.PATCH(
    "/api/v1/catalog/categories/{categoryId}",
    { params: { path: { categoryId } }, body: { name, expectedUpdatedAt } },
  );
  return { status: response.status, data, error };
}

/** POST /api/v1/catalog/categories/{categoryId}/retire: refused while products or offers use it. */
export async function consoleRetireCatalogCategory(categoryId: string, expectedUpdatedAt: string) {
  const { data, error, response } = await apiClient.POST(
    "/api/v1/catalog/categories/{categoryId}/retire",
    { params: { path: { categoryId } }, body: { expectedUpdatedAt } },
  );
  return { status: response.status, data, error };
}
