/**
 * RTV-167 data layer: typed wrapper over the generated `apiClient` for «what was sold, by product»
 * (`consoleGetSalesByProduct`). Every figure is the server's; nothing here or in a caller sums,
 * subtracts or divides one (AI-13).
 */
import { apiClient } from "@/generated/client";
import type { ConsoleSalesByProductSchema } from "@/generated/schema";

type Schemas = ConsoleSalesByProductSchema.components["schemas"];

export type SalesByProduct = Schemas["ConsoleSalesByProduct"];
export type ProductSales = Schemas["ProductSales"];
export type PaymentTotal = Schemas["PaymentTotal"];

export interface SalesByProductQuery {
  from: string;
  to: string;
  store_id?: string;
}

export async function consoleGetSalesByProduct(
  query: SalesByProductQuery & { cursor?: string; page_size?: number },
) {
  const { data, error, response } = await apiClient.GET("/api/v1/sales-by-product", {
    params: { query },
  });
  return { status: response.status, data, error };
}

export type ByProductFailure =
  | { kind: "not-found" }
  | { kind: "rate-limited" }
  | { kind: "range" }
  | { kind: "failed"; requestId?: string };

export function mapByProductError(
  status: number,
  error?: { error?: { request_id?: string } },
): ByProductFailure {
  if (status === 404) return { kind: "not-found" };
  if (status === 429) return { kind: "rate-limited" };
  if (status === 400) return { kind: "range" };
  return { kind: "failed", requestId: error?.error?.request_id };
}
