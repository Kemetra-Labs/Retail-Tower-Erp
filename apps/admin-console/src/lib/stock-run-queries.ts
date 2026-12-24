/**
 * RTV-41: one stock reconciliation run and its per-product results, as typed wrappers over the generated `apiClient`.
 * Owner / tenant_admin, cookie session; a run outside the caller's stores is a 404.
 *
 * Boundary: these TWO GETs only. Every figure is shown as Backend-Core served it; nothing is recalculated here, and
 * nothing reaches ERPNext or the Connector. Same `{ status, data?, error? }` shape as the other wrappers.
 */
import { apiClient } from "@/generated/client";
import type { ErpnextReconciliationSchema } from "@/generated/schema";

type Schemas = ErpnextReconciliationSchema.components["schemas"];

export type StockRun = Schemas["ReconciliationRun"];
export type StockRunResult = Schemas["ReconciliationResult"];
export type StockResultClass = StockRunResult["mismatchClass"];

export interface StockResultQuery {
  class?: StockResultClass;
  cursor?: string;
  limit?: number;
}

/** GET /api/v1/catalog/erpnext-reconciliation/runs/{runId}. */
export async function getStockRun(runId: string) {
  const { data, error, response } = await apiClient.GET(
    "/api/v1/catalog/erpnext-reconciliation/runs/{runId}",
    { params: { path: { runId } } },
  );
  return { status: response.status, data, error };
}

/** GET /api/v1/catalog/erpnext-reconciliation/runs/{runId}/results. */
export async function listStockRunResults(runId: string, query: StockResultQuery = {}) {
  const { data, error, response } = await apiClient.GET(
    "/api/v1/catalog/erpnext-reconciliation/runs/{runId}/results",
    { params: { path: { runId }, query } },
  );
  return { status: response.status, data, error };
}
