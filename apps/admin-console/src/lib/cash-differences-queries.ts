/**
 * RTV-144 data layer: typed wrapper over the generated `apiClient` for the one Console read of the
 * Backend-Core cash differences (contract `console-cash-differences.openapi.yaml`, 1.0.0-draft):
 *
 *   - `consoleGetCashDifferences`: per store and currency, what the received shift closes say was
 *     short and over (never netted), the review limits, and what is not in the figures.
 *
 * Boundary: ONE read-only op is wrapped; no UI lives here and no figure is derived. No hand-rolled
 * fetch.
 */
import { apiClient } from "@/generated/client";
import type { CashDifferencesSchema } from "@/generated/schema";
import { resultOf } from "@/lib/api-result";
import type { ApiResult } from "@/lib/backend-envelope";

type Schemas = CashDifferencesSchema.components["schemas"];

// --- Generated projections (no hand-typed shapes) -----------------------------

export type CashDifferences = Schemas["ConsoleCashDifferences"];
export type StoreCashDifferences = Schemas["StoreCashDifferences"];
export type CurrencyDifferences = Schemas["CurrencyDifferences"];
export type CashLimits = CashDifferences["limits"];
export type CashDifferencesQuery =
  CashDifferencesSchema.operations["consoleGetCashDifferences"]["parameters"]["query"];

/** GET /api/v1/cash-differences: any refusal of role or store is the non-disclosing 404. */
export async function consoleGetCashDifferences(
  query: CashDifferencesQuery,
): Promise<ApiResult<CashDifferences>> {
  return resultOf(await apiClient.GET("/api/v1/cash-differences", { params: { query } }));
}
