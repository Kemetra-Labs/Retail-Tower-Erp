/**
 * RTV-118: the sales held from ERPNext because a batch was expired, and the owner's release of one. Typed wrappers
 * over the generated `apiClient`; Backend-Core decides whether a sale may be released and says why it may not.
 */
import { apiClient } from "@/generated/client";
import type { ErpnextReconciliationSchema } from "@/generated/schema";

type Schemas = ErpnextReconciliationSchema.components["schemas"];

export type HeldSale = Schemas["ExpiredHeldPosting"];

/** GET /api/v1/catalog/erpnext-reconciliation/postings/expired-held. */
export async function listExpiredHeldPostings(query: { storeId?: string; cursor?: string }) {
  const { data, error, response } = await apiClient.GET(
    "/api/v1/catalog/erpnext-reconciliation/postings/expired-held",
    { params: { query } },
  );
  return { status: response.status, data, error };
}

/** POST …/postings/{workItemRef}/re-resolve: the release. */
export async function releaseHeldSale(workItemRef: string, idempotencyKey: string) {
  const { error, response } = await apiClient.POST(
    "/api/v1/catalog/erpnext-reconciliation/postings/{workItemRef}/re-resolve",
    {
      params: { path: { workItemRef }, header: { "Idempotency-Key": idempotencyKey } },
      body: {},
    },
  );
  return { status: response.status, error };
}
