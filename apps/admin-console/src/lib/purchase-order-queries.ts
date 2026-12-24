/**
 * RTV-59 purchase orders: typed wrappers over the generated `apiClient` (console-purchasing 1.2).
 * Consume-only: status, received and on-the-way quantities and costs are Backend-Core's. Orders are
 * kept in Retail Tower; none is sent to ERPNext in this version. Create, cancel and close take an
 * Idempotency-Key; the switch is a whole-value PUT and takes none. Same result shape as
 * `purchasing-queries`.
 */
import { apiClient } from "@/generated/client";
import type { PurchasingSchema } from "@/generated/schema";
import { resultOf } from "@/lib/api-result";

type Schemas = PurchasingSchema.components["schemas"];

export type PurchaseOrder = Schemas["PurchaseOrder"];
export type PurchaseOrderLine = Schemas["PurchaseOrderLine"];
export type PurchaseOrderStatus = Schemas["PurchaseOrderStatus"];
export type CreatePurchaseOrderRequest = Schemas["CreatePurchaseOrderRequest"];
export type PurchaseOrdersSetting = Schemas["PurchaseOrdersSetting"];
export type ReceiptOverOrderLine = Schemas["ReceiptOverOrderLine"];

const ORDERS = "/api/v1/purchasing/stores/{storeId}/purchase-orders" as const;
const ORDER = "/api/v1/purchasing/purchase-orders/{orderId}" as const;
const CANCEL = "/api/v1/purchasing/purchase-orders/{orderId}/cancel" as const;
const CLOSE = "/api/v1/purchasing/purchase-orders/{orderId}/close" as const;
const SETTING = "/api/v1/purchasing/settings/purchase-orders" as const;

const keyed = (idempotencyKey: string) => ({ "Idempotency-Key": idempotencyKey });

export async function listPurchaseOrders(
  storeId: string,
  query: { view?: "on_the_way"; pageSize?: number; pageToken?: string },
) {
  return resultOf(await apiClient.GET(ORDERS, { params: { path: { storeId }, query } }));
}

export async function createPurchaseOrder(
  storeId: string,
  body: CreatePurchaseOrderRequest,
  idempotencyKey: string,
) {
  return resultOf(
    await apiClient.POST(ORDERS, {
      params: { path: { storeId }, header: keyed(idempotencyKey) },
      body,
    }),
  );
}

export async function getPurchaseOrder(orderId: string) {
  return resultOf(await apiClient.GET(ORDER, { params: { path: { orderId } } }));
}

export async function cancelPurchaseOrder(orderId: string, idempotencyKey: string) {
  return resultOf(
    await apiClient.POST(CANCEL, {
      params: { path: { orderId }, header: keyed(idempotencyKey) },
    }),
  );
}

export async function closePurchaseOrder(orderId: string, idempotencyKey: string) {
  return resultOf(
    await apiClient.POST(CLOSE, {
      params: { path: { orderId }, header: keyed(idempotencyKey) },
    }),
  );
}

export async function getPurchaseOrdersSetting() {
  return resultOf(await apiClient.GET(SETTING, {}));
}

export async function setPurchaseOrdersSetting(enabled: boolean) {
  return resultOf(await apiClient.PUT(SETTING, { body: { enabled } }));
}
