/**
 * RTV-145 data layer: typed wrapper over the generated `apiClient` for the one read of «why did this
 * store's sales change» (`consoleGetSalesChange`). The server compares the last 7 or 28 full store
 * days with the same number before them and splits the change; nothing here or in a caller sums,
 * subtracts or divides a figure (AI-13).
 *
 * Errors: only the statuses the contract documents. 404 is the non-disclosing not-found (the report
 * is switched off, or the store is not the caller's); 429 is the shared rate-limit banner's.
 */
import { apiClient } from "@/generated/client";
import type { ConsoleSalesChangeSchema } from "@/generated/schema";
import type { BackendError } from "@/lib/backend-envelope";

type Schemas = ConsoleSalesChangeSchema.components["schemas"];

export type SalesChange = Schemas["ConsoleSalesChange"];
export type CurrencyChange = Schemas["CurrencyChange"];
export type ChangeProducts = CurrencyChange["products"];
export type ProductChange = ChangeProducts["fell"][number];
export type CategoryChange = CurrencyChange["categories"]["fell"][number];
export type ChangeDay = CurrencyChange["days"][number];
export type SalesChangePeriod = "7" | "28";

export async function consoleGetSalesChange(storeId: string, periodDays: SalesChangePeriod) {
  const { data, error, response } = await apiClient.GET("/api/v1/sales-change", {
    params: { query: { store_id: storeId, period_days: periodDays } },
  });
  return { status: response.status, data, error };
}

export type SalesChangeFailure =
  | { kind: "not-found" }
  | { kind: "rate-limited" }
  | { kind: "failed"; requestId?: string; retryable: boolean };

export function mapSalesChangeError(status: number, error?: BackendError): SalesChangeFailure {
  if (status === 404) return { kind: "not-found" };
  if (status === 429) return { kind: "rate-limited" };
  return { kind: "failed", requestId: error?.error?.request_id, retryable: status >= 500 };
}
