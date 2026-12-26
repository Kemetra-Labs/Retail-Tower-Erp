/**
 * RTV-166 data layer: the store receipt details (`store-receipt-details.openapi.yaml`). The POS device read is in
 * the same document and is not wrapped. A read carries a refusal in the RESULT, so callers branch on data.
 */
import { apiClient } from "@/generated/client";
import type { StoreReceiptDetailsSchema } from "@/generated/schema";
import { requestIdStringOf } from "@/lib/backend-envelope";
import { useQuery } from "@tanstack/react-query";

type Schemas = StoreReceiptDetailsSchema.components["schemas"];
export type StoreReceiptDetails = Schemas["StoreReceiptDetails"];
export type SetStoreReceiptDetailsBody = Schemas["SetStoreReceiptDetailsRequest"];

export type ReceiptDetailsRead =
  | { kind: "ok"; data: StoreReceiptDetails }
  | { kind: "error"; status: number; requestId?: string };

export const receiptDetailsKey = (storeId: string) => ["store-receipt-details", storeId] as const;

async function readReceiptDetails(storeId: string): Promise<ReceiptDetailsRead> {
  try {
    const { data, error, response } = await apiClient.GET(
      "/api/v1/stores/{store_id}/receipt-details",
      {
        params: { path: { store_id: storeId } },
      },
    );
    if (response.status >= 400) {
      return { kind: "error", status: response.status, requestId: requestIdStringOf(error) };
    }
    // Never trust external data: a body without `current` is a load failure.
    if (typeof data !== "object" || data === null || !("current" in data))
      return { kind: "error", status: 0 };
    return { kind: "ok", data };
  } catch {
    return { kind: "error", status: 0 };
  }
}

/** The store's saved details; nothing is read while `storeId` is empty. */
export function useStoreReceiptDetails(storeId: string) {
  return useQuery({
    queryKey: receiptDetailsKey(storeId),
    queryFn: () => readReceiptDetails(storeId),
    enabled: storeId !== "",
    retry: false,
  });
}

/** POST /api/v1/stores/{store_id}/receipt-details (owner / tenant_admin). `x-idempotency: required`. */
export async function consoleSetStoreReceiptDetails(
  storeId: string,
  body: SetStoreReceiptDetailsBody,
  idempotencyKey: string,
) {
  const { data, error, response } = await apiClient.POST(
    "/api/v1/stores/{store_id}/receipt-details",
    {
      params: { path: { store_id: storeId }, header: { "Idempotency-Key": idempotencyKey } },
      body,
    },
  );
  return { status: response.status, data, requestId: requestIdStringOf(error) };
}
